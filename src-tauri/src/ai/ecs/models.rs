//! Expose only the models registered in the desktop app to Rig.
use super::effects::HostEffects;
use crate::{
    ai::RunFailure,
    llm::{self, LlmState, ModelSelection},
};
use rig_core::{
    catalog::{Catalog, Connector, ModelSpec, Transport},
    operation::Completion,
    providers::registry::{ConnectError, ProviderId},
    serve::{ErasedHandler, adapters::ModelAdapter},
};
use rig_ecs::model::{Connection, Models};
use std::{collections::HashMap, sync::Arc};
use tauri::Manager;

pub(super) fn build(
    root: &mut Connection,
    app: Option<&(tauri::AppHandle, ModelSelection)>,
    effects: HostEffects,
    streaming: bool,
) -> Result<(Models, String), RunFailure> {
    let settings = app.and_then(|(app, selection)| {
        app.try_state::<Arc<LlmState>>()
            .map(|state| (state.inner().clone(), selection))
    });
    build_catalog(root, settings, effects, streaming)
}

fn build_catalog(
    root: &mut Connection,
    settings: Option<(Arc<LlmState>, &ModelSelection)>,
    effects: HostEffects,
    streaming: bool,
) -> Result<(Models, String), RunFailure> {
    let configured = if let Some((state, selection)) = settings {
        let snapshot = state
            .snapshot()
            .map_err(|_| RunFailure::ConfigurationUnavailable)?;
        if let Some(connection) = snapshot
            .connections
            .iter()
            .find(|connection| connection.id == selection.connection_id)
            && let Some(model) = connection
                .models
                .iter()
                .find(|model| model.id == selection.model_id)
        {
            Arc::make_mut(&mut root.spec).reasoning =
                llm::agent_support(connection.protocol, model);
        }
        Some((state, snapshot))
    } else {
        None
    };
    let mut connector = Connector::new(Catalog::default());
    connector.catalog_mut().insert((*root.spec).clone());
    let handler = root.handler.0.clone();
    connector.provide(
        root.spec.provider,
        move |_: &ModelSpec, _: &Catalog, _: &Transport| Ok(handler.clone()),
    );

    let Some((state, snapshot)) = configured else {
        return Ok((Models(connector), String::new()));
    };
    let vendor =
        ProviderId::declare("castglean").map_err(|_| RunFailure::ConfigurationUnavailable)?;
    let mut choices = HashMap::new();
    let mut labels = Vec::new();
    for connection in snapshot.connections {
        for model in connection.models {
            let id = format!("{}/{}", connection.id, model.id);
            let label = format!("{} / {}", connection.name, model.name);
            let mut spec = ModelSpec::new(vendor, &id);
            spec.display_name = label.clone();
            spec.tools = true;
            spec.context_window = model.context_window;
            spec.max_output_tokens = model.max_output_tokens;
            spec.reasoning = llm::agent_support(connection.protocol, &model);
            labels.push((spec.reference(), label));
            connector.catalog_mut().insert(spec);
            choices.insert(
                id,
                (
                    ModelSelection {
                        connection_id: connection.id.clone(),
                        model_id: model.id,
                    },
                    connection.revision,
                ),
            );
        }
    }
    connector.provide(
        vendor,
        move |spec: &ModelSpec, _: &Catalog, _: &Transport| {
            let unavailable =
                || ConnectError::Provider("The configured model is unavailable".into());
            let (selection, revision) = choices.get(&spec.id).ok_or_else(unavailable)?;
            let lease = state
                .acquire_for_run(selection)
                .map_err(|_| unavailable())?;
            if lease.connection.revision != *revision {
                return Err(ConnectError::Provider(
                    "The configured model changed".into(),
                ));
            }
            let model = llm::run_model(lease, None).map_err(|_| unavailable())?;
            Ok(effects.model(
                ErasedHandler::new(ModelAdapter::<Completion>::new(spec.reference(), model)),
                streaming,
            ))
        },
    );
    let instructions = if labels.is_empty() {
        String::new()
    } else {
        let labels = serde_json::to_string(&labels).map_err(|_| RunFailure::StorageFailed)?;
        format!(
            " 可选的子任务模型引用和名称为 {labels}。task 的 model 应使用这里的引用，未指定时继承本 agent 的模型。名称仅用于识别模型。"
        )
    };
    Ok((Models(connector), instructions))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::{
        self,
        dispatch::ToolDispatch,
        hook::{Hook, Policy},
        output::Output,
    };
    use crate::llm::test_support::{Fixture, add_connection, configured};
    use rig_core::{
        completion::CompletionRequest,
        effect::{EffectId, EffectKind},
        serve::Dispatch,
    };
    use rig_ecs::effects::Handler;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[tokio::test]
    async fn selected_child_connection_stays_busy_and_charges_actual_http_bodies() {
        struct TestPolicy;
        impl Policy for TestPolicy {}

        let wire_bytes = Arc::new(AtomicUsize::new(0));
        let observed = wire_bytes.clone();
        let server = Fixture::new(move |_, headers, _| {
            let length = headers
                .lines()
                .filter_map(|line| line.split_once(':'))
                .find(|(key, _)| key.eq_ignore_ascii_case("content-length"))
                .unwrap()
                .1;
            observed.fetch_add(length.trim().parse().unwrap(), Ordering::SeqCst);
            (
                200,
                serde_json::json!({"id":"reply","model":"test","object":"chat.completion",
                "choices":[{"index":0,"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}]}),
            )
        });
        let (_config, state, root_selection, _) = configured("http://127.0.0.1:9");
        let (child, revision) = add_connection(&state, &server.endpoint);
        let (_root, db, session) = ai::test_support::fixture().await;
        let run = ai::start_run(&db, ai::test_support::request(&session), None)
            .await
            .unwrap();
        let lease = ai::runs::claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap();
        let effects = HostEffects::new(
            Hook::new(
                TestPolicy,
                Some((
                    Output::new(db.clone(), lease.clone()),
                    ToolDispatch::new(db.clone(), lease),
                )),
                Default::default(),
            ),
            4,
        );
        let spec = ModelSpec::new(ProviderId::catalog("openai").unwrap(), "root");
        let model = llm::run_model(state.acquire_for_run(&root_selection).unwrap(), None).unwrap();
        let mut root = Connection {
            handler: Handler(effects.model(
                ErasedHandler::new(ModelAdapter::<Completion>::new(spec.reference(), model)),
                true,
            )),
            spec: Arc::new(spec),
        };
        let (models, _) = build_catalog(
            &mut root,
            Some((state.clone(), &root_selection)),
            effects,
            true,
        )
        .unwrap();
        let (_, handler) = models
            .0
            .connect(&format!(
                "castglean/{}/{}",
                child.connection_id, child.model_id
            ))
            .unwrap();
        assert!(matches!(
            state.delete(&child.connection_id, revision),
            Err(llm::LlmError::Busy)
        ));

        let send = async |id, text, stream| {
            handler
                .handle(
                    EffectKind::Completion {
                        request: Arc::new(CompletionRequest::new(text)),
                        stream,
                    },
                    Dispatch::new(EffectId::from_raw(id), stream),
                )
                .await
                .into_outcome()
                .await
                .unwrap();
        };
        tokio::join!(
            send(1, "short", false),
            send(2, "a different length for the streaming request", true)
        );
        let budget = ai::history_page(&db, &session.id, None, 10)
            .await
            .unwrap()
            .session
            .budget;
        assert_eq!(budget.requests, 2);
        assert_eq!(
            budget.input_bytes as usize,
            wire_bytes.load(Ordering::SeqCst)
        );
        drop(handler);
        state.delete(&child.connection_id, revision).unwrap();
    }
}
