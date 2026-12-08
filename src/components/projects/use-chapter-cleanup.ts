import { useEffect, useRef, useState } from "react";
import { type ChapterCleanupInspection, commands } from "@/lib/bindings";

export function useChapterCleanup(projectId: string) {
  const [review, setReview] = useState<
    ChapterCleanupInspection | "loading" | "failed" | null
  >(null);
  const pending = useRef<symbol | null>(null);
  useEffect(
    () => () => {
      pending.current = null;
    },
    [],
  );

  function close() {
    pending.current = null;
    setReview(null);
  }

  async function inspect() {
    if (pending.current) return;
    const request = Symbol();
    pending.current = request;
    setReview("loading");
    try {
      const result = await commands.localProjectChapterCleanup(projectId);
      if (pending.current === request) setReview(result);
    } catch {
      if (pending.current === request) setReview("failed");
    } finally {
      if (pending.current === request) pending.current = null;
    }
  }

  return { review, close, inspect };
}
