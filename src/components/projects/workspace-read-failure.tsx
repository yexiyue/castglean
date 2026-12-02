import { useLingui } from "@lingui/react/macro";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { XIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type WorkspaceFeedbackSurface =
  | "source"
  | "directory"
  | "inspector"
  | "audio"
  | "audio-settings"
  | "assistant"
  | "split";

type Failure = {
  message: string;
  retry?: () => Promise<unknown>;
  locating?: boolean;
  relevant?: () => boolean;
};

export function useWorkspaceReadFailure(projectId: string, chapterId: string) {
  const scope = useMemo(
    () => ({ projectId, chapterId }),
    [projectId, chapterId],
  );
  const current = useRef(scope);
  current.current = scope;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const requests = useRef<Partial<Record<WorkspaceFeedbackSurface, symbol>>>(
    {},
  );
  const [failures, setFailures] = useState<
    Partial<
      Record<
        WorkspaceFeedbackSurface,
        { scope: typeof scope; failure: Failure }
      >
    >
  >({});
  const report = useCallback(
    (surface: WorkspaceFeedbackSurface, failure?: Failure) => {
      if (!mounted.current || current.current !== scope) return;
      setFailures((previous) => {
        if (!failure && !previous[surface]) return previous;
        return {
          ...previous,
          [surface]: failure ? { scope, failure } : undefined,
        };
      });
    },
    [scope],
  );

  const read = useCallback(
    async function read(
      surface: WorkspaceFeedbackSurface,
      message: string,
      operation: (isCurrent: () => boolean) => Promise<unknown>,
      options: { locating?: boolean; relevant?: () => boolean } = {},
      retrying = false,
    ): Promise<boolean> {
      const { locating, relevant } = options;
      const inScope = () =>
        mounted.current && current.current === scope && (relevant?.() ?? true);
      if (!inScope()) return false;
      const request = Symbol();
      requests.current[surface] = request;
      if (!retrying) report(surface);
      const isCurrent = () =>
        inScope() && requests.current[surface] === request;
      try {
        await operation(isCurrent);
        if (!isCurrent()) return false;
        report(surface);
        return true;
      } catch {
        if (isCurrent()) {
          report(surface, {
            message,
            locating,
            relevant,
            retry: async () => {
              if (isCurrent())
                await read(surface, message, operation, options, true);
            },
          });
        }
        return false;
      }
    },
    [report, scope],
  );

  return {
    read,
    report,
    failure: (surface: WorkspaceFeedbackSurface) => {
      const entry = failures[surface];
      if (entry?.scope === scope && (entry.failure.relevant?.() ?? true))
        return entry.failure;
    },
  };
}

export function WorkspaceReadFailure({
  failure,
  onDismiss,
  className,
}: {
  failure: Failure;
  onDismiss: () => void;
  className?: string;
}) {
  const { t } = useLingui();
  const [reading, setReading] = useState(false);
  const { retry } = failure;
  const dismissLabel = t`关闭提示`;
  let actionLabel = dismissLabel;
  if (retry) {
    actionLabel = failure.locating
      ? t({
          comment:
            "Retry locating the same manuscript passage after a read error.",
          message: "重试定位",
        })
      : t`重试读取`;
  }

  function runAction() {
    if (!retry) {
      onDismiss();
      return;
    }
    if (reading) return;
    setReading(true);
    void retry().finally(() => setReading(false));
  }

  return (
    <div
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5 text-xs",
        className,
      )}
      data-slot="workspace-read-failure"
    >
      <span role="alert" className="min-w-0 flex-1 text-destructive">
        {failure.message}
      </span>
      <Button
        size="xs"
        variant="ghost"
        aria-disabled={reading}
        onClick={runAction}
      >
        {actionLabel}
      </Button>
      {retry && (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={dismissLabel}
          title={dismissLabel}
          disabled={reading}
          onClick={onDismiss}
        >
          <XIcon />
        </Button>
      )}
    </div>
  );
}
