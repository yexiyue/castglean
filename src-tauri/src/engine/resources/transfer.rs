//! Run a confirmed file set. Source selection and the single 429 retry
//! stay inside the same cancellable task, including inventory checks.
use super::{
    EngineState, LocalTasks, ModelResourceUpdate, PlanChanged, Target, TaskKind, TransferReader,
    TransferSource, inventory, status,
};
use crate::download_sources::{DownloadStrategy, OFFICIAL_HF_ENDPOINT};
use crate::engine::{DownloadProvider, PrepareFailure, progress};
use tauri::Manager;

pub(super) struct ConfirmedTransfer<'a> {
    pub app: &'a tauri::AppHandle,
    pub tasks: &'a LocalTasks,
    pub key: &'a (String, String),
    pub task_id: u32,
    pub total: u64,
}

impl ConfirmedTransfer<'_> {
    pub(super) async fn execute(
        &self,
        strategy: &DownloadStrategy,
        registry: &mut talechime::Registry,
        mut plan: talechime::ResourcePlan,
        source: &mut TransferSource,
    ) -> anyhow::Result<talechime::ResourceStatus> {
        let Some(report) = strategy.transfer_report().await else {
            return self.attempt(registry, plan, source).await;
        };
        let approved = plan.missing_identities();
        let primary = report.primary()?;
        // Automatic local inventory uses the official client. Reuse its plan when possible.
        if primary == OFFICIAL_HF_ENDPOINT {
            self.register(registry, source, primary, None)?;
        } else {
            plan = self
                .retarget(
                    registry,
                    source,
                    primary,
                    None,
                    &approved,
                    plan.inventory().missing_bytes,
                )
                .await?;
        }
        let missing = plan.inventory().missing_bytes;
        let result = self.attempt(registry, plan, source).await;
        let Err(error) = &result else { return result };
        let Some(from) = fallback_source(
            source.endpoint.as_deref(),
            error,
            registry.downloads().checkpoint_failed(),
        ) else {
            return result;
        };
        let Some(endpoint) = report.alternative(from) else {
            return result;
        };
        let remaining = self
            .retarget(registry, source, endpoint, Some(from), &approved, missing)
            .await?;
        source.record_fallback(self.app, from);
        self.attempt(registry, remaining, source).await
    }

    async fn attempt(
        &self,
        registry: &talechime::Registry,
        plan: talechime::ResourcePlan,
        source: &TransferSource,
    ) -> anyhow::Result<talechime::ResourceStatus> {
        let ready = self.total - plan.inventory().missing_bytes;
        run_transfer(
            self.app,
            self.task_id,
            self.key,
            registry,
            plan,
            (ready, self.total),
            source,
        )
        .await
    }

    async fn retarget(
        &self,
        registry: &mut talechime::Registry,
        source: &mut TransferSource,
        endpoint: String,
        fallback_from: Option<&'static str>,
        approved: &std::collections::BTreeSet<[u8; 32]>,
        missing: u64,
    ) -> anyhow::Result<talechime::ResourcePlan> {
        let state = self.app.state::<EngineState>();
        let (next, _) = state.registry_at(endpoint.clone())?;
        let target = Target::resolve(&next, &self.key.0, Some(&self.key.1))?;
        let (_, plan) = target.resource_plan(&next).await?;
        anyhow::ensure!(
            plan.inventory().missing_bytes <= missing
                && plan.missing_identities().is_subset(approved)
                && registry.root() == next.root()
                && registry.cache() == next.cache()
                && registry.downloads().cache_dir() == next.downloads().cache_dir(),
            PlanChanged
        );
        self.register(&next, source, endpoint, fallback_from)?;
        *registry = next;
        Ok(plan.with_automatic_weight_sources(fallback_from.is_none()))
    }

    // Keep cancellation, diagnostics and the active client on the same source.
    fn register(
        &self,
        registry: &talechime::Registry,
        source: &mut TransferSource,
        endpoint: String,
        fallback_from: Option<&'static str>,
    ) -> anyhow::Result<()> {
        let mut tasks = self.tasks.borrow_mut();
        let task = tasks
            .get_mut(self.key)
            .filter(|t| source.owns(t))
            .ok_or(PlanChanged)?;
        source.endpoint = Some(endpoint);
        source.fallback_from = fallback_from;
        task.kind = TaskKind::Download(registry.downloads().clone(), source.clone());
        Ok(())
    }
}

