import { useLocation, useNavigate } from "@tanstack/react-router";
import type { Context, Dispatch, ReactNode, SetStateAction } from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { PendingAiStarts } from "@/lib/ai";
import { BindingOperationRegistry } from "@/lib/binding-operations";
import { CandidateOperationRegistry } from "@/lib/candidate-operations";
import { SegmentEditRegistry } from "@/lib/segment-edit-registry";
import { settingsSection } from "@/lib/settings-navigation";
import { StructureOperationRegistry } from "@/lib/structure-operation";
import { StudioOperationRegistry } from "@/lib/studio-operations";
import { VoiceEditOperations } from "@/lib/voice-edit-operations";

type WorkspaceValues = Record<string, unknown>;

/** 进入设置或导入等流程页时记下的入口控件，返回来源页时据此归还焦点。 */
interface NavigationOrigin {
  href: string;
  tag: string;
  opener: string | null;
  id: string;
  label: string | null;
  title: string | null;
  text: string;
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    cloneReview?: string;
    settingsOrigin?: NavigationOrigin;
    importOrigin?: NavigationOrigin;
  }
}

/** 记录来源页上的入口控件（优先 trigger，否则取当前焦点）；焦点不在可操作控件上时不记录。 */
export function navigationOrigin(
  href: string,
  trigger?: HTMLElement,
): NavigationOrigin | undefined {
  // 点击按钮在 macOS WebView 上不一定让按钮获得焦点，入口应显式传入触发控件。
  const element =
    trigger instanceof HTMLElement ? trigger : document.activeElement;
  if (
    !(element instanceof HTMLElement) ||
    !element.matches(
      "button, a[href], input, select, textarea, [role=combobox]",
    )
  )
    return;
  const label = element.getAttribute("aria-label");
  const title = element.getAttribute("title");
  return {
    href,
    tag: element.tagName,
    opener: element.getAttribute("data-settings-opener"),
    id: element.id,
    label,
    title,
    text:
      label || element.id || title
        ? ""
        : (element.textContent?.trim().slice(0, 120) ?? ""),
  };
}

interface DesktopSession {
  openIds: string[];
  openTab: (id: string) => void;
  closeTab: (id: string) => void;
  registerExitGuard: (id: string, guard: () => Promise<boolean>) => () => void;
  canCloseTab: (id: string) => Promise<boolean>;
  canCloseAll: () => Promise<boolean>;
  hasPendingCandidateOperations: () => boolean;
  hasPendingBindingOperations: () => boolean;
  hasPendingSegmentEdits: () => boolean;
  hasUnsavedVoiceEdits: () => boolean;
  hasPendingStudioOperations: () => boolean;
  hasPendingAiStarts: () => boolean;
  hasUnsavedConnectionSettings: () => boolean;
  hasUnsavedStructure: () => boolean;
  workspace: (id: string) => WorkspaceValues;
  /** 打开设置页面（/settings），可带分区深链；已是设置页时仅替换分区。
   *  同时记住触发元素（优先 returnFocusTo，如菜单触发按钮——菜单项本身
   *  在 portal 里，设置页打开后会随容器隐藏而不可聚焦），离开设置页时
   *  由 restoreSettingsFocus 归还焦点。 */
  openSettings: (section?: string, returnFocusTo?: HTMLElement) => void;
  /** 焦点归还：回到打开设置（或其他记录了来源的流程页）之前的元素。 */
  restoreSettingsFocus: (origin: NavigationOrigin) => () => void;
}
const SessionContext: Context<DesktopSession | null> =
  import.meta.hot?.data.desktopContext ??
  createContext<DesktopSession | null>(null);
