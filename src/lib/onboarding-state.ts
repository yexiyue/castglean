import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  commands,
  type AppStateSnapshot_Serialize,
  type TelemetryPreferences_Serialize,
} from "@/lib/bindings";
import { observeInternalInstall } from "@/lib/direct-transport";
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
  telemetryInternalForced: boolean;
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
  telemetryInternalForced: false,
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

function telemetryFields(snapshot: AppStateSnapshot_Serialize) {
  const { telemetry, telemetryDisabled, telemetryInternalForced } = snapshot;
  return { telemetry, telemetryDisabled, telemetryInternalForced };
}

async function saveTelemetry(
  draft: Partial<TelemetryPreferences_Serialize>,
  save: () => Promise<AppStateSnapshot_Serialize>,
) {
  if (!desktop || state.telemetryDisabled || state.telemetrySaving) return;
  const previous = state.telemetry;
  publish({ telemetrySaving: true, telemetry: { ...previous, ...draft } });
  try {
    const result = await save();
    if ("internalInstall" in draft) {
      observeInternalInstall(result.telemetryInternal);
    } else {
      syncTelemetryState(
        result.telemetry,
        result.telemetryDisabled,
        result.telemetryInternal,
      );
    }
    publish({ ...telemetryFields(result), telemetrySaving: false });
  } catch {
    publish({ telemetry: previous, telemetrySaving: false });
  }
}

function ensureLoaded() {
  if (!desktop || initialized) return;
  initialized = true;
  commands
    .appStateSnapshot()
    .then((snapshot) => {
      syncTelemetryState(
        snapshot.telemetry,
        snapshot.telemetryDisabled,
        snapshot.telemetryInternal,
      );
      publish({
        onboardingCompleted: snapshot.onboardingCompleted,
        reopened: !!snapshot.onboardingReopened,
        ...telemetryFields(snapshot),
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
        ...telemetryFields(result),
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
    (analyticsEnabled: boolean, errorReportingEnabled: boolean) =>
      saveTelemetry(
        { analyticsEnabled, errorReportingEnabled, prompted: true },
        () =>
          commands.appStateSetTelemetry(
            analyticsEnabled,
            errorReportingEnabled,
          ),
      ),
    [],
  );

  const setInternalInstall = useCallback(async (internalInstall: boolean) => {
    if (state.telemetryInternalForced) return;
    await saveTelemetry({ internalInstall }, () =>
      commands.appStateSetInternalInstall(internalInstall),
    );
  }, []);

  return {
    loading: snapshot.loading,
    reopened: snapshot.reopened,
    completing: snapshot.completing,
    completionFailed: snapshot.completionFailed,
    onboardingCompleted: snapshot.onboardingCompleted,
    telemetry: snapshot.telemetry,
    telemetryDisabled: snapshot.telemetryDisabled,
    telemetryInternalForced: snapshot.telemetryInternalForced,
    telemetrySaving: snapshot.telemetrySaving,
    completeOnboarding,
    resetOnboarding,
    setTelemetry,
    setInternalInstall,
  };
}
