import { isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PendingAiStarts } from "@/lib/ai";
import { commands, type SessionCursor, type SessionInfo } from "@/lib/bindings";
import { useWorkspaceState } from "@/lib/desktop-session";

type Selection = { projectId: string; id: string; known: boolean };

// A session may be created or updated while a list request is in flight.
function mergeSessionPage(
  current: SessionInfo[],
  page: SessionInfo[],
): SessionInfo[] {
  const sessions = new Map(current.map((session) => [session.id, session]));
  for (const session of page) {
    const known = sessions.get(session.id);
    if (!known || known.sequence < session.sequence)
      sessions.set(session.id, session);
  }
  return Array.from(sessions.values());
}

/** Own the project thread list and its local draft identity. Opening or
 * switching a thread never sends a prompt or creates a host session. */
export function useAssistantSessions(
  projectId: string,
  readOnly: boolean,
  pending: PendingAiStarts,
  reportReadFailure: (error: unknown) => void,
) {
  const initial = useMemo<Selection>(
    () => ({ projectId, id: crypto.randomUUID(), known: false }),
    [projectId],
  );
  const [selected, setSelection] = useWorkspaceState(
    projectId,
    "agentSession",
    initial,
  );
  const view = useRef(selected);
  view.current = selected;
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [sessionCursor, setSessionCursor] = useState<SessionCursor | null>(
    null,
  );
  const [answerVisit, setAnswerVisit] = useState<{ session: string } | null>(
    null,
  );
  const inScope = useCallback(
    (session: SessionInfo) => session.projectId === projectId,
    [projectId],
  );

  const selectSession = useCallback(
    (id: string, revealAnswer = false) => {
      if (revealAnswer) setAnswerVisit({ session: id });
      setSelection({ projectId, id, known: true });
    },
    [projectId, setSelection],
  );
  const newSession = useCallback(() => {
    setSelection({ projectId, id: crypto.randomUUID(), known: false });
  }, [projectId, setSelection]);

  const remember = useCallback(
    (session: SessionInfo) => {
      if (!inScope(session)) return;
      if (view.current.id === session.id && !view.current.known)
        setSelection((current) =>
          current.id === session.id ? { ...current, known: true } : current,
        );
      setSessions((current) => {
        const index = current.findIndex((row) => row.id === session.id);
        if (index < 0) return [session, ...current];
        if (current[index].sequence > session.sequence) return current;
        return current.map((row, i) => (i === index ? session : row));
      });
    },
    [inScope, setSelection],
  );

  const ensureSession = useCallback(
    async (text: string, fallback: string) => {
      if (readOnly) throw new Error("sample_read_only");
      if (view.current.id !== selected.id || view.current.known) return;
      // Pin this draft before awaiting IPC so a late discovery cannot switch it.
      setSelection((current) =>
        current === initial ? { ...current } : current,
      );
      const created = await commands.agentSessionCreate({
        id: selected.id,
        projectId,
        title:
          [...text.replace(/\s+/g, " ").trim()].slice(0, 80).join("") ||
          fallback,
      });
      if (view.current.id === selected.id) remember(created);
    },
    [readOnly, selected.id, projectId, initial, setSelection, remember],
  );

  async function fork(messageId: string) {
    const branch = await commands.agentFork(selected.id, messageId);
    if (view.current.projectId !== projectId) return;
    remember(branch);
    if (view.current.id === selected.id) selectSession(branch.id);
  }

  useEffect(() => {
    if (!isTauri() || readOnly) return;
    let mounted = true;
    void commands
      .agentSessions(projectId, null)
      .then((page) => {
        if (!mounted) return;
        setSessions((current) =>
          mergeSessionPage(current.filter(inScope), page.sessions),
        );
        setSessionCursor(page.before);
        // Persist the initial draft identity. Never replace an explicit new
        // session or a submission made while discovery was in flight.
        const first = page.sessions[0];
        setSelection((current) =>
          current === initial && first && !pending.get(current.id)
            ? { projectId, id: first.id, known: true }
            : current,
        );
      })
      .catch((error) => {
        if (mounted) reportReadFailure(error);
      });
    return () => {
      mounted = false;
    };
    // Session discovery runs once per project scope. An explicit new session stays empty.
  }, [
    projectId,
    readOnly,
    pending,
    reportReadFailure,
    initial,
    setSelection,
    inScope,
  ]);

  // A new threads array notifies the runtime. Keep this stable on unrelated renders.
  const adapters = useMemo(
    () => ({
      threadList: {
        threadId: selected.id,
        threads: sessions.map(({ id, title }) => ({
          id,
          title,
          status: "regular" as const,
        })),
        onSwitchToThread: async (id: string) => {
          if (sessions.some((session) => session.id === id)) selectSession(id);
          // The history reader restores the new selection after the runtime reset.
          return { messages: [] };
        },
        onSwitchToNewThread: async () => newSession(),
      },
    }),
    [selected.id, sessions, selectSession, newSession],
  );

  return {
    selected,
    view,
    inScope,
    remember,
    ensureSession,
    fork,
    adapters,
    navigation: {
      sessions,
      newSession,
      selectSession,
      answerVisit,
      hasMoreSessions: sessionCursor != null,
      loadSessions: async () => {
        if (!sessionCursor) return;
        try {
          const page = await commands.agentSessions(projectId, sessionCursor);
          if (view.current.id !== selected.id) return;
          setSessionCursor(page.before);
          setSessions((current) => mergeSessionPage(current, page.sessions));
        } catch (error) {
          if (view.current.id === selected.id) reportReadFailure(error);
        }
      },
    },
  };
}