/// One transfer to completion, forwarding progress only while it runs, then re-inventory.
async fn run_transfer(
    app: &tauri::AppHandle,
    task_id: u32,
    key: &(String, String),
    registry: &talechime::Registry,
    transfer: talechime::ResourcePlan,
    (ready_before, total): (u64, u64),
    source: &TransferSource,
) -> anyhow::Result<talechime::ResourceStatus> {
    let (tx, rx) = tokio::sync::watch::channel(Default::default());
    *source.progress.borrow_mut() = Some(TransferReader {
        ready: ready_before,
        rx: rx.clone(),
    });
    let plain = crate::download_sources::allow_plain_http(source.endpoint.as_deref());
    let provider = match crate::download_sources::known_source_id(source.endpoint.as_deref()) {
        Some("official") => DownloadProvider::HuggingFace,
        Some("mirror") => DownloadProvider::MirrorCom,
        Some("mirror_net") => DownloadProvider::MirrorNet,
        _ => DownloadProvider::Other,
    };
    // Forwarding belongs to this task and drops with cancellation.
    let forward = progress::forward(rx, |resource, mut metrics, summary| {
        source.observation.merge(summary);
        if let Some(activity) = &mut metrics.activity {
            activity.switched = source.fallback_from.is_some();
            activity.platform.get_or_insert(provider);
        }
        ModelResourceUpdate::progress(
            &key.0,
            &key.1,
            (ready_before + metrics.downloaded) as f64,
            total.max(ready_before + metrics.downloaded) as f64,
            resource,
        )
        .with_metrics(metrics)
        .publish_for(app, task_id);
    });
    let (result, ()) = tokio::join!(transfer.prepare_observed(plain, tx), forward);
    result?;
    status(registry, &key.0, &key.1).await
}

/// Eligibility within an automatic task. Fixed tasks never obtain a report.
fn fallback_source(
    endpoint: Option<&str>,
    error: &anyhow::Error,
    blocked: bool,
) -> Option<&'static str> {
    let source = crate::download_sources::known_source_id(endpoint)?;
    (!blocked && inventory::classify_failure(error) == PrepareFailure::RateLimited)
        .then_some(source)
}

#[cfg(test)]
mod tests {
    use super::*;
    use talechime::DownloadFailure;
    fn limited() -> anyhow::Error {
        anyhow::Error::new(DownloadFailure::RateLimited).context("download failed")
    }

    fn down() -> anyhow::Error {
        anyhow::Error::new(DownloadFailure::Network("reset".into())).context("download failed")
    }

    #[test]
    fn a_rate_limited_known_mirror_may_fall_back() {
        let from = fallback_source(Some("https://hf-mirror.com"), &limited(), false);
        assert_eq!(from, Some("mirror"));
        assert_eq!(
            fallback_source(Some("https://hf-mirror.com/"), &limited(), false),
            Some("mirror")
        );
    }

    #[test]
    fn net_mirror_is_known_and_retains_anonymous_file_support() {
        use crate::download_sources::allow_plain_http;
        assert!(!allow_plain_http(None));
        assert!(!allow_plain_http(Some(
            crate::download_sources::MIRROR_HF_ENDPOINT
        )));
        assert!(allow_plain_http(Some("https://other.example/dir")));
        for url in [
            crate::download_sources::NET_HF_ENDPOINT,
            "https://HF-MIRROR.net:443/",
        ] {
            assert!(allow_plain_http(Some(url)));
            assert_eq!(
                fallback_source(Some(url), &limited(), false),
                Some("mirror_net")
            );
            assert_eq!(fallback_source(Some(url), &limited(), true), None);
            assert_eq!(fallback_source(Some(url), &down(), false), None);
            assert_eq!(crate::telemetry::endpoint_type(Some(url)), "mirror");
        }
    }

    #[test]
    fn automatic_can_leave_official_but_never_recognizes_custom() {
        assert_eq!(fallback_source(None, &limited(), false), Some("official"));
        assert_eq!(
            fallback_source(Some("https://huggingface.co"), &limited(), false),
            Some("official")
        );
        assert_eq!(
            fallback_source(Some("https://mirror.corp.internal/hf"), &limited(), false),
            None
        );
        for custom in [
            "https://hf-mirror.net/custom",
            "http://hf-mirror.net",
            "https://hf-mirror.net:8443",
            "https://hf-mirror.net.example.org",
            "https://alpha.hf-mirror.com",
            "https://beta.hf-mirror.com",
            "http://hf-mirror.com",
            "https://hf-mirror.com:8443",
            "https://hf-mirror.com/custom",
        ] {
            assert_eq!(fallback_source(Some(custom), &limited(), false), None);
        }
        // A look-alike host is not the known mirror.
        assert_eq!(
            fallback_source(Some("https://hf-mirror.com.example.net"), &limited(), false),
            None
        );
    }

    #[test]
    fn other_reasons_and_checkpoint_failures_never_fall_back() {
        assert_eq!(
            fallback_source(Some("https://hf-mirror.com"), &down(), false),
            None
        );
        assert_eq!(
            fallback_source(Some("https://hf-mirror.com"), &limited(), true),
            None
        );
    }
}
