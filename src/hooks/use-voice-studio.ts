import { isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { useStudioOperations } from "@/hooks/use-studio-operations";
import {
  commands,
  events,
  type StudioJob,
  type StudioRequest,
  type StudioSnapshot,
} from "@/lib/bindings";
import type { DesignOrigin } from "@/lib/studio-operations";

export function mergeStudioJobs(previous: StudioJob[], incoming: StudioJob[]) {
  const byId = new Map(previous.map((job) => [job.id, job]));
  for (const job of incoming) {
    const old = byId.get(job.id);
    if (!old || old.sequence < job.sequence) byId.set(job.id, job);
  }
  return [...byId.values()].sort((a, b) => a.id - b.id);
}
export function useVoiceStudio() {
  const operations = useStudioOperations();
  const desktop = isTauri();
  const [snapshot, setSnapshot] = useState<StudioSnapshot>({
    sequence: 0,
    jobs: [],
    candidates: [],
  });

  const [hasSnapshot, setHasSnapshot] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [subscriptionError, setSubscriptionError] = useState(false);
  const [subscriptionAttempt, setSubscriptionAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  const [loading, setLoading] = useState(desktop);
  const mounted = useRef(false);
  const generation = useRef(0);
  const running = useRef(false);
  const refresh = useCallback(async () => {
    if (!desktop) return;
    const current = ++generation.current;
    setLoading(true);
    setLoadError(false);
    try {
      const next = await commands.voiceStudioSnapshot();
      if (mounted.current && current === generation.current) {
        operations.rememberJobs(next.jobs);
        setSnapshot((old) => ({
          sequence: next.sequence,
          jobs: mergeStudioJobs(
            old.jobs.filter(
              (job) =>
                job.sequence > next.sequence ||
                next.jobs.some((entry) => entry.id === job.id),
            ),
            next.jobs,
          ),
          candidates: next.candidates,
        }));

        setHasSnapshot(true);
      }
    } catch (cause) {
      if (mounted.current && current === generation.current) setLoadError(true);
      throw cause;
    } finally {
      if (mounted.current && current === generation.current) setLoading(false);
    }
  }, [desktop, operations]);
  const seenCompletion = useRef(operations.completion);
  useEffect(() => {
    if (seenCompletion.current !== operations.completion) {
      seenCompletion.current = operations.completion;
      void refresh().catch(() => {});
    }
  }, [operations.completion, refresh]);
  // Reconnect the event subscription after a failed listener registration.
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry explicitly restarts this subscription
  useEffect(() => {
    mounted.current = true;
    if (!desktop)
      return () => {
        mounted.current = false;
      };
    let stop: (() => void) | undefined;
    let alive = true;
    void events.studioUpdate
      .listen(({ payload }) => {
        if (!alive) return;
        operations.rememberJobs([payload]);
        setSnapshot((old) => {
          if (
            payload.sequence <= old.sequence &&
            !old.jobs.some((job) => job.id === payload.id)
          )
            return old;
          return { ...old, jobs: mergeStudioJobs(old.jobs, [payload]) };
        });
        if (["Succeeded", "Failed", "Cancelled"].includes(payload.state))
          void refresh().catch(() => {});
      })
      .then((unlisten) => {
        if (!alive) {
          unlisten();
          return;
        }
        stop = unlisten;
        setSubscriptionError(false);
        void refresh().catch(() => {});
      })
      .catch(() => {
        if (alive) {
          setLoadError(true);
          setSubscriptionError(true);
          setLoading(false);
        }
      });
    return () => {
      alive = false;
      mounted.current = false;
      generation.current++;
      stop?.();
    };
  }, [desktop, refresh, subscriptionAttempt, operations]);
  const run = useCallback(
    async <T>(operation: () => Promise<T>): Promise<T | undefined> => {
      if (!desktop || running.current) return;
      running.current = true;
      setPending(true);
      setError(null);
      try {
        const result = await operation();
        await refresh();
        return result;
      } catch (cause) {
        if (mounted.current)
          setError(typeof cause === "string" ? cause : String(cause));
      } finally {
        running.current = false;
        if (mounted.current) setPending(false);
      }
    },
    [desktop, refresh],
  );
  const start = (
    request: StudioRequest,
    origin: DesignOrigin | null = null,
    scope?: string,
    retryId?: number,
  ) => {
    const identity =
      scope && request.kind === "audition"
        ? `studio:audition:${JSON.stringify([scope, request.backend, request.model, request.voice])}`
        : `studio:${request.kind}`;
    return operations.start(
      identity,
      request,
      origin,
      scope,
      retryId === undefined ? undefined : operations.previews.retry(retryId),
    );
  };
  return {
    ...snapshot,

    hasSnapshot,
    error,
    loadError,
    retryLoad: () => {
      if (subscriptionError) {
        setLoading(true);
        setLoadError(false);
        setSubscriptionAttempt((attempt) => attempt + 1);
      } else void refresh().catch(() => {});
    },
    pending:
      pending ||
      [...operations.entries.keys()].some((key) => key.startsWith("studio:")),
    loading: loading && !hasSnapshot,
    refreshing: loading && hasSnapshot,
    desktop,
    refresh,
    run,
    start,
    scopeForJob: operations.scopeForJob,
    originForJob: operations.originForJob,
    originForCandidate: operations.originForCandidate,
    // A snapshot also contains project candidates and host-owned review audio.
    creationCandidates: (kind: "designed" | "imported") =>
      snapshot.candidates.filter(
        ({ id, voice, saved_id }) =>
          voice.origin.kind === kind &&
          (kind === "designed" || !saved_id) &&
          !id.startsWith("review-") &&
          !operations.originForCandidate(id),
      ),
  };
}
export type VoiceStudio = ReturnType<typeof useVoiceStudio>;
