import { zodResolver } from "@hookform/resolvers/zod";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  type ComponentProps,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Controller, useFieldArray, useForm } from "react-hook-form";
import { z } from "zod";
import { AppState } from "@/components/app-state";
import {
  ChevronDownIcon,
  DownloadIcon,
  ExternalLinkIcon,
  LoaderCircleIcon,
  PlusIcon,
} from "@/components/icons";
import {
  ListRefreshError,
  ListRefreshing,
  ListResults,
} from "@/components/resource-list";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { SearchInput } from "@/components/ui/search-input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import {
  publishLlmSnapshot,
  refreshLlmConnections,
  useLlmConnections,
} from "@/hooks/use-llm-connections";
import type {
  AdvertisedReasoning,
  ConnectionChange_Deserialize,
  ListedModel,
  LlmConnection,
  LlmModel,
  LlmProtocol,
  ModelReasoning,
  ProbeKind,
  ReasoningSetting,
} from "@/lib/bindings";
import { commands } from "@/lib/bindings";
import { useDesktopSession } from "@/lib/desktop-session";
import { llmErrorKey, llmErrors } from "@/lib/llm";
import { reasoningChoices, useReasoningLabels } from "@/lib/reasoning";
import {
  LlmConnectionDetail,
  LlmConnectionList,
  LlmConnectionSkeletons,
  type ProbeRun,
} from "./llm-connection-browser";
import { LlmModelCatalog } from "./llm-model-catalog";
import {
  compactTokens,
  LlmModelLabel,
  matchesLlmModel,
} from "./llm-model-label";
import { LlmProbeAnnouncement, probeKinds } from "./llm-model-probe-row";
import { customProviderId, LlmProviderPicker } from "./llm-provider-picker";
import {
  type LlmProviderPreset,
  matchesPreset,
  protocolEndpoints,
} from "./llm-provider-presets";
import { SettingsPageHeader } from "./settings-page-header";

type ConnectionView =
  | { kind: "list" }
  | { kind: "add"; preset?: LlmProviderPreset | null }
  | { kind: "detail"; id: string; modelId?: string }
  | {
      kind: "edit";
      connection: LlmConnection;
      modelId?: string;
    };

const MAX_CONNECTION_MODELS = 256;
const skipKeyDiscoverySelector =
  '[data-skip-key-discovery], [data-slot="provider-tag"], button[type="submit"]';

function validText(value: string, limit: number) {
  return (
    !!value.trim() &&
    [...value].length <= limit &&
    ![...value].some((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code < 32 || (code >= 127 && code <= 159);
    })
  );
}

const manualModelSchema = z
  .object({
    modelId: z.string().refine((value) => validText(value.trim(), 256)),
    modelName: z.string(),
  })
  .refine(
    (value) => validText(value.modelName.trim() || value.modelId.trim(), 120),
    { path: ["modelName"] },
  );

const optionalCapacity = z
  .string()
  .refine(
    (value) =>
      value === "" ||
      (/^[0-9]+$/.test(value) &&
        Number(value) >= 1 &&
        Number(value) <= 4294967295),
  );
const modelSchema = z.object({
  id: z.string(),
  modelId: z.string(),
  name: z.string(),
  contextWindow: optionalCapacity,
  maxOutputTokens: optionalCapacity,
  reasoning: z
    .enum([
      "lowest",
      "provider_default",
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ])
    .optional(),
  advertisedReasoning: z.custom<AdvertisedReasoning>().nullish(),
});
type ModelDraft = z.infer<typeof modelSchema>;

function modelDraft(model: LlmModel): ModelDraft {
  return {
    ...model,
    contextWindow: model.contextWindow?.toString() ?? "",
    maxOutputTokens: model.maxOutputTokens?.toString() ?? "",
  };
}

function modelValue(model: ModelDraft): LlmModel {
  return {
    ...model,
    contextWindow:
      model.contextWindow === "" ? null : Number(model.contextWindow),
    maxOutputTokens:
      model.maxOutputTokens === "" ? null : Number(model.maxOutputTokens),
  };
}

const connectionSchema = z.object({
  name: z.string().refine((value) => validText(value, 120)),
  protocol: z.enum(["openai", "anthropic", "gemini"]),
  endpoint: z.string().refine((value) => {
    try {
      const url = new URL(value);
      return (
        ["http:", "https:"].includes(url.protocol) &&
        !!url.hostname &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash
      );
    } catch {
      return false;
    }
  }),
  models: z.array(modelSchema).max(MAX_CONNECTION_MODELS),
  removeKey: z.boolean(),
});

type ConnectionDraft = z.infer<typeof connectionSchema>;
type AutoAddedModels = { added: number; omitted: number };
type ListSource = "button" | "refresh" | "automatic" | "save";
type AutomaticModels = ReadonlyMap<string, ModelDraft> | null;
type PresetDraft = {
  values: ConnectionDraft;
  dirty: boolean;
  key: string;
  advancedOpen: boolean;
  reasoningChanged: boolean;
  attempted: boolean;
  automaticModels: AutomaticModels;
  remote: ListedModel[] | null;
  autoAdded: AutoAddedModels | null;
  listError: string | null;
};

function connectionDefaults(
  connection: LlmConnection | null,
  preset?: LlmProviderPreset | null,
  name = "",
): ConnectionDraft {
  return {
    name: connection?.name ?? name,
    protocol: connection?.protocol ?? preset?.protocol ?? "openai",
    endpoint: connection?.endpoint ?? preset?.endpoint ?? "",
    models: (connection?.models ?? []).map(modelDraft),
    removeKey: false,
  };
}

