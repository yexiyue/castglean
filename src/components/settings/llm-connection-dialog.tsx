import { zodResolver } from "@hookform/resolvers/zod";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Controller, useFieldArray, useForm } from "react-hook-form";
import { AppState } from "@/components/app-state";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  DownloadIcon,
  ExternalLinkIcon,
  IntegrationPlugIcon,
  LoaderCircleIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  TrashIcon,
} from "@/components/icons";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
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
import { SearchInput } from "@/components/ui/search-input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type {
  ConnectionChange_Deserialize,
  ListedModel,
  LlmConnection,
  LlmModel,
  LlmProtocol,
  LlmSnapshot,
  ModelSelection,
  ModelReasoning,
} from "@/lib/bindings";
import { commands } from "@/lib/bindings";
import { useDesktopSession } from "@/lib/desktop-session";
import { llmErrorKey, llmErrors } from "@/lib/llm";
import type { ProbeRun } from "./llm-connection-browser";
import { LlmModelCatalog } from "./llm-model-catalog";
import {
  compactTokens,
  LlmModelLabel,
  matchesLlmModel,
} from "./llm-model-label";
import { LlmModelProbeRow, LlmProbeAnnouncement } from "./llm-model-probe-row";
import { customProviderId, LlmProviderPicker } from "./llm-provider-picker";
import {
  type LlmProviderPreset,
  llmProviderPresets,
  matchesPreset,
  protocolEndpoints,
} from "./llm-provider-presets";
import {
  type AutoAddedModels,
  type AutomaticModels,
  type ConnectionDraft,
  connectionDefaults,
  connectionSchema,
  type ListSource,
  MAX_CONNECTION_MODELS,
  type ModelDraft,
  manualModelSchema,
  modelDraft,
  modelValue,
  protocolLabels,
  type PresetDraft,
  ReasoningSelect,
} from "./llm-schema";

export type ConnectionDialogMode =
  | { kind: "add" }
  | {
      kind: "edit";
      connectionId: string;
      modelId?: string;
      expandAdvanced?: boolean;
    };

const skipKeyDiscoverySelector =
  '[data-skip-key-discovery], [data-slot="provider-tag"], button[type="submit"]';

