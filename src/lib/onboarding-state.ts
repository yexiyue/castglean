import { useCallback, useEffect, useSyncExternalStore } from "react";
import { commands, type TelemetryPreferences_Serialize } from "@/lib/bindings";
import { desktop } from "@/lib/local-projects";
import { syncTelemetryState } from "@/lib/telemetry";

const DEFAULT_TELEMETRY: TelemetryPreferences_Serialize = {
  analyticsEnabled: false,
  errorReportingEnabled: false,
  internalInstall: false,
  prompted: false,
  installId: null,
};

type OnboardingSnapshot = {
  loading: boolean;
  onboardingCompleted: boolean | null;
  reopened: boolean;
  completing: boolean;
  completionFailed: boolean;
  telemetry: TelemetryPreferences_Serialize;
  telemetryDisabled: boolean;
  /** Effective internal marking (saved preference or process flag), owned by the host. */
  telemetryInternal: boolean;
  telemetrySaving: boolean;
};

const listeners = new Set<() => void>();
let initialized = false;
let state: OnboardingSnapshot = {
  loading: desktop,
  onboardingCompleted: null,
  reopened: false,
  completing: false,
  completionFailed: false,
  telemetry: DEFAULT_TELEMETRY,
  telemetryDisabled: false,
  telemetryInternal: false,
  telemetrySaving: false,
};

function publish(next: Partial<OnboardingSnapshot>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function ensureLoaded() {
  if (!desktop || initialized) return;
  initialized = true;
  commands
    .appStateSnapshot()
    .then((snapshot) => {
      const telemetry = snapshot.telemetry ?? DEFAULT_TELEMETRY;
      const telemetryDisabled = snapshot.telemetryDisabled ?? false;
      const telemetryInternal = snapshot.telemetryInternal ?? false;
      syncTelemetryState(telemetry, telemetryDisabled, telemetryInternal);
      publish({
        onboardingCompleted: snapshot.onboardingCompleted,
        reopened: !!snapshot.onboardingReopened,
        telemetry,
        telemetryDisabled,
        telemetryInternal,
        loading: false,
      });
    })
    .catch(() => {
      // 读取失败按未完成处理：引导仍可继续，不向用户暴露底层异常。
      publish({
        onboardingCompleted: false,
        loading: false,
        telemetryDisabled: true,
      });
    });
}

/**
 * 宿主持有的应用级状态。首次使用引导的完成标记只写入宿主，
 * 前端不缓存判定依据，浏览器预览没有该状态。
 */
export function useOnboardingState() {
  const snapshot = useSyncExternalStore(subscribe, () => state);

  useEffect(() => {
    ensureLoaded();
  }, []);

  const completeOnboarding = useCallback(async () => {
    if (!desktop || state.completing || state.onboardingCompleted) return false;
    publish({ completing: true, completionFailed: false });
    try {
      const result = await commands.appStateCompleteOnboarding();
      if (!result.onboardingCompleted) throw new Error("setup_incomplete");
      syncTelemetryState(
        result.telemetry,
        result.telemetryDisabled,
        result.telemetryInternal,
      );
      publish({
        onboardingCompleted: true,
        completing: false,
        telemetry: result.telemetry,
        telemetryDisabled: result.telemetryDisabled,
        telemetryInternal: result.telemetryInternal,
      });
      return true;
    } catch {
      publish({ completing: false, completionFailed: true });
      return false;
    }
  }, []);

  const resetOnboarding = useCallback(async () => {
    publish({
      onboardingCompleted: false,
      loading: false,
      reopened: true,
      completionFailed: false,
    });
    if (!desktop) return;
    try {
      await commands.appStateResetOnboarding();
    } catch {
      // 忽略持久化失败，保持当前会话可重新进入引导。
    }
  }, []);

  const setTelemetry = useCallback(
    async (analyticsEnabled: boolean, errorReportingEnabled: boolean) => {
      if (!desktop || state.telemetryDisabled) return;
      const previous = state.telemetry;
      const previousInternal = state.telemetryInternal;
      publish({
        telemetrySaving: true,
        telemetry: {
          ...previous,
          analyticsEnabled,
          errorReportingEnabled,
          prompted: true,
        },
      });
      try {
        const snapshot = await commands.appStateSetTelemetry(
          analyticsEnabled,
          errorReportingEnabled,
        );
        syncTelemetryState(
          snapshot.telemetry,
          snapshot.telemetryDisabled,
          snapshot.telemetryInternal,
        );
        publish({
          telemetry: snapshot.telemetry,
          telemetryDisabled: snapshot.telemetryDisabled,
          telemetryInternal: snapshot.telemetryInternal,
          telemetrySaving: false,
        });
      } catch {
        syncTelemetryState(previous, state.telemetryDisabled, previousInternal);
        publish({
          telemetry: previous,
          telemetryInternal: previousInternal,
          telemetrySaving: false,
        });
      }
    },
    [],
  );

  // Tagging only: independent of consent, so it stays available with analytics off.
  const setInternalInstall = useCallback(async (internalInstall: boolean) => {
    if (!desktop || state.telemetryDisabled) return;
    const previous = state.telemetry;
    const previousInternal = state.telemetryInternal;
    publish({
      telemetrySaving: true,
      telemetry: { ...previous, internalInstall },
      telemetryInternal: internalInstall || previousInternal,
    });
    try {
      const snapshot =
        await commands.appStateSetInternalInstall(internalInstall);
      syncTelemetryState(
        snapshot.telemetry,
        snapshot.telemetryDisabled,
        snapshot.telemetryInternal,
      );
      publish({
        telemetry: snapshot.telemetry,
        telemetryDisabled: snapshot.telemetryDisabled,
        telemetryInternal: snapshot.telemetryInternal,
        telemetrySaving: false,
      });
    } catch {
      syncTelemetryState(previous, state.telemetryDisabled, previousInternal);
      publish({
        telemetry: previous,
        telemetryInternal: previousInternal,
        telemetrySaving: false,
      });
    }
  }, []);

  return {
    loading: snapshot.loading,
    reopened: snapshot.reopened,
    completing: snapshot.completing,
    completionFailed: snapshot.completionFailed,
    onboardingCompleted: snapshot.onboardingCompleted,
    telemetry: snapshot.telemetry,
    telemetryDisabled: snapshot.telemetryDisabled,
    telemetryInternal: snapshot.telemetryInternal,
    telemetrySaving: snapshot.telemetrySaving,
    completeOnboarding,
    resetOnboarding,
    setTelemetry,
    setInternalInstall,
  };
}
