import { useRouter } from "@tanstack/react-router";
import { isTauri } from "@tauri-apps/api/core";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  commands,
  type FilePreview,
  type ImportSource,
  type LocalProjectListItem,
  type LocalProjectSnapshot_Serialize,
} from "@/lib/bindings";
import { navigationOrigin } from "@/lib/desktop-session";
import { reportFrontendFault } from "@/lib/frontend-log";

export const desktop = isTauri();
const selectionStorageKey = "taletwill.pending-source-selections";
let staleSelectionCleanup: Promise<void> | undefined;

function selectionStorage<T>(access: (storage: Storage) => T): T {
  try {
    return access(sessionStorage);
  } catch (error) {
    reportFrontendFault("import_error", error);
    throw error;
  }
}

function prepareImportSelections() {
  if (!desktop) return Promise.resolve();
  if (!staleSelectionCleanup) {
    staleSelectionCleanup = (async () => {
      const stored = selectionStorage((storage) =>
        storage.getItem(selectionStorageKey),
      );
      let ids: unknown = [];
      try {
        ids = stored ? JSON.parse(stored) : [];
      } catch {
        // Invalid cached selections have no usable IDs to release.
      }
      if (Array.isArray(ids) && ids.every((id) => typeof id === "string"))
        await Promise.all(ids.map((id) => commands.localSourceRelease(id)));
      selectionStorage((storage) => storage.removeItem(selectionStorageKey));
    })().catch((error) => {
      staleSelectionCleanup = undefined;
      throw error;
    });
  }
  return staleSelectionCleanup;
}
type Draft = {
  title: string;
  description: string;
};
export type ImportSession = {
  files: FilePreview[];
  mode: "book" | "chapters" | "separate";
  manualOrder: boolean;
  autoTitle: string;
  bookDrafts: Record<string, string>;
  commandIds: Map<string, string>;
  completed: {
    id: string;
    filename: string;
    bytes: number;
    encoding: string;
  }[];
  errors: Record<string, string>;
  operations: Record<string, ImportSource>;
};
export function importModeLocked(session: ImportSession) {
  return (
    session.completed.length > 0 ||
    Object.keys(session.operations).length > 0 ||
    Object.keys(session.bookDrafts).length > 0
  );
}

/** open：只进入导入页（文件选择器由页面内的按钮或拖放触发）；drop：进入并接收窗口里松开的路径。 */
export type ImportRequest =
  | {
      kind: "open";
      clone?: import("./clone-application").CloneChoice;
      draft?: string;
      mode?: ImportSession["mode"];
    }
  | { kind: "drop"; paths: string[]; draft?: string };

type ProjectsState = {
  importRequest: ImportRequest | null;
  /** 打开导入页（传 null 只清空请求）。returnFocusTo 是返回来源页时归还焦点的控件。 */
  setImportRequest: (
    request: ImportRequest | null,
    returnFocusTo?: HTMLElement,
  ) => void;
  projects: LocalProjectListItem[];
  draft: Draft;
  setDraft: React.Dispatch<React.SetStateAction<Draft>>;
  upsertProject: (project: LocalProjectSnapshot_Serialize) => void;
  removeProject: (id: string) => Promise<void>;
  pendingSources: number;
  importSession: (projectId?: string) => ImportSession;
  updateImportSession: (
    session: ImportSession,
    update: (session: ImportSession) => void,
  ) => void;
  setImportMode: (session: ImportSession, mode: string) => void;
  bindImportSession: (session: ImportSession, projectId: string) => void;
  prepareImportSelections: () => Promise<void>;
  loading: boolean;
  hasProjectList: boolean;
  loadError: boolean;
  reloadProjects: () => void;
};
const Context = createContext<ProjectsState | null>(null);

