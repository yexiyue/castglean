import { useCallback, useEffect, useSyncExternalStore } from "react";
import { commands, type TelemetryPreferences_Serialize } from "@/lib/bindings";
import { desktop } from "@/lib/local-projects";
import { syncTelemetryState } from "@/lib/telemetry";

const DEFAULT_TELEMETRY: TelemetryPreferences_Serialize = {
  analyticsEnabled: false,
  errorReportingEnabled: false,
  prompted: false,
  installId: null,
};

type OnboardingSnapshot = {
  loading: boolean;
  onboardingCompleted: boolean | null;
  telemetry: TelemetryPreferences_Serialize;
  telemetryDisabled: boolean;
  telemetrySaving: boolean;
};

const listeners = new Set<() => void>();
let initialized = false;
let state: OnboardingSnapshot = {
  loading: desktop,
  onboardingCompleted: null,
  telemetry: DEFAULT_TELEMETRY,
  telemetryDisabled: false,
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
      syncTelemetryState(telemetry, telemetryDisabled);
      publish({
        onboardingCompleted: snapshot.onboardingCompleted,
        telemetry,
        telemetryDisabled,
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
    // 本次会话先按已完成处理，写入失败不应让引导反复弹回。
    publish({
      onboardingCompleted: true,
      telemetry: { ...state.telemetry, prompted: true },
      loading: false,
    });
    if (!desktop) return;
    try {
      const snapshot = await commands.appStateCompleteOnboarding();
      if (snapshot?.telemetry) {
        syncTelemetryState(snapshot.telemetry, snapshot.telemetryDisabled);
        publish({
          onboardingCompleted: snapshot.onboardingCompleted,
          telemetry: snapshot.telemetry,
          telemetryDisabled: snapshot.telemetryDisabled,
          loading: false,
        });
      }
    } catch {
      // 宿主持久化失败只影响下次启动的判定，不打断当前流程。
    }
  }, []);

  const resetOnboarding = useCallback(async () => {
    publish({ onboardingCompleted: false, loading: false });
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
        syncTelemetryState(snapshot.telemetry, snapshot.telemetryDisabled);
        publish({
          telemetry: snapshot.telemetry,
          telemetryDisabled: snapshot.telemetryDisabled,
          telemetrySaving: false,
        });
      } catch {
        syncTelemetryState(previous, state.telemetryDisabled);
        publish({
          telemetry: previous,
          telemetrySaving: false,
        });
      }
    },
    [],
  );

  return {
    loading: snapshot.loading,
    onboardingCompleted: snapshot.onboardingCompleted,
    telemetry: snapshot.telemetry,
    telemetryDisabled: snapshot.telemetryDisabled,
    telemetrySaving: snapshot.telemetrySaving,
    completeOnboarding,
    resetOnboarding,
    setTelemetry,
  };
}
