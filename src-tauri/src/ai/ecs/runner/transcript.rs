//! Child ownership, lifecycle and ordered publication of streamed turns.
use super::*;

pub(super) fn child_spawned(
    spawned: On<Add<SpawnedAgent>>,
    requests: Query<(&SpawnedAgent, &SpawnSubagent, &ForAgent)>,
    ids: Query<&AgentId>,
    start: Res<Start>,
    mut state: ResMut<Execution>,
) {
    let Ok((spawned, request, parent)) = requests.get(spawned.entity) else {
        return;
    };
    let (Ok(agent), Some(run)) = (ids.get(spawned.0), &start.request_id) else {
        return;
    };
    if state.children.contains_key(&agent.0) {
        return;
    }
    let delegator = ids.get(parent.0).ok().map(|id| id.0.clone());
    let parent = attach(&mut state, delegator, run, agent);
    state.mark_child_dirty(&agent.0);
    state.children.insert(
        agent.0.clone(),
        child_view(run, agent, &request.title, parent),
    );
}

/// A child's identity survives restoration: it is derived from the request
/// the run belongs to and from the child itself, never from this process.
fn child_id(run: &RequestId, agent: &AgentId) -> String {
    crate::project::hash(format!("rig-child:{}:{}", run.0, agent.0).as_bytes())
}

fn child_view(
    run: &RequestId,
    agent: &AgentId,
    title: &str,
    parent: Option<String>,
) -> SubagentView {
    SubagentView {
        id: child_id(run, agent),
        agent: agent.0.clone(),
        parent,
        title: title.chars().take(120).collect(),
        state: ToolState::Running,
        timing: Some(SubagentTiming {
            started_at_ms: crate::timestamp::unix_milliseconds(),
            completed_at_ms: None,
        }),
        entries: Vec::new(),
    }
}

/// Registers a delegation with the agent that made it. Delegating is a step
/// of the delegator's own transcript, recorded where it happened, so a nested
/// child can be shown between the text and tool calls around it. Returns the
/// parent's id; the root delegates too, but it is not a transcript of its own.
fn attach(
    state: &mut Execution,
    delegator: Option<String>,
    run: &RequestId,
    agent: &AgentId,
) -> Option<String> {
    let delegator = delegator?;
    let parent = state.children.get_mut(&delegator)?;
    let parent_id = parent.id.clone();
    let call = child_id(run, agent);
    if parent.record_tool(call, "task".into()) {
        state.mark_child_dirty(&delegator);
    } else {
        state.effects.fail(RunFailure::ToolFailed);
    }
    Some(parent_id)
}

pub(super) fn child_started(
    started: On<Add<ActiveTurn>>,
    children: Query<(&AgentId, &AgentTitle, &SpawnedBy), With<Subtask>>,
    start: Res<Start>,
    mut state: ResMut<Execution>,
) {
    let (Ok((agent, title, lineage)), Some(run)) =
        (children.get(started.entity), &start.request_id)
    else {
        return;
    };
    if let Some(task) = state.children.get_mut(&agent.0) {
        task.set_state(ToolState::Running);
    } else {
        let delegator = children
            .get(lineage.parent())
            .ok()
            .map(|(id, _, _)| id.0.clone());
        let parent = attach(&mut state, delegator, run, agent);
        state
            .children
            .insert(agent.0.clone(), child_view(run, agent, &title.0, parent));
    }
    state.mark_child_dirty(&agent.0);
}

pub(super) fn publish_stream(
    mut events: MessageReader<StreamDelta>,
    ids: Query<&AgentId>,
    state: ResMut<Execution>,
) {
    let state = state.into_inner();
    if state.output.is_none() {
        return;
    }
    // Rig runs BetweenStages after producing deltas and before it can start
    // the following tool calls. Flushing at the end of Update was too late:
    // a tool could already have written its receipt ahead of these fragments.
    let mut streamed = Vec::new();
    for event in events.read() {
        let fragment = match &event.event {
            StreamEvent::Text { text, .. } if !text.is_empty() => Streamed::Text(text),
            StreamEvent::Reasoning { text, .. } if !text.is_empty() => Streamed::Reasoning(text),
            _ => continue,
        };
        let anchor = state.model_anchors.remove(&event.effect);
        if event.agent == state.root {
            if let Some(anchor) = anchor {
                streamed.push(Streamed::BeginModel(anchor));
            }
            streamed.push(fragment);
            continue;
        }
        let Some(agent) = event.agent.and_then(|entity| ids.get(entity).ok()) else {
            continue;
        };
        let Some(child) = state.children.get_mut(&agent.0) else {
            continue;
        };
        if let Some(anchor) = anchor {
            child.begin_model(&anchor);
        }
        child.push_fragment(&fragment);
        state.mark_child_dirty(&agent.0);
    }
    save_transcript(state, &streamed);
}

pub(super) fn child_lifecycle_changed(
    event: On<Insert<Lifecycle>>,
    agents: Query<(&AgentId, &Lifecycle, Option<&Awaiting>)>,
    mut state: ResMut<Execution>,
) {
    let Ok((agent, lifecycle, awaiting)) = agents.get(event.entity) else {
        return;
    };
    let Some(child) = state.children.get_mut(&agent.0) else {
        return;
    };
    let next = match lifecycle {
        Lifecycle::WaitingOn(_) | Lifecycle::Working => ToolState::Running,
        // Rig finishes an idle waiter before delivering the stopped peer's report.
        // Awaiting survives restore, even when the transient Lifecycle does not.
        Lifecycle::Finished(_)
            if child.state == ToolState::Running
                && awaiting.is_some_and(|requests| !requests.0.is_empty()) =>
        {
            ToolState::Interrupted
        }
        Lifecycle::Finished(_) => return,
    };
    if child.set_state(next) {
        state.mark_child_dirty(&agent.0);
    }
}

fn delegation_depth(children: &HashMap<String, SubagentView>, task: &SubagentView) -> usize {
    let mut parent = task.parent.as_deref();
    let mut depth = 0;
    while let Some(id) = parent.filter(|_| depth < children.len()) {
        depth += 1;
        parent = children
            .values()
            .find(|task| task.id == id)
            .and_then(|task| task.parent.as_deref());
    }
    depth
}

pub(super) fn save_transcript(state: &mut Execution, fragments: &[Streamed<'_>]) {
    let Some(output) = &state.output else {
        return;
    };
    let mut children: Vec<_> = state
        .dirty_children
        .iter()
        .filter_map(|id| state.children.get(id))
        .collect();
    // Parents are addressed by persisted task ID, not by the Rig AgentId
    // that keys the in-memory map. New parents must precede their children.
    children.sort_by_key(|task| delegation_depth(&state.children, task));
    let saved = state
        .runtime
        .block_on(output.append_transcript(fragments, children));
    if saved.is_err() {
        state.effects.fail(RunFailure::StorageFailed);
    } else {
        state.dirty_children.clear();
    }
    #[cfg(test)]
    if saved.is_ok()
        && fragments
            .iter()
            .any(|fragment| matches!(fragment, Streamed::Text(_)))
        && std::env::var_os("CASTGLEAN_CRASH_AFTER_TRANSCRIPT").is_some()
    {
        std::process::exit(79);
    }
}