export function LlmConnectionDialog({
  mode,
  active,
  snapshot,
  reasoningCatalog,
  defaultModel,
  probeRun,
  externalBusy = false,
  onClose,
  onSnapshot,
  onSaved,
  onDefault,
  onTest,
  onCancelTest,
  onDelete,
}: {
  mode: ConnectionDialogMode | null;
  active: boolean;
  snapshot: LlmSnapshot | null;
  reasoningCatalog: ModelReasoning[];
  defaultModel?: ModelSelection | null;
  probeRun?: ProbeRun | null;
  externalBusy?: boolean;
  onClose: () => void;
  onSnapshot: (next: LlmSnapshot) => void;
  onSaved: (saved: LlmConnection | null) => void;
  onDefault?: (selected: ModelSelection) => void;
  onTest?: (connection: LlmConnection, model: LlmModel) => void;
  onCancelTest?: () => void;
  onDelete?: (connection: LlmConnection) => Promise<string | null>;
}) {
  const { t, i18n } = useLingui();
  const formId = useId();
  const { workspace } = useDesktopSession();
  const adding = mode?.kind === "add";
  const editingId = mode?.kind === "edit" ? mode.connectionId : null;
  const editing = editingId
    ? (snapshot?.connections.find(
        (connection) => connection.id === editingId,
      ) ?? null)
    : null;
  const editingRef = useRef(editing);
  editingRef.current = editing;

  const [preset, setPreset] = useState<LlmProviderPreset | null | undefined>(
    undefined,
  );
  const selectedProviderId =
    preset?.id ?? (preset === null ? customProviderId : "");
  const step = adding && !selectedProviderId ? "provider" : "form";
  const formOpen = !!mode && step === "form";

  const presetDrafts = useRef(new Map<string, PresetDraft>());
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [modelOptions, setModelOptions] = useState<string | null>(null);
  const [openProbeModel, setOpenProbeModel] = useState<string | null>(null);
  const [modelQuery, setModelQuery] = useState("");
  const modelSearch = useRef<HTMLInputElement>(null);
  const [pendingFocus, requestFocus] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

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
  const probing =
    !!editing &&
    probeRun?.connectionId === editing.id &&
    (probeRun.outcome === "running" || probeRun.outcome === "stopping");
  const busy = mutating || fetchingRemote || externalBusy || probing;
  const [pendingSave, setPendingSave] = useState<{
    operationId: string;
    change: ConnectionChange_Deserialize;
  } | null>(null);
  const editorLocked =
    mutating ||
    externalBusy ||
    probing ||
    !!pendingSave ||
    (fetchingRemote && listSource !== "automatic");
  const [recoveryRead, setRecoveryRead] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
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
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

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

  useLayoutEffect(() => {
    if (busy || !pendingFocus) return;
    document.getElementById(`${formId}-${pendingFocus}`)?.focus();
    requestFocus(null);
  }, [busy, pendingFocus, formId]);

  const clearRemoteModels = useCallback(() => {
    listInFlight.current = null;
    listAttempted.current = false;
    setListSource(null);
    setRemote(null);
    setListError(null);
    setAutoAdded(null);
    setCatalogOpen(false);
  }, []);

  const resetEditor = useCallback(() => {
    setKeyError(false);
    setCredentialLinkFailed(false);
    setModelOptions(null);
    setOpenProbeModel(null);
    setModelQuery("");
    manualModel.reset();
    setManualOpen(false);
    setConfirmDelete(false);
    setDeleteError(null);
  }, [manualModel.reset]);

  const discardConnectionDrafts = useCallback(() => {
    presetDrafts.current.clear();
    automaticModels.current = null;
    clearRemoteModels();
    resetEditor();
    setReasoningChanged(false);
    setPendingSave(null);
    setRecoveryRead(false);
    setError(null);
    form.reset(connectionDefaults(null));
    setKey("");
    setPreset(undefined);
  }, [clearRemoteModels, form.reset, resetEditor]);

  useEffect(() => {
    if (!mode) {
      discardConnectionDrafts();
      return;
    }
    if (mode.kind === "add") {
      presetDrafts.current.clear();
      automaticModels.current = null;
      clearRemoteModels();
      resetEditor();
      setReasoningChanged(false);
      setPendingSave(null);
      setRecoveryRead(false);
      setError(null);
      form.reset(connectionDefaults(null));
      setKey("");
      setPreset(undefined);
      requestFocus("provider-search");
    } else {
      const initial = editingRef.current;
      presetDrafts.current.clear();
      automaticModels.current = null;
      clearRemoteModels();
      resetEditor();
      setReasoningChanged(false);
      setPendingSave(null);
      setRecoveryRead(false);
      setError(null);
      form.reset(connectionDefaults(initial));
      setKey("");
      setPreset(undefined);
      setAdvancedOpen(!!mode.expandAdvanced);
      setOpenProbeModel(mode.modelId ?? null);
      requestFocus(
        mode.modelId
          ? `model-${mode.modelId}`
          : mode.expandAdvanced
            ? "name"
            : "key",
      );
    }
  }, [
    mode,
    resetEditor,
    discardConnectionDrafts,
    form.reset,
    clearRemoteModels,
  ]);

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
    setError(null);
    setPreset(selection);
    requestFocus(selection ? "key" : "name");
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

  function backToProviderPicker() {
    if (mutating || saving.current || pendingSave) return;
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
    setError(null);
    setPreset(undefined);
    requestFocus("provider-search");
  }

  function hasRequiredKey(required = keyRequired, value = key) {
    if (!required || value.trim()) return true;
    setKeyError(true);
    document.getElementById(`${formId}-key`)?.focus();
    return false;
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
      void form.trigger("endpoint");
      requestFocus("endpoint");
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
        onSnapshot(next);
        const saved =
          next.connections.find(
            (connection) => connection.id === operation.change.id,
          ) ?? null;
        onSaved(saved);
      }
    } catch (cause) {
      if (mounted.current) setError(i18n._(llmErrors[llmErrorKey(cause)]));
    } finally {
      saving.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function readConnectionsForRecovery() {
    setBusy(true);
    setError(null);
    try {
      const next = await commands.llmSnapshot();
      if (mounted.current) {
        onSnapshot(next);
        setRecoveryRead(true);
      }
    } catch (cause) {
      if (mounted.current) setError(i18n._(llmErrors[llmErrorKey(cause)]));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  function handleRequestClose() {
    if (mutating || externalBusy || probing || saving.current || pendingSave)
      return;
    discardConnectionDrafts();
    onClose();
  }

  async function confirmRemoveConnection() {
    if (!editing || !onDelete) return;
    const failure = await onDelete(editing);
    if (failure) setDeleteError(failure);
    else {
      setConfirmDelete(false);
      discardConnectionDrafts();
    }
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

  const PresetLogo = preset?.Logo;
  const EditingLogo = editing
    ? llmProviderPresets.find((entry) =>
        matchesPreset(entry, editing.protocol, editing.endpoint),
      )?.Logo
    : undefined;
  const presetDisplayName = preset
    ? typeof preset.name === "string"
      ? preset.name
      : t(preset.name)
    : t({
        comment: "手动配置一个没有供应商预设的文本模型服务",
        message: "自定义连接",
      });

  return (
    <>
      <Dialog
        open={active && !!mode}
        onOpenChange={(open) => {
          if (!open) handleRequestClose();
        }}
      >
        <DialogContent scrollable="large" className="gap-0 p-0">
          <LlmProbeAnnouncement
            progress={
              editing &&
              probeRun &&
              editing.id === probeRun.connectionId &&
              editing.revision === probeRun.revision
                ? probeRun
                : null
            }
          />
          <DialogHeader className="shrink-0 border-b border-border/70 px-6 py-4">
            <div className="flex items-center gap-2 pr-6">
              {adding && step === "form" ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="-ml-2 h-7 px-2"
                  disabled={mutating || !!pendingSave}
                  onClick={backToProviderPicker}
                >
                  <ChevronLeftIcon data-icon="inline-start" aria-hidden />
                  <Trans comment="在添加连接弹窗中返回上一步重新选择供应商">
                    更换供应商
                  </Trans>
                </Button>
              ) : null}
              <DialogTitle>
                {editing ? (
                  editing.name
                ) : (
                  <Trans comment="新增文本模型服务连接">添加连接</Trans>
                )}
              </DialogTitle>
            </div>
            {adding && step === "provider" ? (
              <DialogDescription>
                <Trans>选择常用服务商预设，或创建自定义兼容连接。</Trans>
              </DialogDescription>
            ) : adding && step === "form" ? (
              <DialogDescription className="flex items-center gap-1.5 pt-0.5">
                {PresetLogo ? (
                  <PresetLogo size={14} className="size-3.5" aria-hidden />
                ) : (
                  <IntegrationPlugIcon className="size-3.5" aria-hidden />
                )}
                <span>{presetDisplayName}</span>
              </DialogDescription>
            ) : editing ? (
              <DialogDescription className="flex items-center gap-1.5 pt-0.5">
                {EditingLogo ? (
                  <EditingLogo size={14} className="size-3.5" aria-hidden />
                ) : (
                  <IntegrationPlugIcon className="size-3.5" aria-hidden />
                )}
                <span className="truncate">
                  {protocolLabels[editing.protocol]} · {editing.endpoint}
                </span>
              </DialogDescription>
            ) : null}
          </DialogHeader>

          {adding && step === "provider" ? (
            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
              <LlmProviderPicker
                searchId={`${formId}-provider-search`}
                value={selectedProviderId}
                disabled={mutating || !!pendingSave}
                onSelect={selectPreset}
              />
            </div>
          ) : null}

          {formOpen ? (
            <form
              noValidate
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
              onPointerDownCapture={(event) => {
                if (
                  event.target instanceof Element &&
                  event.target.closest(skipKeyDiscoverySelector)
                ) {
                  skipBlurDiscovery.current = true;
                  requestAnimationFrame(() => {
                    skipBlurDiscovery.current = false;
                  });
                }
              }}
              onSubmit={form.handleSubmit(
                (values) => void save(values),
                (errors) => {
                  if (errors.name || errors.endpoint) setAdvancedOpen(true);
                  if (errors.name) {
                    requestFocus("name");
                  } else if (errors.endpoint) {
                    requestFocus("endpoint");
                  } else if (Array.isArray(errors.models)) {
                    const invalidIndex = errors.models.findIndex(Boolean);
                    if (invalidIndex >= 0) {
                      const bad = models[invalidIndex];
                      const modelError = errors.models[invalidIndex];
                      setModelQuery("");
                      setOpenProbeModel(null);
                      setModelOptions(bad.id);
                      requestFocus(
                        `${bad.id}-${modelError?.contextWindow ? "context" : "output"}`,
                      );
                    }
                  }
                },
              )}
            >
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4">
                {error ? (
                  <Alert variant="destructive">
                    <AlertDescription>{error}</AlertDescription>
                  </Alert>
                ) : null}
                {pendingSave && !busy ? (
                  <Alert>
                    <AlertDescription>
                      <div className="space-y-2">
                        <p>
                          <Trans>
                            保存结果尚未确认。重试会使用原请求；停止核对不会撤销可能已经完成的保存。
                          </Trans>
                        </p>
                        {recoveryRead ? (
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
                        ) : null}
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => void executeSave(pendingSave)}
                          >
                            <Trans>重试原保存</Trans>
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => void readConnectionsForRecovery()}
                          >
                            <Trans>重新读取连接</Trans>
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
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
                ) : null}
                {reasoningChanged ? (
                  <Alert>
                    <AlertDescription>
                      <Trans>
                        模型的可用档位已变化，部分模型已恢复自动档，请检查后保存。
                      </Trans>
                    </AlertDescription>
                  </Alert>
                ) : null}

                <FieldSet disabled={editorLocked} className="space-y-4">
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
                        请使用此套餐专属的密钥，并确认套餐允许在 CastGlean
                        中使用。
                      </Trans>
                    </p>
                  ) : null}
                  <Field data-invalid={keyError}>
                    <div className="flex items-center justify-between gap-3">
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
                            void openUrl(preset.keyUrl).catch(() => {
                              if (mounted.current)
                                setCredentialLinkFailed(true);
                            });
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
                      value={key}
                      autoComplete="off"
                      required={keyRequired}
                      aria-invalid={keyError}
                      aria-describedby={
                        keyError
                          ? `${formId}-key-error ${formId}-key-description`
                          : `${formId}-key-description`
                      }
                      placeholder={
                        editing?.hasKey
                          ? t`已保存，留空保持不变`
                          : keyRequired
                            ? t`输入 API 密钥`
                            : t`可选，本地服务可留空`
                      }
                      onPaste={(event) => {
                        const input = event.currentTarget;
                        queueMicrotask(() => {
                          if (input.isConnected)
                            discoverPresetModels(input.value);
                        });
                      }}
                      onBlur={(event) => {
                        if (
                          !skipBlurDiscovery.current &&
                          !event.relatedTarget?.closest(
                            skipKeyDiscoverySelector,
                          )
                        ) {
                          discoverPresetModels(event.currentTarget.value);
                        }
                      }}
                      onChange={(e) => {
                        setKey(e.target.value);
                        setKeyError(false);
                        form.setValue("removeKey", false, {
                          shouldDirty: true,
                        });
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

                  <Collapsible
                    open={advancedOpen}
                    onOpenChange={setAdvancedOpen}
                  >
                    <CollapsibleTrigger
                      render={
                        <Button type="button" variant="ghost" size="sm" />
                      }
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
                              <TabsTrigger value="anthropic">
                                Anthropic
                              </TabsTrigger>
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
                                请输入不含凭据、查询或片段的 HTTP 或 HTTPS
                                地址。
                              </Trans>
                            </FieldError>
                          )}
                        </Field>
                      </div>
                    </CollapsibleContent>
                  </Collapsible>
                </FieldSet>

                <section
                  aria-labelledby={`${formId}-models-heading`}
                  className="space-y-2.5 border-t border-border/60 pt-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3
                      id={`${formId}-models-heading`}
                      className="text-sm font-medium"
                    >
                      <Trans context="LLM service model list">模型</Trans>
                      {models.length > 0 ? (
                        <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                          {models.length}
                        </span>
                      ) : null}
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
                  {remote?.length === 0 &&
                  !listError &&
                  !fetchingRemote &&
                  !catalogEntries.length ? (
                    <p role="status" className="text-sm text-muted-foreground">
                      <Trans>服务未返回模型，可手动添加。</Trans>
                    </p>
                  ) : null}
                  {models.length >= MAX_CONNECTION_MODELS ? (
                    <p className="text-xs text-muted-foreground">
                      <Trans>
                        每个连接最多配置 {MAX_CONNECTION_MODELS} 个模型。
                      </Trans>
                    </p>
                  ) : null}
                  {models.length > 1 || modelQuery ? (
                    <SearchInput
                      ref={modelSearch}
                      value={modelQuery}
                      disabled={editorLocked}
                      aria-label={t({
                        message: "搜索模型",
                        comment: "按名称或模型 ID 筛选当前连接草稿中的模型",
                      })}
                      placeholder={t({
                        message: "搜索已添加模型…",
                        comment: "已添加模型搜索框提示",
                      })}
                      onValueChange={setModelQuery}
                    />
                  ) : null}

                  {visibleModelRows.length ? (
                    <ul className="list-disc divide-y divide-border/70 rounded-lg border border-border marker:text-transparent">
                      {visibleModelRows.map(({ row, model, index }) => {
                        const errors = form.formState.errors.models?.[index];
                        const isOpen = modelOptions === model.id;
                        const savedModel =
                          editing?.models.find(
                            (entry) => entry.id === model.id,
                          ) ?? null;
                        const capacityText = [
                          model.contextWindow
                            ? t({
                                comment: "模型上下文长度摘要",
                                message: `上下文 ${compactTokens(Number(model.contextWindow))}`,
                              })
                            : null,
                          model.maxOutputTokens
                            ? t({
                                comment: "模型最大输出长度摘要",
                                message: `输出 ${compactTokens(Number(model.maxOutputTokens))}`,
                              })
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · ");
                        const paramsEditor = (
                          <div className="space-y-3">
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
                                  catalog={reasoningCatalog}
                                  disabled={busy || !!pendingSave}
                                  onChange={field.onChange}
                                  onBlur={field.onBlur}
                                  inputRef={field.ref}
                                />
                              )}
                            />
                            <div className="grid gap-3 sm:grid-cols-2">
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
                                      请输入 1 至 4294967295 的整数，或留空。
                                    </Trans>
                                  </FieldError>
                                )}
                              </Field>
                              <Field data-invalid={!!errors?.maxOutputTokens}>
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
                                      请输入 1 至 4294967295 的整数，或留空。
                                    </Trans>
                                  </FieldError>
                                )}
                              </Field>
                            </div>
                          </div>
                        );
                        if (editing && savedModel && onTest && onCancelTest) {
                          const contextNum = model.contextWindow
                            ? Number(model.contextWindow)
                            : null;
                          const outputNum = model.maxOutputTokens
                            ? Number(model.maxOutputTokens)
                            : null;
                          return (
                            <li key={row.rowKey}>
                              <LlmModelProbeRow
                                id={`${formId}-model-${model.id}`}
                                paramsId={`${formId}-parameters-${model.id}`}
                                connection={editing}
                                model={model}
                                contextWindow={
                                  contextNum && Number.isFinite(contextNum)
                                    ? contextNum
                                    : null
                                }
                                maxOutputTokens={
                                  outputNum && Number.isFinite(outputNum)
                                    ? outputNum
                                    : null
                                }
                                open={openProbeModel === model.id}
                                onOpenChange={(open) => {
                                  setOpenProbeModel(open ? model.id : null);
                                  if (open) setModelOptions(null);
                                }}
                                paramsOpen={isOpen}
                                onParamsToggle={() => {
                                  const next = isOpen ? null : model.id;
                                  setModelOptions(next);
                                  if (next) setOpenProbeModel(null);
                                }}
                                paramsContent={paramsEditor}
                                isDefault={
                                  defaultModel?.connectionId === editing.id &&
                                  defaultModel.modelId === savedModel.id
                                }
                                progress={
                                  probeRun?.connectionId === editing.id &&
                                  probeRun.modelId === savedModel.id &&
                                  probeRun.revision === editing.revision
                                    ? probeRun
                                    : null
                                }
                                busy={busy}
                                editorLocked={editorLocked}
                                onDefault={
                                  onDefault
                                    ? () =>
                                        onDefault({
                                          connectionId: editing.id,
                                          modelId: savedModel.id,
                                        })
                                    : undefined
                                }
                                onRemove={() => removeModel(index)}
                                onCancel={onCancelTest}
                                onTest={() => onTest(editing, savedModel)}
                              />
                            </li>
                          );
                        }
                        return (
                          <li key={row.rowKey} className="px-3 py-2">
                            <Collapsible
                              open={isOpen}
                              onOpenChange={(open) => {
                                setModelOptions(open ? model.id : null);
                                if (open) setOpenProbeModel(null);
                              }}
                            >
                              <div className="flex items-center gap-2">
                                <div className="min-w-0 flex-1">
                                  <LlmModelLabel model={model} />
                                  {capacityText ? (
                                    <p className="text-xs text-muted-foreground">
                                      {capacityText}
                                    </p>
                                  ) : null}
                                </div>
                                <CollapsibleTrigger
                                  id={`${formId}-parameters-${model.id}`}
                                  render={
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                    />
                                  }
                                  disabled={editorLocked}
                                  aria-label={t({
                                    message: `模型参数 ${model.name}`,
                                    comment:
                                      "展开或收起当前模型的思考强度与容量参数，变量为模型名称",
                                  })}
                                >
                                  <SlidersHorizontalIcon
                                    data-icon="inline-start"
                                    aria-hidden
                                  />
                                  <Trans comment="展开单个模型的推理与容量参数">
                                    参数
                                  </Trans>
                                </CollapsibleTrigger>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  className="text-muted-foreground hover:text-destructive"
                                  disabled={editorLocked}
                                  aria-label={t`移除模型 ${model.name}`}
                                  onClick={() => removeModel(index)}
                                >
                                  <TrashIcon aria-hidden />
                                </Button>
                              </div>
                              <CollapsibleContent>
                                <div className="mt-3 border-t border-border/60 pt-3">
                                  {paramsEditor}
                                </div>
                              </CollapsibleContent>
                            </Collapsible>
                          </li>
                        );
                      })}
                    </ul>
                  ) : models.length ? (
                    <AppState
                      kind="search"
                      compact
                      className="min-h-24"
                      title={<Trans>当前筛选下没有匹配的模型。</Trans>}
                      actions={
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setModelQuery("");
                            modelSearch.current?.focus();
                          }}
                        >
                          <Trans>清除搜索</Trans>
                        </Button>
                      }
                    />
                  ) : (
                    <p className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-sm text-muted-foreground">
                      <Trans>
                        尚未添加模型。可点击「获取模型列表」自动拉取，或手动添加。
                      </Trans>
                    </p>
                  )}
                </section>
              </div>

              <DialogFooter className="shrink-0 border-t border-border/70 px-6 py-3.5 sm:items-center">
                {editing && onDelete ? (
                  <AlertDialog
                    open={confirmDelete}
                    onOpenChange={(open) => {
                      if (busy) return;
                      if (open) setDeleteError(null);
                      setConfirmDelete(open);
                    }}
                  >
                    <AlertDialogTrigger
                      render={
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="mr-auto text-muted-foreground hover:text-destructive"
                          disabled={busy || !!pendingSave}
                        />
                      }
                    >
                      <Trans comment="删除 LLM 连接">删除</Trans>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle className="wrap-anywhere">
                          <Trans comment="连接名称出现在删除确认标题中">
                            删除连接「{editing.name}」？
                          </Trans>
                        </AlertDialogTitle>
                        <AlertDialogDescription>
                          <Trans>
                            将删除此连接及其密钥，此连接下的模型配置和能力测试记录也会删除。
                          </Trans>
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      {deleteError ? (
                        <p role="alert" className="text-sm text-destructive">
                          {deleteError}
                        </p>
                      ) : null}
                      <AlertDialogFooter>
                        <AlertDialogCancel disabled={busy}>
                          <Trans comment="放弃删除并关闭确认">取消</Trans>
                        </AlertDialogCancel>
                        <AlertDialogAction
                          variant="destructive"
                          disabled={busy}
                          onClick={() => void confirmRemoveConnection()}
                        >
                          <Trans comment="确认删除 LLM 连接">删除连接</Trans>
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                ) : null}
                <Button
                  type="button"
                  variant="outline"
                  data-skip-key-discovery
                  disabled={
                    mutating || externalBusy || probing || !!pendingSave
                  }
                  onClick={handleRequestClose}
                >
                  <Trans comment="取消添加或编辑连接">取消</Trans>
                </Button>
                <Button type="submit" disabled={busy || !!pendingSave}>
                  {mutating ? (
                    <LoaderCircleIcon
                      data-icon="inline-start"
                      className="motion-safe:animate-spin"
                      aria-hidden
                    />
                  ) : null}
                  <Trans comment="保存服务连接配置">保存连接</Trans>
                </Button>
              </DialogFooter>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>

      {formOpen ? (
        <LlmModelCatalog
          open={catalogOpen}
          onOpenChange={setCatalogOpen}
          entries={catalogEntries}
          alreadyAdded={new Set(models.map((model) => model.modelId))}
          availableSlots={Math.max(0, MAX_CONNECTION_MODELS - models.length)}
          fromPreset={fromPreset}
          refreshing={fetchingRemote}
          error={listError}
          returnFocus={catalogButton}
          onRefresh={() => void fetchRemoteModels({ source: "refresh" })}
          onApply={(selected) => {
            addModels(selected);
            setCatalogOpen(false);
          }}
        />
      ) : null}

      {formOpen ? (
        <Dialog
          open={manualOpen}
          onOpenChange={(open) => {
            setManualOpen(open);
            if (!open) manualModel.reset();
          }}
        >
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>
                <Trans comment="手动添加模型弹窗标题">添加模型</Trans>
              </DialogTitle>
            </DialogHeader>
            <form
              noValidate
              className="space-y-4"
              onSubmit={(event) => {
                event.stopPropagation();
                void manualModel.handleSubmit(({ modelId, modelName }) => {
                  const trimmedId = modelId.trim();
                  if (models.some((model) => model.modelId === trimmedId)) {
                    manualModel.setError(
                      "modelId",
                      { type: "duplicate" },
                      { shouldFocus: true },
                    );
                    return;
                  }
                  const trimmedName = modelName.trim() || trimmedId;
                  addModels([
                    {
                      id: crypto.randomUUID(),
                      modelId: trimmedId,
                      name: trimmedName,
                      contextWindow: null,
                      maxOutputTokens: null,
                      reasoning: "lowest",
                      advertisedReasoning: null,
                    },
                  ]);
                  manualModel.reset();
                  setManualOpen(false);
                })(event);
              }}
            >
              <div className="space-y-3">
                <Field data-invalid={!!manualModel.formState.errors.modelId}>
                  <FieldLabel htmlFor={`${formId}-new-model-id`}>
                    <Trans>模型 ID</Trans>
                  </FieldLabel>
                  <Input
                    id={`${formId}-new-model-id`}
                    required
                    {...manualModel.register("modelId")}
                    placeholder={t`例如 gpt-4o-mini`}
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
                        <Trans>请输入有效的模型 ID，最多 256 个字符。</Trans>
                      )}
                    </FieldError>
                  )}
                </Field>
                <Field data-invalid={!!manualModel.formState.errors.modelName}>
                  <FieldLabel htmlFor={`${formId}-new-model-name`}>
                    <Trans>模型显示名称</Trans>
                  </FieldLabel>
                  <Input
                    id={`${formId}-new-model-name`}
                    {...manualModel.register("modelName")}
                    placeholder={t`留空时显示模型 ID`}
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
      ) : null}
    </>
  );
}
