import type {
  Message,
  SubagentErrorEvent,
  SubagentFinishedEvent,
  SubagentStartedEvent,
} from "@ag-ui/core";
import type { AgentPage_Serialize as AgentPage } from "../bindings";

/** The newer projection wins; identities outside its bounded window stay loaded. */
function mergeById<T extends { id: string }>(earlier: T[], newer: T[]): T[] {
  const updated = new Set(newer.map((value) => value.id));
  return [...earlier.filter((value) => !updated.has(value.id)), ...newer];
}

function insertBeforeId<T extends { id: string }>(
  history: T[],
  loaded: T[],
  anchor: string | undefined,
): T[] {
  if (loaded.length === 0) return history;
  const positions = new Map<string, number>();
  for (const [index, value] of loaded.entries()) {
    if (!positions.has(value.id)) positions.set(value.id, index);
  }
  let insertion = anchor === undefined ? 0 : (positions.get(anchor) ?? 0);
  const additions = new Map<number, T[]>();
  for (let index = history.length - 1; index >= 0; index--) {
    const value = history[index];
    const overlap = positions.get(value.id);
    if (overlap !== undefined) {
      insertion = overlap;
      continue;
    }
    const group = additions.get(insertion) ?? [];
    group.push(value);
    additions.set(insertion, group);
  }
  return loaded.flatMap((value, index) => [
    ...(additions.get(index)?.reverse() ?? []),
    value,
  ]);
}

export function snapshotMessages(page: AgentPage): Message[] {
  const boundaries = new Set(
    page.records
      .filter(
        (record, index) =>
          record.role === "assistant" &&
          page.records[index - 1]?.role === "assistant",
      )
      .map((record) => record.id),
  );
  return (page.messages as Message[]).flatMap((message) => {
    if (!boundaries.delete(message.id)) return [message];
    // The runtime otherwise joins all adjacent assistant records, including a
    // retry and its predecessor. This empty system record is a display fence.
    return [
      { id: `${message.id}:boundary`, role: "system", content: "" },
      message,
    ];
  });
}

export type SubagentDeclaration =
  | SubagentStartedEvent
  | SubagentFinishedEvent
  | SubagentErrorEvent;

function liveCursor(earlier: AgentPage, newer: AgentPage): number | null {
  if (newer.before === null) return null;
  const loadedIds = new Set(
    (earlier.messages as Message[]).map((message) => message.id),
  );
  const disjointWindow =
    newer.messages.length > 0 &&
    !(newer.messages as Message[]).some((message) => loadedIds.has(message.id));
  if (disjointWindow) return newer.before;
  if (earlier.before === null) return null;
  return Math.min(earlier.before, newer.before);
}

function mergeMetadata(earlier: AgentPage, newer: AgentPage) {
  const declarations = newer.declarations as SubagentDeclaration[];
  const updatedChildren = new Set(
    declarations.map((event) => event.subagentRunId),
  );
  return {
    runs: mergeById(earlier.runs, newer.runs),
    castingProgress: { ...earlier.castingProgress, ...newer.castingProgress },
    contexts: { ...earlier.contexts, ...newer.contexts },
    declarations: [
      ...(earlier.declarations as SubagentDeclaration[]).filter(
        (event) => !updatedChildren.has(event.subagentRunId),
      ),
      ...declarations,
    ],
  };
}

function firstIds(page: AgentPage) {
  return {
    message: (page.messages[0] as Message | undefined)?.id,
    record: page.records[0]?.id,
  };
}

/** A disjoint live window reopens a gap. Older reads fill that gap at the
 * original anchor even if a second window arrives while the read is in flight. */
export class AgentHistory {
  page: AgentPage | null = null;
  private anchor?: ReturnType<typeof firstIds>;

  update(page: AgentPage): AgentPage {
    const previous = this.page;
    if (!previous || previous.session.id !== page.session.id) {
      this.anchor = firstIds(page);
      this.page = page;
      return page;
    }
    const before = liveCursor(previous, page);
    if (before != null && (previous.before == null || before > previous.before))
      this.anchor = firstIds(page);
    this.page = {
      ...page,
      ...mergeMetadata(previous, page),
      messages: mergeById(
        previous.messages as Message[],
        page.messages as Message[],
      ),
      records: mergeById(previous.records, page.records),
      before,
    };
    return this.page;
  }

  async loadOlder(read: (before: number) => Promise<AgentPage>) {
    if (this.page?.before == null) return null;
    const { before } = this.page;
    const anchor = this.anchor;
    const older = await read(before);
    const current = this.page;
    if (older.session.id !== current.session.id) return null;
    const sameCursor = current.before === before;
    this.page = {
      ...current,
      ...mergeMetadata(older, current),
      messages: insertBeforeId(
        older.messages as Message[],
        current.messages as Message[],
        anchor?.message,
      ),
      records: insertBeforeId(older.records, current.records, anchor?.record),
      before: sameCursor ? older.before : current.before,
    };
    if (sameCursor) this.anchor = firstIds(older);
    return this.page;
  }
}