export function LlmSettings({
  active,
  sectionTitle,
}: {
  active: boolean;
  sectionTitle: string;
}) {
  const { t, i18n } = useLingui();
  const formId = useId();
  const connectionSection = useRef<HTMLElement>(null);
  const snapshot = useLlmConnections();
  const [readingConnections, setReadingConnections] = useState(isTauri);
  const [connectionReadError, setConnectionReadError] = useState<ReturnType<
    typeof llmErrorKey
  > | null>(null);
  const connectionLoadingLabel = t`正在读取文本模型连接…`;
  const initialRead = readingConnections && !snapshot;
  const readError = connectionReadError
    ? i18n._(llmErrors[connectionReadError])
    : null;
  const { workspace } = useDesktopSession();
  const setSnapshot = publishLlmSnapshot;
  const [{ view, focus }, setNavigation] = useState<{
    view: ConnectionView;
    focus: string | null;
  }>({ view: { kind: "list" }, focus: null });
  const detail =
    view.kind === "detail"
      ? snapshot?.connections.find((connection) => connection.id === view.id)
      : null;
  const adding = view.kind === "add";
  const preset = adding ? view.preset : undefined;
  const selectedProviderId =
    preset?.id ?? (preset === null ? customProviderId : "");
  const formOpen = view.kind === "edit" || (adding && !!selectedProviderId);
  const editing = view.kind === "edit" ? view.connection : null;
  const editingModelId = view.kind === "edit" ? view.modelId : undefined;
  const presetDrafts = useRef(new Map<string, PresetDraft>());
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [modelOptions, setModelOptions] = useState<string | null>(null);
  const [modelQuery, setModelQuery] = useState("");
  const modelSearch = useRef<HTMLInputElement>(null);
  const form = useForm({
    resolver: zodResolver(connectionSchema),
    shouldFocusError: false,
    defaultValues: connectionDefaults(null),
  });
  const { protocol, endpoint, models, removeKey } = form.watch();
  const {
    fields: modelRows,
    append: appendModel,
    remove: removeModel,
  } = useFieldArray({
    control: form.control,
    name: "models",
    keyName: "rowKey",
  });
  const visibleModelRows = modelRows.flatMap((row, index) => {
    const model = models[index] ?? row;
    return matchesLlmModel(model, modelQuery) ? [{ row, model, index }] : [];
  });
  const [key, setKey] = useState("");
  const skipBlurDiscovery = useRef(false);
  const [keyError, setKeyError] = useState(false);
  const [credentialLinkFailed, setCredentialLinkFailed] = useState(false);
  const samePresetEndpoint = matchesPreset(preset, protocol, endpoint);
  const keyRequired = samePresetEndpoint && preset.group !== "local";
  const manualModel = useForm({
    resolver: zodResolver(manualModelSchema),
    defaultValues: { modelId: "", modelName: "" },
  });
  const [manualOpen, setManualOpen] = useState(false);
  const [remote, setRemote] = useState<ListedModel[] | null>(null);
  const [listSource, setListSource] = useState<ListSource | null>(null);
  const fetchingRemote = listSource !== null;
  const listInFlight = useRef<symbol | null>(null);
  const listAttempted = useRef(false);
  const automaticModels = useRef<AutomaticModels>(null);
  const [autoAdded, setAutoAdded] = useState<AutoAddedModels | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const catalogButton = useRef<HTMLButtonElement>(null);
  const candidates =
    samePresetEndpoint && (listError || remote?.length === 0)
      ? preset.candidateModelIds
      : undefined;
  const fromPreset = !remote?.length && !!candidates?.length;
  const catalogEntries = remote?.length
    ? remote
    : (candidates ?? []).map((modelId) => ({
        model: {
          id: modelId,
          modelId,
          name: modelId,
          contextWindow: null,
          maxOutputTokens: null,
          reasoning: "lowest" as const,
          advertisedReasoning: null,
        },
        outputLimit: null,
      }));
  const [reasoningChanged, setReasoningChanged] = useState(false);
  const [mutating, setBusy] = useState(false);
  const busy = mutating || fetchingRemote;
  const [pendingSave, setPendingSave] = useState<{
    operationId: string;
    change: ConnectionChange_Deserialize;
  } | null>(null);
  const editorLocked =
    mutating || !!pendingSave || (fetchingRemote && listSource !== "automatic");
  const [recoveryRead, setRecoveryRead] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [probeRun, setProbeRun] = useState<ProbeRun | null>(null);
  const activeProbe = useRef<{ id: string; stopping: boolean } | null>(null);
  const mounted = useRef(true);
  const pendingFocus = useRef(false);
  const saving = useRef(false);
  const draftDirty = form.formState.isDirty;
  const unsavedConnection =
    formOpen &&
    (draftDirty ||
      manualModel.formState.isDirty ||
      !!key ||
      removeKey ||
      !!pendingSave ||
      busy ||
      (adding &&
        [...presetDrafts.current.values()].some(
          (draft) => draft.dirty || draft.key,
        )));

  useEffect(() => {
    if (!active) {
      setCatalogOpen(false);
      setManualOpen(false);
    }
  }, [active]);

  useEffect(() => {
    const settings = workspace("settings");
    settings.unsavedConnection = unsavedConnection;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!unsavedConnection) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      settings.unsavedConnection = false;
      window.removeEventListener("beforeunload", beforeUnload);
    };
  }, [unsavedConnection, workspace]);

  const readConnections = useCallback(async () => {
    setReadingConnections(true);
    setConnectionReadError(null);
    try {
      await refreshLlmConnections();
    } catch (cause) {
      if (mounted.current) setConnectionReadError(llmErrorKey(cause));
    } finally {
      if (mounted.current) setReadingConnections(false);
    }
  }, []);
  const retryConnections = (
    <Button variant="outline" onClick={() => void readConnections()}>
      <Trans comment="重新读取 LLM 配置">重新读取</Trans>
    </Button>
  );
  useEffect(() => {
    mounted.current = true;
    if (isTauri()) void readConnections();
    return () => {
      mounted.current = false;
    };
  }, [readConnections]);

  useEffect(() => {
    if (busy || !focus || !pendingFocus.current) return;
    pendingFocus.current = false;
    document.getElementById(`${formId}-${focus}`)?.focus();
  }, [busy, focus, formId]);

  function show(next: ConnectionView, focus: string | null) {
    if (view.kind !== next.kind) {
      const content = connectionSection.current?.closest(
        '[data-slot="settings-content"]',
      );
      if (content) content.scrollTop = 0;
    }
    pendingFocus.current = !!focus;
    setError(null);
    setNavigation({ view: next, focus });
  }

  function showList(connectionId?: string) {
    show({ kind: "list" }, connectionId ? `connection-${connectionId}` : "add");
  }

  // 返回失败原因供确认弹窗就地展示，成功返回 null。
  async function run(action: () => Promise<void>): Promise<string | null> {
    setBusy(true);
    setError(null);
    try {
      await action();
      return null;
    } catch (cause) {
      const failure = i18n._(llmErrors[llmErrorKey(cause)]);
      if (mounted.current) setError(failure);
      return failure;
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  function showDetail(id: string, modelId?: string, focusFallback = "detail") {
    show(
      { kind: "detail", id, modelId },
      modelId ? `model-${modelId}` : focusFallback,
    );
  }

  function clearRemoteModels() {
    listInFlight.current = null;
    listAttempted.current = false;
    setListSource(null);
    setRemote(null);
    setListError(null);
    setAutoAdded(null);
    setCatalogOpen(false);
  }

  function invalidateDiscovery() {
    clearRemoteModels();
    const imported = automaticModels.current;
    automaticModels.current = null;
    if (!imported) return;
    const stale = form.getValues("models").flatMap((model, index) => {
      const original = imported.get(model.id);
      return original &&
        model.contextWindow === original.contextWindow &&
        model.maxOutputTokens === original.maxOutputTokens &&
        model.reasoning === original.reasoning
        ? [index]
        : [];
    });
    if (stale.length) removeModel(stale);
  }

  function discardConnectionDrafts() {
    presetDrafts.current.clear();
    automaticModels.current = null;
    clearRemoteModels();
    setReasoningChanged(false);
    form.reset(connectionDefaults(null));
    manualModel.reset();
    setKey("");
  }

  function cancelEdit() {
    if (mutating || saving.current || pendingSave) return;
    discardConnectionDrafts();
    if (editing) {
      showDetail(editing.id, editingModelId, "edit");
    } else {
      showList();
    }
  }

  function resetEditor(modelId?: string) {
    setKeyError(false);
    setCredentialLinkFailed(false);
    setModelOptions(modelId ?? null);
    setModelQuery("");
    manualModel.reset();
    setManualOpen(false);
  }

  function selectPreset(selection: LlmProviderPreset | null, name: string) {
    const nextId = selection?.id ?? customProviderId;
    if (
      mutating ||
      saving.current ||
      pendingSave ||
      nextId === selectedProviderId
    )
      return;
    if (selectedProviderId) {
      presetDrafts.current.set(selectedProviderId, {
        values: form.getValues(),
        dirty: draftDirty,
        key,
        advancedOpen,
        reasoningChanged,
        attempted: listAttempted.current,
        automaticModels: automaticModels.current,
        remote,
        autoAdded,
        listError,
      });
    }
    const draft = presetDrafts.current.get(nextId);
    presetDrafts.current.delete(nextId);
    const defaults = connectionDefaults(null, selection, name);
    const values = draft?.values ?? defaults;
    clearRemoteModels();
    resetEditor();
    form.reset(defaults);
    if (draft) form.reset(values, { keepDefaultValues: true });
    const credential = draft?.key ?? "";
    setKey(credential);
    setAdvancedOpen(draft?.advancedOpen ?? !selection);
    setReasoningChanged(draft?.reasoningChanged ?? false);
    listAttempted.current = draft?.attempted ?? false;
    automaticModels.current = draft?.automaticModels ?? null;
    setRemote(draft?.remote ?? null);
    setAutoAdded(draft?.autoAdded ?? null);
    setListError(draft?.listError ?? null);
    show({ kind: "add", preset: selection }, null);
    if (
      !listAttempted.current &&
      matchesPreset(selection, values.protocol, values.endpoint) &&
      (selection.group === "local" || credential.trim())
    ) {
      void fetchRemoteModels({
        source: "automatic",
        selectedPreset: selection,
        credential,
      });
    }
  }

  function edit(connection: LlmConnection, modelId?: string) {
    form.reset(connectionDefaults(connection));
    clearRemoteModels();
    resetEditor(modelId);
    setKey("");
    automaticModels.current = null;
    setReasoningChanged(false);
    setAdvancedOpen(!modelId);
    show(
      { kind: "edit", connection, modelId },
      modelId ? `parameters-${modelId}` : "name",
    );
  }

  function hasRequiredKey(required = keyRequired, value = key) {
    if (!required || value.trim()) return true;
    setKeyError(true);
    document.getElementById(`${formId}-key`)?.focus();
    return false;
  }

  async function save(values: ConnectionDraft) {
    if (
      saving.current ||
      listInFlight.current ||
      pendingSave ||
      !hasRequiredKey()
    )
      return;
    if (!editing && !listAttempted.current) {
      const result = await fetchRemoteModels({ source: "save" });
      if (
        !mounted.current ||
        result === "discarded" ||
        result === "limited" ||
        (result === "empty" && !values.models.length)
      )
        return;
    }
    const { removeKey: removeKeyIntent, ...configuration } = values;
    const credential = key
      ? { kind: "replace" as const, value: key }
      : removeKeyIntent
        ? { kind: "remove" as const }
        : { kind: "keep" as const };
    const operation = {
      operationId: crypto.randomUUID(),
      change: {
        id: editing?.id ?? crypto.randomUUID(),
        expectedRevision: editing?.revision ?? null,
        ...configuration,
        models: form.getValues("models").map(modelValue),
        credential,
      },
    };
    setPendingSave(operation);
    setRecoveryRead(false);
    await executeSave(operation);
  }

  async function executeSave(operation: {
    operationId: string;
    change: ConnectionChange_Deserialize;
  }) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError(null);
    try {
      const next = await commands.llmUpdateConnection(
        operation.change,
        operation.operationId,
      );
      if (mounted.current) {
        setPendingSave(null);
        discardConnectionDrafts();
        setSnapshot(next);
        const id = operation.change.id;
        const saved = next.connections.find(
          (connection) => connection.id === id,
        );
        if (saved) {
          const savedModelId = saved.models.some(
            (model) => model.id === editingModelId,
          )
            ? editingModelId
            : undefined;
          showDetail(saved.id, savedModelId);
        } else {
          showList();
        }
      }
    } catch (cause) {
      if (mounted.current) setError(i18n._(llmErrors[llmErrorKey(cause)]));
    } finally {
      saving.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function addModels(additions: readonly LlmModel[]) {
    const configured = form.getValues("models");
    const knownIds = new Set(configured.map((model) => model.modelId));
    const newModels: ModelDraft[] = [];
    let omitted = 0;
    for (const model of additions) {
      if (knownIds.has(model.modelId)) continue;
      knownIds.add(model.modelId);
      if (configured.length + newModels.length >= MAX_CONNECTION_MODELS) {
        omitted++;
        continue;
      }
      newModels.push(modelDraft({ ...model, id: crypto.randomUUID() }));
    }
    if (newModels.length) appendModel(newModels, { shouldFocus: false });
    return { newModels, omitted };
  }

  function updateModels(update: (model: ModelDraft) => ModelDraft) {
    form.getValues("models").forEach((model, index) => {
      const next = update(model);
      if (next !== model) {
        form.setValue(`models.${index}`, next, { shouldDirty: true });
      }
    });
  }

  function clearAdvertised() {
    if (
      form
        .getValues("models")
        .some(
          (model) =>
            model.advertisedReasoning &&
            model.reasoning !== "lowest" &&
            model.reasoning !== "provider_default",
        )
    )
      setReasoningChanged(true);
    updateModels((model) =>
      model.advertisedReasoning
        ? { ...model, advertisedReasoning: null, reasoning: "lowest" }
        : model,
    );
  }

  function discoverPresetModels(credential: string) {
    if (
      editing ||
      !samePresetEndpoint ||
      !credential.trim() ||
      listAttempted.current
    )
      return;
    void fetchRemoteModels({ source: "automatic", credential });
  }

  function openCatalog() {
    if (catalogButton.current?.getClientRects().length) setCatalogOpen(true);
  }

  /** 查询当前草稿；新连接第一次拿到真实列表时将模型加入草稿。 */
  async function fetchRemoteModels({
    source = "button",
    selectedPreset = preset,
    credential = key,
  }: {
    source?: ListSource;
    selectedPreset?: LlmProviderPreset | null;
    credential?: string;
  } = {}): Promise<"ready" | "empty" | "limited" | "discarded"> {
    if (mutating || pendingSave || listInFlight.current) return "empty";
    const { protocol, endpoint, removeKey } = form.getValues();
    if (!connectionSchema.shape.endpoint.safeParse(endpoint).success) {
      setAdvancedOpen(true);
      void form
        .trigger("endpoint")
        .then(() => requestAnimationFrame(() => form.setFocus("endpoint")));
      return "empty";
    }
    const matchingPreset = matchesPreset(selectedPreset, protocol, endpoint)
      ? selectedPreset
      : null;
    if (
      !hasRequiredKey(
        !!matchingPreset && matchingPreset.group !== "local",
        credential,
      )
    )
      return "empty";
    const candidateIds = matchingPreset?.candidateModelIds;
    const connectionId = editing?.id ?? null;
    const showPicker = source === "button";
    const request = Symbol();
    listInFlight.current = request;
    setError(null);
    setListError(null);
    setListSource(source);
    try {
      const listed = await commands.llmListRemoteModels(
        connectionId,
        protocol,
        endpoint,
        credential || (removeKey || !connectionId ? "" : null),
      );
      if (!mounted.current || listInFlight.current !== request)
        return "discarded";
      listAttempted.current = true;
      setRemote(listed);
      let resetReasoning = false;
      const advertisedByModel = new Map(
        listed.map(({ model }) => [model.modelId, model.advertisedReasoning]),
      );
      updateModels((model) => {
        const advertisedReasoning = advertisedByModel.get(model.modelId);
        if (!advertisedReasoning) {
          if (!model.advertisedReasoning) return model;
          resetReasoning ||=
            model.reasoning !== "lowest" &&
            model.reasoning !== "provider_default";
          return {
            ...model,
            advertisedReasoning: null,
            reasoning: "lowest" as const,
          };
        }
        const allowed =
          model.reasoning === "lowest" ||
          model.reasoning === "provider_default" ||
          advertisedReasoning.levels.includes(model.reasoning ?? "lowest");
        resetReasoning ||= !allowed;
        return {
          ...model,
          advertisedReasoning,
          reasoning: allowed ? model.reasoning : ("lowest" as const),
        };
      });
      setReasoningChanged((current) => current || resetReasoning);
      if (listed.length && !connectionId && automaticModels.current === null) {
        const { newModels, omitted } = addModels(
          listed.map(({ model }) => model),
        );
        automaticModels.current = new Map(
          newModels.map((model) => [model.id, model]),
        );
        setAutoAdded({ added: newModels.length, omitted });
        if (omitted) return "limited";
      } else if (showPicker && (listed.length || candidateIds?.length)) {
        openCatalog();
      }
      return listed.length ? "ready" : "empty";
    } catch (cause) {
      if (!mounted.current || listInFlight.current !== request)
        return "discarded";
      listAttempted.current = true;
      setListError(i18n._(llmErrors[llmErrorKey(cause)]));
      if (showPicker && candidateIds?.length) openCatalog();
      return "empty";
    } finally {
      if (listInFlight.current === request) {
        listInFlight.current = null;
        if (mounted.current) setListSource(null);
      }
    }
  }

  async function runTests(connection: LlmConnection, model: LlmModel) {
    if (busy || activeProbe.current) return;
    const operation = { id: crypto.randomUUID(), stopping: false };
    activeProbe.current = operation;
    const progress: ProbeRun = {
      connectionId: connection.id,
      modelId: model.id,
      revision: connection.revision,
      step: "connection",
      received: [],
      outcome: "running",
    };
    const updateProgress = (
      outcome: ProbeRun["outcome"],
      step: ProbeKind,
      received: readonly ProbeKind[],
    ) => {
      if (mounted.current)
        setProbeRun({ ...progress, outcome, step, received });
    };

    await run(async () => {
      let step: ProbeKind = "connection";
      const received: ProbeKind[] = [];
      try {
        for (const kind of probeKinds) {
          if (!mounted.current) return;
          if (operation.stopping) break;
          step = kind;
          updateProgress("running", step, [...received]);
          const next = await commands.llmProbe(
            { connectionId: connection.id, modelId: model.id },
            kind,
            operation.id,
          );
          if (!mounted.current) return;
          setSnapshot(next);
          const updated = next.connections.find(
            (entry) => entry.id === connection.id,
          );
          const result = updated?.probes.find(
            (probe) =>
              probe.modelId === model.id &&
              probe.kind === kind &&
              probe.revision === connection.revision,
          );
          if (!result || updated?.revision !== connection.revision) {
            if (operation.stopping) break;
            throw "conflict";
          }
          received.push(kind);
          if (operation.stopping || result.failure === "cancelled") {
            updateProgress("stopped", step, received);
            return;
          }
          if (result.failure) {
            updateProgress("failed", step, received);
            return;
          }
        }
        updateProgress(
          operation.stopping ? "stopped" : "passed",
          step,
          received,
        );
      } catch (cause) {
        updateProgress(
          operation.stopping ? "stopped" : "failed",
          step,
          received,
        );
        if (!operation.stopping) throw cause;
      }
    });
    activeProbe.current = null;
  }

  function stopTests() {
    const operation = activeProbe.current;
    if (!operation || operation.stopping) return;
    operation.stopping = true;
    setProbeRun((current) => current && { ...current, outcome: "stopping" });
    void commands.llmCancelProbe(operation.id).catch((cause) => {
      if (mounted.current && activeProbe.current === operation) {
        setError(i18n._(llmErrors[llmErrorKey(cause)]));
      }
    });
  }

  const protocolHints: Record<LlmProtocol, string> = {
    openai: t({
      comment: "OpenAI 兼容协议说明",
      message: "任何兼容 OpenAI Chat Completions 的服务，填入 base URL。",
    }),
    anthropic: t({
      comment: "Anthropic 协议说明",
      message: "Anthropic Messages API 官方端点或兼容代理。",
    }),
    gemini: t({
      comment: "Gemini 协议说明",
      message: "Google Gemini API 官方端点或兼容代理。",
    }),
  };

  if (!isTauri())
    return (
      <>
        <SettingsPageHeader title={sectionTitle} />
        <Alert className="mt-4">
          <AlertDescription>
            <Trans>浏览器预览：请在桌面应用中配置和测试 LLM 连接。</Trans>
          </AlertDescription>
        </Alert>
      </>
    );

  const returnToList = t({
    comment: "从添加连接返回已保存的连接列表",
    message: "返回连接列表",
  });
  let title = sectionTitle;
  let back: ComponentProps<typeof SettingsPageHeader>["back"];
  switch (view.kind) {
    case "add":
      title = t({ comment: "新增文本模型服务连接", message: "添加连接" });
      back = {
        label: returnToList,
        disabled: mutating || !!pendingSave,
        onClick: cancelEdit,
      };
      break;
    case "detail":
      title = detail?.name ?? sectionTitle;
      back = {
        label: returnToList,
        disabled: busy,
        onClick: () => showList(detail?.id),
      };
      break;
    case "edit":
      title = t({
        comment: "编辑现有文本模型服务连接的表单标题",
        message: "编辑连接",
      });
      back = {
        label: t({
          comment: "取消编辑并返回服务连接详情",
          message: "返回连接详情",
        }),
        disabled: busy || !!pendingSave,
        onClick: cancelEdit,
      };
      break;
  }

  return (
    <section
      ref={connectionSection}
      className="flex min-w-0 flex-1 flex-col gap-4"
      aria-label={t({
        comment: "LLM 连接设置分区名称",
        message: "文本模型连接",
      })}
    >
      <SettingsPageHeader
        title={title}
        titleId={view.kind === "detail" ? `${formId}-detail` : undefined}
        back={back}
        action={
          view.kind === "list" && isTauri() ? (
            <div className="flex items-center gap-2">
              {readingConnections && snapshot && (
                <ListRefreshing label={connectionLoadingLabel} />
              )}
              <Button
                id={`${formId}-add`}
                disabled={busy || !snapshot}
                onClick={() => show({ kind: "add" }, "provider-search")}
              >
                <PlusIcon data-icon="inline-start" aria-hidden />
                <Trans comment="添加 LLM 服务配置">添加连接</Trans>
              </Button>
            </div>
          ) : null
        }
      />
      <LlmProbeAnnouncement
        progress={
          detail?.id === probeRun?.connectionId &&
          detail?.revision === probeRun?.revision
            ? probeRun
            : null
        }
      />
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {pendingSave && !busy && (
        <Alert>
          <AlertDescription>
            <div className="space-y-2">
              <p>
                <Trans>
                  保存结果尚未确认。重试会使用原请求；停止核对不会撤销可能已经完成的保存。
                </Trans>
              </p>
              {recoveryRead && (
                <div>
                  <p>
                    <Trans>
                      已重新读取连接。列表不能确认密钥内容或证明本次保存是否完成。
                    </Trans>
                  </p>
                  {snapshot?.connections.length ? (
                    <ul>
                      {snapshot.connections.map((connection) => (
                        <li key={connection.id}>
                          {connection.name} · {connection.endpoint} ·{" "}
                          {connection.revision}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p>
                      <Trans>当前没有连接。</Trans>
                    </p>
                  )}
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void executeSave(pendingSave)}
                >
                  <Trans>重试原保存</Trans>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    void run(async () => {
                      const next = await commands.llmSnapshot();
                      if (mounted.current) {
                        setSnapshot(next);
                        setRecoveryRead(true);
                      }
                    })
                  }
                >
                  <Trans>重新读取连接</Trans>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={!recoveryRead}
                  onClick={() => {
                    setPendingSave(null);
                    setRecoveryRead(false);
                    setError(null);
                  }}
                >
                  <Trans>停止核对并继续编辑</Trans>
                </Button>
              </div>
            </div>
          </AlertDescription>
        </Alert>
      )}
      {reasoningChanged ? (
        <Alert>
          <AlertDescription>
            <Trans>
              模型的可用档位已变化，部分模型已恢复自动档，请检查后保存。
            </Trans>
          </AlertDescription>
        </Alert>
      ) : null}
      {snapshot?.cleanupRequired ? (
        <div className="space-y-2 text-sm">
          <p>
            <Trans>部分旧密钥尚未清理，请解锁系统凭据库后重试。</Trans>
          </p>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const next = await commands.llmCleanupCredentials();
                setSnapshot(next);
                // 清理完成后这段提醒随之消失，结果由顶部短暂提示回执。
                if (!next.cleanupRequired)
                  toast.add({ type: "success", title: t`已清理旧密钥` });
              })
            }
          >
            <Trans comment="重试删除不再使用的系统密钥">清理旧密钥</Trans>
          </Button>
        </div>
      ) : null}
      {view.kind === "list" ? (
        <>
          {readError && snapshot && (
            <ListRefreshError message={readError} action={retryConnections} />
          )}
          <ListResults
            scroll={false}
            loadingLabel={initialRead ? connectionLoadingLabel : undefined}
          >
            {!isTauri() ? (
              <AppState
                kind="unavailable"
                title={<Trans>文本模型连接需要桌面应用</Trans>}
              />
            ) : initialRead ? (
              <LlmConnectionSkeletons />
            ) : snapshot ? (
              <LlmConnectionList
                idPrefix={formId}
                snapshot={snapshot}
                onDetail={showDetail}
              />
            ) : (
              <AppState
                kind="error"
                title={readError}
                actions={retryConnections}
              />
            )}
          </ListResults>
        </>
      ) : null}
      {adding ? (
        <LlmProviderPicker
          searchId={`${formId}-provider-search`}
          value={selectedProviderId}
          disabled={mutating || !!pendingSave}
          onSelect={selectPreset}
        />
      ) : null}
      {view.kind === "detail" ? (
        <LlmConnectionDetail
          key={view.id}
          idPrefix={formId}
          initialModelId={view.modelId}
          detail={detail}
          defaultModel={snapshot?.defaultModel}
          probeRun={probeRun}
          busy={busy}
          onEdit={edit}
          onEditModel={(connection, model) => edit(connection, model.id)}
          onDelete={(connection) =>
            run(async () => {
              setSnapshot(
                await commands.llmDeleteConnection(
                  connection.id,
                  connection.revision,
                ),
              );
              // 详情随返回列表卸载，删除结果由顶部短暂提示回执。
              toast.add({
                type: "success",
                title: t`已删除连接「${connection.name}」`,
              });
              if (mounted.current) showList();
            })
          }
          onDefault={(selected) =>
            void run(async () => {
              setSnapshot(await commands.llmSetDefault(selected));
            })
          }
          onCancel={stopTests}
          onTest={(connection, model) => void runTests(connection, model)}
        />
      ) : null}
      {formOpen ? (
        <>
          <form
            key={selectedProviderId || editing?.id}
            className={adding ? "space-y-4 pt-2" : "space-y-4"}
            noValidate
            onPointerDownCapture={(event) => {
              if (
                event.target instanceof Element &&
                event.target.closest(skipKeyDiscoverySelector)
              ) {
                // WebKit may leave relatedTarget empty when a button is clicked.
                skipBlurDiscovery.current = true;
                requestAnimationFrame(() => {
                  skipBlurDiscovery.current = false;
                });
              }
            }}
            onSubmit={form.handleSubmit(
              (values) => void save(values),
              (errors) => {
                const connectionField = errors.name
                  ? "name"
                  : errors.endpoint
                    ? "endpoint"
                    : null;
                if (connectionField) {
                  setAdvancedOpen(true);
                  requestAnimationFrame(() => form.setFocus(connectionField));
                  return;
                }
                const index = Array.isArray(errors.models)
                  ? errors.models.findIndex(
                      (error) => error?.contextWindow || error?.maxOutputTokens,
                    )
                  : -1;
                if (index < 0) return;
                const field = errors.models?.[index]?.contextWindow
                  ? "contextWindow"
                  : "maxOutputTokens";
                setModelOptions(models[index].id);
                setModelQuery("");
                requestAnimationFrame(() =>
                  form.setFocus(`models.${index}.${field}`),
                );
              },
            )}
          >
            {preset?.group === "local" ? (
              <p className="text-sm text-muted-foreground">
                <Trans>
                  启动本机 Magpie 后获取模型。默认端口为
                  3425，可在高级设置中修改。
                </Trans>
              </p>
            ) : preset?.group === "coding" ? (
              <p className="text-sm text-muted-foreground">
                <Trans>
                  请使用此套餐专属的密钥，并确认套餐允许在 CastGlean 中使用。
                </Trans>
              </p>
            ) : null}
            <FieldSet disabled={editorLocked} className="block space-y-4">
              <Field data-invalid={keyError} className="max-w-md">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <FieldLabel htmlFor={`${formId}-key`}>
                    <Trans>API 密钥</Trans>
                  </FieldLabel>
                  {preset?.keyUrl && samePresetEndpoint ? (
                    <a
                      href={preset.keyUrl}
                      className="inline-flex items-center gap-1 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                      onClick={(event) => {
                        event.preventDefault();
                        if (busy || pendingSave || !preset.keyUrl) return;
                        setCredentialLinkFailed(false);
                        void openUrl(preset.keyUrl).catch(() =>
                          setCredentialLinkFailed(true),
                        );
                      }}
                    >
                      <Trans comment="打开当前服务商或套餐的密钥获取页面">
                        获取密钥
                      </Trans>
                      <ExternalLinkIcon className="size-3" aria-hidden />
                    </a>
                  ) : null}
                </div>
                <Input
                  id={`${formId}-key`}
                  type="password"
                  autoComplete="off"
                  required={keyRequired}
                  aria-invalid={keyError || undefined}
                  aria-describedby={`${formId}-key-description${keyError ? ` ${formId}-key-error` : ""}`}
                  value={key}
                  onPaste={(event) => {
                    const input = event.currentTarget;
                    requestAnimationFrame(() => {
                      if (input.isConnected) discoverPresetModels(input.value);
                    });
                  }}
                  onBlur={(event) => {
                    if (
                      !skipBlurDiscovery.current &&
                      !event.relatedTarget?.closest(skipKeyDiscoverySelector)
                    ) {
                      discoverPresetModels(event.currentTarget.value);
                    }
                  }}
                  onChange={(e) => {
                    setKey(e.target.value);
                    setKeyError(false);
                    form.setValue("removeKey", false, { shouldDirty: true });
                    invalidateDiscovery();
                    clearAdvertised();
                  }}
                />
                <FieldDescription id={`${formId}-key-description`}>
                  {editing?.hasKey ? (
                    <Trans>已保存密钥。留空保持原值，输入新值替换。</Trans>
                  ) : keyRequired ? (
                    <Trans>
                      输入密钥后会自动获取并加入模型。密钥保存在系统凭据库。
                    </Trans>
                  ) : (
                    <Trans>密钥保存在系统凭据库。本地服务可留空。</Trans>
                  )}
                </FieldDescription>
                {keyError ? (
                  <FieldError id={`${formId}-key-error`}>
                    <Trans>请输入此服务的 API 密钥。</Trans>
                  </FieldError>
                ) : null}
                {credentialLinkFailed && preset?.keyUrl ? (
                  <FieldDescription role="status">
                    <Trans>无法打开系统浏览器，可复制此地址。</Trans>{" "}
                    <span className="wrap-anywhere select-all">
                      {preset.keyUrl}
                    </span>
                  </FieldDescription>
                ) : null}
              </Field>
              {editing?.hasKey ? (
                <Controller
                  control={form.control}
                  name="removeKey"
                  render={({ field }) => (
                    <Field orientation="horizontal">
                      <Checkbox
                        id={`${formId}-remove-key`}
                        ref={field.ref}
                        checked={field.value}
                        disabled={busy || !!pendingSave}
                        onBlur={field.onBlur}
                        onCheckedChange={(checked) => {
                          field.onChange(checked);
                          setKey("");
                          invalidateDiscovery();
                          clearAdvertised();
                        }}
                      />
                      <FieldLabel htmlFor={`${formId}-remove-key`}>
                        <Trans>移除密钥，改用无密钥连接</Trans>
                      </FieldLabel>
                    </Field>
                  )}
                />
              ) : null}
              <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
                <CollapsibleTrigger
                  render={<Button type="button" variant="ghost" size="sm" />}
                  className="group/advanced -ml-2"
                >
                  <ChevronDownIcon
                    data-icon="inline-start"
                    className="group-data-[panel-open]/advanced:rotate-180"
                    aria-hidden
                  />
                  <Trans comment="展开名称、协议、服务地址等文本模型连接设置">
                    高级设置
                  </Trans>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <div className="space-y-4 pt-2">
                    <Field data-invalid={!!form.formState.errors.name}>
                      <FieldLabel htmlFor={`${formId}-name`}>
                        <Trans comment="LLM 连接显示名称">连接名称</Trans>
                      </FieldLabel>
                      <Input
                        {...form.register("name")}
                        id={`${formId}-name`}
                        className="max-w-md"
                        required
                        maxLength={120}
                        aria-invalid={!!form.formState.errors.name}
                        aria-describedby={
                          form.formState.errors.name
                            ? `${formId}-name-error`
                            : undefined
                        }
                      />
                      {form.formState.errors.name && (
                        <FieldError id={`${formId}-name-error`}>
                          <Trans>请输入有效的连接名称。</Trans>
                        </FieldError>
                      )}
                    </Field>
                    <Field>
                      <FieldLabel>
                        <Trans comment="LLM API 协议">协议</Trans>
                      </FieldLabel>
                      <Tabs
                        value={protocol}
                        onValueChange={(next) => {
                          if (next === protocol) return;
                          const target = next as LlmProtocol;
                          form.setValue("protocol", target, {
                            shouldDirty: true,
                          });
                          invalidateDiscovery();
                          setKeyError(false);
                          updateModels((model) => ({
                            ...model,
                            reasoning: "lowest",
                            advertisedReasoning: null,
                          }));
                          if (endpoint === protocolEndpoints[protocol])
                            form.setValue(
                              "endpoint",
                              protocolEndpoints[target],
                              {
                                shouldDirty: true,
                                shouldValidate: true,
                              },
                            );
                        }}
                      >
                        <TabsList>
                          <TabsTrigger value="openai">
                            OpenAI Compatible
                          </TabsTrigger>
                          <TabsTrigger value="anthropic">Anthropic</TabsTrigger>
                          <TabsTrigger value="gemini">Gemini</TabsTrigger>
                        </TabsList>
                      </Tabs>
                      <FieldDescription>
                        {protocolHints[protocol]}
                      </FieldDescription>
                    </Field>
                    <Field data-invalid={!!form.formState.errors.endpoint}>
                      <FieldLabel htmlFor={`${formId}-endpoint`}>
                        <Trans>服务地址</Trans>
                      </FieldLabel>
                      <Input
                        {...form.register("endpoint")}
                        id={`${formId}-endpoint`}
                        className="max-w-md"
                        type="url"
                        required
                        aria-invalid={!!form.formState.errors.endpoint}
                        aria-describedby={
                          form.formState.errors.endpoint
                            ? `${formId}-endpoint-error`
                            : undefined
                        }
                        onChange={(e) => {
                          void form.register("endpoint").onChange(e);
                          invalidateDiscovery();
                          setKeyError(false);
                          clearAdvertised();
                        }}
                      />
                      {form.formState.errors.endpoint && (
                        <FieldError id={`${formId}-endpoint-error`}>
                          <Trans>
                            请输入不含凭据、查询或片段的 HTTP 或 HTTPS 地址。
                          </Trans>
                        </FieldError>
                      )}
                    </Field>
                  </div>
                </CollapsibleContent>
              </Collapsible>
              <section
                aria-labelledby={`${formId}-models-heading`}
                className="space-y-2 pt-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3
                    id={`${formId}-models-heading`}
                    className="text-sm font-medium"
                  >
                    <Trans context="LLM service model list">模型</Trans>
                  </h3>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      ref={catalogButton}
                      type="button"
                      variant="outline"
                      size="sm"
                      id={`${formId}-fetch-models`}
                      data-skip-key-discovery
                      disabled={busy}
                      onClick={() =>
                        catalogEntries.length
                          ? openCatalog()
                          : void fetchRemoteModels()
                      }
                    >
                      {fetchingRemote ? (
                        <LoaderCircleIcon
                          data-icon="inline-start"
                          className="motion-safe:animate-spin"
                          aria-hidden
                        />
                      ) : (
                        <DownloadIcon data-icon="inline-start" aria-hidden />
                      )}
                      {catalogEntries.length ? (
                        <Trans
                          context="LLM service model selection"
                          comment="打开已经获取的模型列表再次选择"
                        >
                          选择模型
                        </Trans>
                      ) : (
                        <Trans comment="使用当前连接表单的地址和凭据获取模型列表">
                          获取模型列表
                        </Trans>
                      )}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={
                        editorLocked || models.length >= MAX_CONNECTION_MODELS
                      }
                      onClick={() => setManualOpen(true)}
                    >
                      <PlusIcon data-icon="inline-start" aria-hidden />
                      <Trans comment="打开手动添加模型弹窗">添加模型</Trans>
                    </Button>
                  </div>
                </div>
                {fetchingRemote && !catalogOpen ? (
                  <p role="status" className="text-sm text-muted-foreground">
                    <Trans>正在获取模型列表…</Trans>
                  </p>
                ) : autoAdded?.added ? (
                  <p role="status" className="text-sm text-muted-foreground">
                    <Plural
                      value={autoAdded.added}
                      one="已自动加入 # 个模型"
                      other="已自动加入 # 个模型"
                    />
                  </p>
                ) : null}
                {!!autoAdded?.omitted && (
                  <p className="text-sm text-muted-foreground">
                    <Plural
                      value={autoAdded.omitted}
                      one="首次加入时已达容量上限，另有 # 个模型可在选择器中查看。"
                      other="首次加入时已达容量上限，另有 # 个模型可在选择器中查看。"
                    />
                  </p>
                )}
                {listError && !catalogOpen ? (
                  <Alert variant="destructive">
                    <AlertDescription>{listError}</AlertDescription>
                  </Alert>
                ) : null}
                {remote?.length === 0 && !catalogEntries.length ? (
                  <p className="text-sm text-muted-foreground">
                    <Trans>服务未返回模型，可手动添加。</Trans>
                  </p>
                ) : null}
                {modelRows.length > 1 || modelQuery ? (
                  <SearchInput
                    ref={modelSearch}
                    value={modelQuery}
                    className="max-w-sm"
                    aria-label={t({
                      message: "搜索模型",
                      comment: "按显示名称或模型 ID 筛选文本模型",
                    })}
                    placeholder={t({
                      message: "搜索模型名称或 ID…",
                      comment: "模型列表搜索框提示",
                    })}
                    onValueChange={setModelQuery}
                  />
                ) : null}
                {visibleModelRows.length ? (
                  <ul className="max-h-72 list-disc divide-y divide-border overflow-y-auto overscroll-contain border-y marker:text-transparent">
                    {visibleModelRows.map(
                      ({ row, model, index }, visibleIndex) => {
                        const errors = form.formState.errors.models?.[index];
                        const contextWindow = Number(model.contextWindow);
                        return (
                          <li key={row.rowKey}>
                            <Collapsible
                              open={modelOptions === model.id}
                              onOpenChange={(open) =>
                                setModelOptions(open ? model.id : null)
                              }
                            >
                              <CollapsibleTrigger
                                render={
                                  <Button type="button" variant="ghost" />
                                }
                                id={`${formId}-parameters-${model.id}`}
                                className="group/model-options h-auto min-h-12 w-full justify-start gap-3 rounded-none px-2.5 py-2 text-left whitespace-normal"
                                aria-label={t({
                                  message: `模型参数 ${model.name}`,
                                  comment:
                                    "展开该模型的思考强度和容量参数，变量为模型显示名",
                                })}
                              >
                                <LlmModelLabel
                                  model={model}
                                  className="flex-1"
                                />
                                {contextWindow > 0 ? (
                                  <span className="text-xs font-normal text-muted-foreground tabular-nums">
                                    <Trans comment="模型简表中显示已配置上下文容量">
                                      上下文 {compactTokens(contextWindow)}
                                    </Trans>
                                  </span>
                                ) : null}
                                <ChevronDownIcon
                                  className="text-muted-foreground group-data-[panel-open]/model-options:rotate-180"
                                  aria-hidden
                                />
                              </CollapsibleTrigger>
                              <CollapsibleContent className="bg-muted/35 px-2.5 pt-3 pb-2">
                                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                                  <Controller
                                    control={form.control}
                                    name={`models.${index}.reasoning`}
                                    render={({ field }) => (
                                      <ReasoningSelect
                                        id={`${formId}-${model.id}-reasoning`}
                                        model={{
                                          ...model,
                                          reasoning: field.value,
                                        }}
                                        protocol={protocol}
                                        catalog={
                                          snapshot?.reasoningCatalog ?? []
                                        }
                                        disabled={busy || !!pendingSave}
                                        onChange={field.onChange}
                                        onBlur={field.onBlur}
                                        inputRef={field.ref}
                                      />
                                    )}
                                  />
                                  <Field data-invalid={!!errors?.contextWindow}>
                                    <FieldLabel
                                      htmlFor={`${formId}-${model.id}-context`}
                                    >
                                      <Trans>上下文窗口（tokens，可选）</Trans>
                                    </FieldLabel>
                                    <Input
                                      type="text"
                                      inputMode="numeric"
                                      id={`${formId}-${model.id}-context`}
                                      disabled={busy}
                                      placeholder={t`未知`}
                                      {...form.register(
                                        `models.${index}.contextWindow`,
                                      )}
                                      aria-invalid={!!errors?.contextWindow}
                                      aria-describedby={
                                        errors?.contextWindow
                                          ? `${formId}-${model.id}-context-error`
                                          : undefined
                                      }
                                    />
                                    {errors?.contextWindow && (
                                      <FieldError
                                        id={`${formId}-${model.id}-context-error`}
                                      >
                                        <Trans>
                                          请输入 1 至 4294967295
                                          的整数，或留空。
                                        </Trans>
                                      </FieldError>
                                    )}
                                  </Field>
                                  <Field
                                    data-invalid={!!errors?.maxOutputTokens}
                                  >
                                    <FieldLabel
                                      htmlFor={`${formId}-${model.id}-output`}
                                    >
                                      <Trans>输出上限（tokens，可选）</Trans>
                                    </FieldLabel>
                                    <Input
                                      type="text"
                                      inputMode="numeric"
                                      id={`${formId}-${model.id}-output`}
                                      disabled={busy}
                                      placeholder={t`服务商默认`}
                                      {...form.register(
                                        `models.${index}.maxOutputTokens`,
                                      )}
                                      aria-invalid={!!errors?.maxOutputTokens}
                                      aria-describedby={
                                        errors?.maxOutputTokens
                                          ? `${formId}-${model.id}-output-error`
                                          : undefined
                                      }
                                    />
                                    {errors?.maxOutputTokens && (
                                      <FieldError
                                        id={`${formId}-${model.id}-output-error`}
                                      >
                                        <Trans>
                                          请输入 1 至 4294967295
                                          的整数，或留空。
                                        </Trans>
                                      </FieldError>
                                    )}
                                  </Field>
                                </div>
                                <div className="flex justify-end pt-2">
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    disabled={busy}
                                    onClick={() => {
                                      const neighbor =
                                        visibleModelRows[visibleIndex + 1]
                                          ?.model ??
                                        visibleModelRows[visibleIndex - 1]
                                          ?.model;
                                      const focus = neighbor
                                        ? document.getElementById(
                                            `${formId}-parameters-${neighbor.id}`,
                                          )
                                        : (modelSearch.current ??
                                          catalogButton.current);
                                      setModelOptions(null);
                                      removeModel(index);
                                      focus?.focus();
                                    }}
                                    aria-label={t`移除模型 ${model.name}`}
                                  >
                                    <Trans comment="从连接配置移除模型">
                                      移除
                                    </Trans>
                                  </Button>
                                </div>
                              </CollapsibleContent>
                            </Collapsible>
                          </li>
                        );
                      },
                    )}
                  </ul>
                ) : (
                  <AppState
                    kind={modelRows.length ? "search" : "empty"}
                    compact
                    className="min-h-32"
                    title={
                      modelRows.length ? (
                        <Trans>当前筛选下没有匹配的模型。</Trans>
                      ) : (
                        <Trans>获取此连接的模型或手动添加模型 ID。</Trans>
                      )
                    }
                    actions={
                      modelRows.length ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setModelQuery("")}
                        >
                          <Trans>清除搜索</Trans>
                        </Button>
                      ) : undefined
                    }
                  />
                )}
                {models.length >= MAX_CONNECTION_MODELS ? (
                  <FieldDescription>
                    <Trans>每个连接最多添加 256 个模型。</Trans>
                  </FieldDescription>
                ) : null}
              </section>

              <div className="flex gap-2">
                <Button type="submit" disabled={busy}>
                  <Trans comment="保存 LLM 连接">保存连接</Trans>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  data-skip-key-discovery
                  disabled={editorLocked}
                  onClick={cancelEdit}
                >
                  <Trans comment="取消编辑 LLM 连接">取消</Trans>
                </Button>
              </div>
            </FieldSet>
          </form>
          {active && (
            <LlmModelCatalog
              open={catalogOpen}
              onOpenChange={setCatalogOpen}
              entries={catalogEntries}
              alreadyAdded={new Set(models.map((model) => model.modelId))}
              availableSlots={MAX_CONNECTION_MODELS - models.length}
              fromPreset={fromPreset}
              refreshing={fetchingRemote}
              error={listError}
              returnFocus={catalogButton}
              onRefresh={() => void fetchRemoteModels({ source: "refresh" })}
              onApply={addModels}
            />
          )}
          {active && (
            <Dialog open={manualOpen} onOpenChange={setManualOpen}>
              <DialogContent padding="none" className="sm:max-w-md">
                <DialogHeader>
                  <DialogTitle>
                    <Trans comment="手动添加模型弹窗标题">添加模型</Trans>
                  </DialogTitle>
                  <DialogDescription>
                    <Trans>
                      填入服务商提供的模型 ID；显示名称可留空，留空时以 ID
                      显示。
                    </Trans>
                  </DialogDescription>
                </DialogHeader>
                <form
                  className="flex min-h-0 flex-1 flex-col"
                  noValidate
                  onSubmit={manualModel.handleSubmit(
                    ({ modelId, modelName }) => {
                      if (
                        models.some((model) => model.modelId === modelId.trim())
                      ) {
                        manualModel.setError(
                          "modelId",
                          { type: "duplicate" },
                          { shouldFocus: true },
                        );
                        return;
                      }
                      addModels([
                        {
                          id: modelId.trim(),
                          reasoning: "lowest",
                          modelId: modelId.trim(),
                          name: modelName.trim() || modelId.trim(),
                        },
                      ]);
                      manualModel.reset();
                      setManualOpen(false);
                    },
                  )}
                >
                  <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-5 py-4">
                    <Field
                      data-invalid={!!manualModel.formState.errors.modelId}
                    >
                      <FieldLabel htmlFor={`${formId}-new-model-id`}>
                        <Trans>模型 ID</Trans>
                      </FieldLabel>
                      <Input
                        id={`${formId}-new-model-id`}
                        {...manualModel.register("modelId")}
                        aria-invalid={!!manualModel.formState.errors.modelId}
                        aria-describedby={
                          manualModel.formState.errors.modelId
                            ? `${formId}-new-model-id-error`
                            : undefined
                        }
                      />
                      {manualModel.formState.errors.modelId && (
                        <FieldError id={`${formId}-new-model-id-error`}>
                          {manualModel.formState.errors.modelId.type ===
                          "duplicate" ? (
                            <Trans>此模型 ID 已在连接中。</Trans>
                          ) : (
                            <Trans>
                              请输入有效的模型 ID，最多 256 个字符。
                            </Trans>
                          )}
                        </FieldError>
                      )}
                    </Field>
                    <Field
                      data-invalid={!!manualModel.formState.errors.modelName}
                    >
                      <FieldLabel htmlFor={`${formId}-new-model-name`}>
                        <Trans>模型显示名称</Trans>
                      </FieldLabel>
                      <Input
                        id={`${formId}-new-model-name`}
                        {...manualModel.register("modelName")}
                        aria-invalid={!!manualModel.formState.errors.modelName}
                        aria-describedby={
                          manualModel.formState.errors.modelName
                            ? `${formId}-new-model-name-error`
                            : undefined
                        }
                      />
                      {manualModel.formState.errors.modelName && (
                        <FieldError id={`${formId}-new-model-name-error`}>
                          <Trans>请输入有效的显示名称，最多 120 个字符。</Trans>
                        </FieldError>
                      )}
                    </Field>
                  </div>
                  <DialogFooter>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={busy || !!pendingSave}
                      onClick={() => setManualOpen(false)}
                    >
                      <Trans comment="取消手动添加模型">取消</Trans>
                    </Button>
                    <Button
                      type="submit"
                      disabled={
                        busy ||
                        !!pendingSave ||
                        models.length >= MAX_CONNECTION_MODELS
                      }
                    >
                      <Trans comment="确认添加手动填写的模型">添加</Trans>
                    </Button>
                  </DialogFooter>
                </form>
              </DialogContent>
            </Dialog>
          )}
        </>
      ) : null}
    </section>
  );
}

