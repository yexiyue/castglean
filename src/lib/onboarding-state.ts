import { useCallback, useEffect, useSyncExternalStore } from "react";
import { commands } from "@/lib/bindings";
import { desktop } from "@/lib/local-projects";

type OnboardingSnapshot = {
  loading: boolean;
  onboardingCompleted: boolean | null;
};

const listeners = new Set<() => void>();
let initialized = false;
let state: OnboardingSnapshot = {
  loading: desktop,
  onboardingCompleted: null,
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
      publish({
        onboardingCompleted: snapshot.onboardingCompleted,
        loading: false,
      });
    })
    .catch(() => {
      // 读取失败按未完成处理：引导仍可继续，不向用户暴露底层异常。
      publish({ onboardingCompleted: false, loading: false });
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
    publish({ onboardingCompleted: true, loading: false });
    if (!desktop) return;
    try {
      await commands.appStateCompleteOnboarding();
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

  return {
    loading: snapshot.loading,
    onboardingCompleted: snapshot.onboardingCompleted,
    completeOnboarding,
    resetOnboarding,
  };
}