/** Host-owned metadata projections. Source text and project edits remain in Rust. */
export function LocalProjectsProvider({ children }: { children: ReactNode }) {
  const [importRequest, showImport] = useState<ImportRequest | null>(null);
  const [projects, setProjects] = useState<LocalProjectListItem[]>([]);
  const [draft, setDraft] = useState<Draft>({
    title: "",
    description: "",
  });
  const sessions = useRef(new Map<string, ImportSession>());
  const pendingNewBook = useRef<string | undefined>(undefined);
  const deleted = useRef(new Set<string>());
  const pendingRef = useRef(0);
  const [, refreshSessions] = useState(0);
  const importSession = useCallback((projectId?: string) => {
    const key = projectId ?? "";
    let session = sessions.current.get(key);
    if (!session) {
      session = {
        files: [],
        mode: "book",
        manualOrder: false,
        autoTitle: "",
        bookDrafts: {},
        commandIds: new Map(),
        completed: [],
        errors: {},
        operations: {},
      };
      sessions.current.set(key, session);
    }
    return session;
  }, []);
  const updateImportSession = useCallback(
    (session: ImportSession, update: (session: ImportSession) => void) => {
      update(session);
      const id = pendingNewBook.current;
      if (id && sessions.current.get(id) === session && !session.files.length)
        pendingNewBook.current = undefined;
      const ids = Array.from(sessions.current.values()).flatMap((item) =>
        item.files.map((file) => file.id),
      );
      pendingRef.current = ids.length;
      if (desktop)
        selectionStorage((storage) =>
          storage.setItem(selectionStorageKey, JSON.stringify(ids)),
        );
      refreshSessions((version) => version + 1);
    },
    [],
  );
  function setImportMode(session: ImportSession, mode: string) {
    if (mode !== "book" && mode !== "chapters" && mode !== "separate") return;
    updateImportSession(session, (draft) => {
      draft.mode = mode;
    });
  }
  const bindImportSession = useCallback(
    (session: ImportSession, projectId: string) => {
      if (sessions.current.get("") === session) {
        sessions.current.delete("");
        pendingNewBook.current = projectId;
      }
      sessions.current.set(projectId, session);
    },
    [],
  );
  const router = useRouter();
  const setImportRequest = useCallback(
    (request: ImportRequest | null, returnFocusTo?: HTMLElement) => {
      if (!request) {
        showImport(null);
        return;
      }
      let next = request;
      if (request.draft) {
        const session = importSession(request.draft);
        if (!session.files.length && session.mode === "separate")
          session.mode = "book";
      } else {
        const id = pendingNewBook.current;
        if (id && sessions.current.get(id)?.files.length) {
          next = { ...request, draft: id };
        } else {
          pendingNewBook.current = undefined;
          const session = importSession();
          if (request.kind !== "drop" && request.mode && !session.files.length)
            session.mode = request.mode;
        }
      }
      showImport(next);
      // 导入是独立页面：所有入口经这里导航，并记下入口控件供返回时归还焦点。
      const importOrigin = navigationOrigin(
        router.state.location.href,
        returnFocusTo,
      );
      void router.navigate({
        to: "/import",
        // 保留既有参数（与设置页一致），地址变化只体现在路径上。
        search: (previous) => previous,
        state: (previous) => ({
          ...previous,
          importOrigin,
        }),
      });
    },
    [importSession, router],
  );
  const pendingSources = Array.from(sessions.current.values()).reduce(
    (count, session) => count + session.files.length,
    0,
  );
  const [loading, setLoading] = useState(desktop);
  const [hasProjectList, setHasProjectList] = useState(false);
  const [listAttempt, setListAttempt] = useState(0);
  const [loadError, setLoadError] = useState(false);
  useEffect(() => {
    if (!desktop) return;
    void prepareImportSelections().catch(() => {});
    function beforeUnload(event: BeforeUnloadEvent) {
      if (pendingRef.current) {
        event.preventDefault();
        event.returnValue = "";
      }
    }
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry the failed list read on demand.
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    setLoading(true);
    void commands
      .localProjectList()
      .then((items) => {
        if (!active) return;
        setHasProjectList(true);
        setLoadError(false);
        setProjects((current) => [
          ...current,
          ...items.filter(
            (item) =>
              !deleted.current.has(item.id) &&
              !current.some((p) => p.id === item.id),
          ),
        ]);
      })
      .catch(() => {
        if (active) setLoadError(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [listAttempt]);
  const upsertProject = useCallback(
    (project: LocalProjectSnapshot_Serialize) => {
      if (deleted.current.has(project.id)) return;
      const item = {
        id: project.id,
        title: project.title,
        description: project.description,
        revision: project.revision,
        sourceCount: project.sources.length,
        chapterCount: project.chapters.length,
      };
      setProjects((items) => {
        if (items.some((p) => p.id === item.id && p.revision > item.revision))
          return items;
        return [item, ...items.filter((p) => p.id !== item.id)];
      });
    },
    [],
  );
  async function removeProject(id: string) {
    const session = sessions.current.get(id);
    for (const pending of sessions.current.values()) {
      if (
        pending.files.some((file) => pending.bookDrafts[file.id] === id) ||
        (pending === session && importModeLocked(pending))
      )
        throw "busy";
    }
    await commands.localProjectDelete(id);
    deleted.current.add(id);
    if (session) {
      sessions.current.delete(id);
      updateImportSession(session, () => {});
      await Promise.all(
        session.files.map((file) =>
          commands.localSourceRelease(file.id).catch(() => {}),
        ),
      );
    }
    setProjects((items) => items.filter((item) => item.id !== id));
  }
  return (
    <Context.Provider
      value={{
        importRequest,
        setImportRequest,
        projects,
        draft,
        setDraft,
        upsertProject,
        removeProject,
        loading,
        hasProjectList,
        loadError,
        reloadProjects: () => setListAttempt((n) => n + 1),
        pendingSources,
        importSession,
        updateImportSession,
        bindImportSession,
        setImportMode,
        prepareImportSelections,
      }}
    >
      {children}
    </Context.Provider>
  );
}
export function useLocalProjects() {
  const value = useContext(Context);
  if (!value) throw new Error("LocalProjectsProvider is required");
  return value;
}