/** The host supplies the allowlist; the browser does not infer capabilities from model names. */
export function ReasoningSelect({
  id,
  model,
  protocol,
  catalog,
  disabled,
  onChange,
  onBlur,
  inputRef,
}: {
  id: string;
  model: Pick<LlmModel, "modelId" | "advertisedReasoning" | "reasoning">;
  protocol: LlmProtocol;
  catalog: ModelReasoning[];
  disabled: boolean;
  onChange: (setting: ReasoningSetting) => void;
  onBlur?: () => void;
  inputRef?: React.Ref<HTMLSelectElement>;
}) {
  const { t } = useLingui();
  const labels = useReasoningLabels();
  const choices = reasoningChoices(
    catalog,
    protocol,
    model.modelId,
    model.advertisedReasoning,
  );
  const minimumLabel = choices.length ? labels[choices[0]] : "";
  return (
    <Field>
      <FieldLabel htmlFor={id}>
        <Trans comment="模型生成回答时的推理强度设置">思考强度</Trans>
      </FieldLabel>
      <NativeSelect
        id={id}
        ref={inputRef}
        onBlur={onBlur}
        value={model.reasoning ?? "lowest"}
        disabled={disabled || choices.length === 0}
        onChange={(event) => {
          const value = event.target.value as ReasoningSetting;
          if (
            value === "lowest" ||
            value === "provider_default" ||
            choices.includes(value)
          )
            onChange(value);
        }}
      >
        <option value="lowest">
          {choices.length
            ? t({
                comment:
                  "自动选用当前模型最低支持的思考档位；minimumLabel 是本地化档位名称",
                message: `自动（最低：${minimumLabel}）`,
              })
            : t`服务商默认（无已知可调档位）`}
        </option>
        {choices.map((choice) => (
          <option key={choice} value={choice}>
            {labels[choice]}
          </option>
        ))}
        {choices.length ? (
          <option value="provider_default">{t`服务商默认`}</option>
        ) : null}
      </NativeSelect>
      <FieldDescription>
        {choices.length ? (
          <Trans>保存后用于新任务。可选档位来自模型能力信息。</Trans>
        ) : (
          <Trans>未确认可调思考能力，不发送思考参数。</Trans>
        )}
      </FieldDescription>
    </Field>
  );
}