if (import.meta.hot) import.meta.hot.data.desktopContext = SessionContext;
export function DesktopSessionProvider({ children }: { children: ReactNode }) {
  const [openIds, setOpenIds] = useState<string[]>([]);
  const navigate = useNavigate();
  const location = useLocation();
  const workspaces = useRef(new Map<string, WorkspaceValues>());
  const exitGuards = useRef(new Map<string, () => Promise<boolean>>());
  // 浮层已路由化：设置是独立页面（/settings?section=），
  // 入口与失败路径统一走 openSettings 导航。
  const onSettingsPage = location.pathname === "/settings";
  const openTab = useCallback(
    (id: string) =>
      setOpenIds((current) =>
        current.includes(id) ? current : [...current, id],
      ),
    [],
  );
  const closeTab = useCallback(
    (id: string) =>
      setOpenIds((current) => current.filter((tab) => tab !== id)),
    [],
  );
  const registerExitGuard = useCallback(
    (id: string, guard: () => Promise<boolean>) => {
      exitGuards.current.set(id, guard);
      return () => {
        if (exitGuards.current.get(id) === guard) exitGuards.current.delete(id);
      };
    },
    [],
  );
  const canCloseTab = useCallback(
    (id: string) => exitGuards.current.get(id)?.() ?? Promise.resolve(true),
    [],
  );
  const canCloseAll = useCallback(async () => {
    for (const guard of exitGuards.current.values()) {
      if (!(await guard())) return false;
    }
    return true;
  }, []);
  const hasPendingCandidateOperations = useCallback(
    () =>
      Array.from(workspaces.current.values()).some(
        (values) =>
          values.candidateOperations instanceof CandidateOperationRegistry &&
          values.candidateOperations.entries.size > 0,
      ),
    [],
  );
  const hasPendingBindingOperations = useCallback(
    () =>
      Array.from(workspaces.current.values()).some(
        (values) =>
          values.bindingOperations instanceof BindingOperationRegistry &&
          values.bindingOperations.hasPending(),
      ),
    [],
  );
  const hasPendingSegmentEdits = useCallback(
    () =>
      Array.from(workspaces.current.values()).some(
        (values) =>
          values.segmentEditRegistry instanceof SegmentEditRegistry &&
          values.segmentEditRegistry.hasPending(),
      ),
    [],
  );
  const hasUnsavedVoiceEdits = useCallback(() => {
    const edits = workspaces.current.get("voices")?.editOperations;
    return edits instanceof VoiceEditOperations && edits.hasUnsaved();
  }, []);
  const hasPendingStudioOperations = useCallback(() => {
    const operations = workspaces.current.get("voices")?.studioOperations;
    return (
      operations instanceof StudioOperationRegistry && operations.hasPending()
    );
  }, []);
  const hasPendingAiStarts = useCallback(
    () =>
      Array.from(workspaces.current.values()).some(
        (values) =>
          values.agentPendingStarts instanceof PendingAiStarts &&
          values.agentPendingStarts.hasPending(),
      ),
    [],
  );
  const hasUnsavedConnectionSettings = useCallback(() => {
    const settings = workspaces.current.get("settings");
    return (
      settings?.unsavedConnection === true ||
      settings?.unsavedEngineSettings === true
    );
  }, []);
  const hasUnsavedStructure = useCallback(
    () =>
      Array.from(workspaces.current.values()).some(
        (values) =>
          (values.structureOperations instanceof StructureOperationRegistry &&
            values.structureOperations.hasPending()) ||
          Object.keys(values).some(
            (key) =>
              key.startsWith("structure:edit:") ||
              key.startsWith("structure:volume:") ||
              key === "structure:rules",
          ),
      ),
    [],
  );
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => {
      if (hasUnsavedStructure()) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [hasUnsavedStructure]);
  const lastSettingsSection = useRef(settingsSection(undefined));
  useEffect(() => {
    if (onSettingsPage) {
      lastSettingsSection.current = settingsSection(location.search.section);
    }
  }, [onSettingsPage, location.search.section]);
  const openSettings = useCallback(
    (section?: string, returnFocusTo?: HTMLElement) => {
      if (onSettingsPage && section === undefined) return;
      void navigate({
        to: "/settings",
        // 保留既有参数（fixture/主题等透传），section 指向目标分区
        search: (previous) => ({
          ...previous,
          section: section ?? lastSettingsSection.current,
        }),
        state: (previous) => ({
          settingsOrigin: onSettingsPage
            ? previous.settingsOrigin
            : navigationOrigin(location.href, returnFocusTo),
        }),
        // 已在设置页时只替换分区：后退一次离开设置，
        // 不逐个回退分区。
        replace: onSettingsPage,
      });
    },
    [location.href, navigate, onSettingsPage],
  );
  const restoreSettingsFocus = useCallback((opener: NavigationOrigin) => {
    let focused: HTMLElement | undefined;
    const focusOpener = (): boolean => {
      if (focused?.isConnected) return true;
      if (focused && document.activeElement !== document.body) return true;
      const matches = (element: HTMLElement): boolean => {
        if (element.getClientRects().length === 0) return false;
        if (opener.opener)
          return element.getAttribute("data-settings-opener") === opener.opener;
        if (opener.label)
          return element.getAttribute("aria-label") === opener.label;
        // 提示文字在重新挂载后保持不变；同一章的标题在目录和工作台顶栏各出现一次，
        // 按提示文字区分顶栏入口。
        if (opener.title) return element.getAttribute("title") === opener.title;
        // Generated component IDs can be reused by a different control after remount.
        if (opener.id) return element.id === opener.id;
        return (
          !!opener.text &&
          element.textContent?.trim().slice(0, 120) === opener.text
        );
      };
      const target = Array.from(document.getElementsByTagName(opener.tag)).find(
        (element): element is HTMLElement =>
          element instanceof HTMLElement && matches(element),
      );
      if (!target) return false;
      target.focus({ preventScroll: true });
      if (document.activeElement === target) focused = target;
      return focused === target;
    };
    // A loading shell can contain the same trigger before the destination remounts.
    // Follow its replacement without taking focus away from a control the user chose.
    const observer = new MutationObserver(focusOpener);
    const timeout = window.setTimeout(cleanup, 3000);
    function cleanup(): void {
      observer.disconnect();
      window.clearTimeout(timeout);
    }
    observer.observe(document.body, { childList: true, subtree: true });
    focusOpener();
    return cleanup;
  }, []);
  const workspace = useCallback((id: string) => {
    let values = workspaces.current.get(id);
    if (!values) {
      values = {};
      workspaces.current.set(id, values);
    }
    return values;
  }, []);
  return (
    <SessionContext.Provider
      value={{
        openIds,
        openTab,
        closeTab,
        registerExitGuard,
        canCloseTab,
        canCloseAll,
        hasPendingCandidateOperations,
        hasPendingBindingOperations,
        hasPendingSegmentEdits,
        hasUnsavedVoiceEdits,
        hasPendingStudioOperations,
        hasPendingAiStarts,
        hasUnsavedConnectionSettings,
        hasUnsavedStructure,
        workspace,
        openSettings,
        restoreSettingsFocus,
      }}
    >
      {children}
    </SessionContext.Provider>
  );
}
export function useDesktopSession() {
  const session = useContext(SessionContext);
  if (!session) throw new Error("DesktopSessionProvider is required");
  return session;
}
/** Route loading/failure navigation can render before the desktop session mounts. */
export function useOpenSettings(): DesktopSession["openSettings"] {
  const session = useContext(SessionContext);
  const navigate = useNavigate();
  const href = useLocation({ select: (location) => location.href });
  return useCallback(
    (section?: string, returnFocusTo?: HTMLElement) => {
      if (session) session.openSettings(section, returnFocusTo);
      else
        void navigate({
          to: "/settings",
          search: (previous) => ({
            ...previous,
            section: settingsSection(section),
          }),
          state: { settingsOrigin: navigationOrigin(href, returnFocusTo) },
        });
    },
    [href, session, navigate],
  );
}

/** View state survives route changes; it never becomes authoritative project data. */
export function useWorkspaceState<T>(
  id: string,
  key: string,
  initial: T,
): [T, Dispatch<SetStateAction<T>>] {
  const { workspace } = useDesktopSession();
  const values = workspace(id);
  const scopeRef = useRef<{
    values: WorkspaceValues;
    key: string;
    initial: T;
  } | null>(null);
  if (
    !scopeRef.current ||
    scopeRef.current.values !== values ||
    scopeRef.current.key !== key
  )
    scopeRef.current = { values, key, initial };
  const scope = scopeRef.current;
  const [, refresh] = useState(0);
  const value = key in values ? (values[key] as T) : scope.initial;
  const update: Dispatch<SetStateAction<T>> = useCallback(
    (next) => {
      // Persist the session draft before React can unmount this view. A state
      // updater may otherwise never run when selection and navigation coincide.
      const current = key in values ? (values[key] as T) : scope.initial;
      const resolved =
        typeof next === "function" ? (next as (value: T) => T)(current) : next;
      values[key] = resolved;
      refresh((version) => version + 1);
    },
    [values, key, scope],
  );
  return [value, update];
}
