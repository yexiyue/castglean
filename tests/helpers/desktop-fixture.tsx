import updateConfig from "../../src-tauri/tauri.conf.json";
// Acceptance-only synthetic IPC. No real files, model services or credentials are used.
import { audioMock, readNarrationStyles, writeNarrationStyle } from "./audio-workbench-fixture";
import { analysisMock, analysisProject } from "./analysis-fixture";
import { chapterDirectoryRouteFixture, chapteredRouteFixture, continuousRouteFixture, whitespaceRouteFixture } from "./reader-route-fixture";
import { mockConvertFileSrc, mockIPC } from "@tauri-apps/api/mocks";
import { i18n } from "@lingui/core";
import { commands, events, type ModelEntry, type ModelResourceUpdate, type ResourceState } from "../../src/lib/bindings";
import { messages as en } from "../../src/locales/en/messages.po";
const params = new URLSearchParams(location.search);
window.fixture = { calls: [], unexpected: [], failSelect: false, selectionResult: "cancel" };
{
  const listeners = new Set<Parameters<typeof events.listeningBatchRequested.listen>[0]>();
  events.listeningBatchRequested.listen = async (handler) => {
    listeners.add(handler);
    return () => { listeners.delete(handler); };
  };
  const changes = new Set<Parameters<typeof events.listeningBatchChanged.listen>[0]>();
  events.listeningBatchChanged.listen = async handler => {
    changes.add(handler);
    return () => { changes.delete(handler); };
  };
  window.fixture.notifyBatchChange = (batchId: string, projectId = "fixture-project") => {
    for (const handler of changes) handler({event:"listening-batch-changed", id:1, payload: { projectId, batchId }});
  };
  window.fixture.notifyListeningBatch = (batchId: string, projectId = "fixture-project") => {
    for (const handler of listeners) {
      handler({ event: "listening-batch-requested", id: 1, payload: { projectId, batchId } });
    }
  };
}

// 首启引导完成标记：合成宿主按会话持久化，用于验证跳过后不再出现。
const onboardingKey = "fixture-onboarding-completed";
const readFixtureOnboarding = () => {
  try {
    return sessionStorage.getItem(onboardingKey) === "1";
  } catch {
    return false;
  }
};
const writeFixtureOnboarding = () => {
  try {
    sessionStorage.setItem(onboardingKey, "1");
  } catch {
    // 合成宿主忽略会话存储失败。
  }
};
const clearFixtureOnboarding = () => {
  try {
    sessionStorage.removeItem(onboardingKey);
  } catch {
    // 合成宿主忽略会话存储失败。
  }
};
if (params.has("designListenFailure")) {
  window.fixture.failDesignListen = true;
  window.fixture.designListenAttempts = 0;
  events.studioUpdate.listen = async () => {
    window.fixture.designListenAttempts++;
    if (window.fixture.failDesignListen) throw new Error("listener unavailable");
    return () => {};
  };
}
window.fixture.changeBookAudio = (projectId, change) => commands.bookAudioSettings(projectId, change);
window.fixture.failRelease = params.has("failRelease");
if (params.has("windowFixture")) {
  events.windowCloseRequested.listen = async (handler) => {
    const fire = () => handler({ event: "window-close-requested", id: 1, payload: null });
    window.fixture.fireWindowClose = fire;
    return () => { if (window.fixture.fireWindowClose === fire) delete window.fixture.fireWindowClose; };
  };
}
if (params.get("fixture") === "desktop") {
  const targetVersion = Number(updateConfig.version.split(".")[0]) + 1 + ".0.0";
  const updateOffer = {
    version: targetVersion,
    published: 1798106000,
    size: 94217345,
    notes: "公开示例发行说明",
    zh: {
      items: ["支持调整连播队列和播放顺序", "可按章节查看收听记录", "新增睡眠定时"],
      notice: "安装前请备份工程。",
    },
    en: {
      items: [
        "Reorder your listening queue",
        "Review listening history by chapter",
        "Set a sleep timer",
      ],
      notice: "Back up your projects before installing.",
    },
    release_url: "https://github.com/yexiyue/taletwill/releases/tag/v" + targetVersion,
  };
  let updateState = {
    revision: 1,
    status: "available",
    offer: updateOffer,
    problem: null,
    checked: 1798106300,
    notified: false,
    pending: false,
    restarted: null,
    received: 0,
    total: null,
  };
  async function publishUpdate(change) {
    updateState = {
      ...updateState,
      revision: updateState.revision + 1,
      problem: null,
      ...change,
    };
    const { emit } = await import("@tauri-apps/api/event");
    await emit("desktop-update-changed", updateState);
  }
  window.fixture.publishUpdate = publishUpdate;
  window.fixture.updateActions = [];
  window.fixture.updateActiveTasks = params.has("updateBusy") ? 1 : 0;
  window.fixture.failStatus = params.has("failUpdateRead");
  let readerFixture: ReturnType<typeof whitespaceRouteFixture> | ReturnType<typeof continuousRouteFixture> | ReturnType<typeof chapteredRouteFixture> | ReturnType<typeof chapterDirectoryRouteFixture> | null = null;
  if (params.has("richWhitespace")) readerFixture = whitespaceRouteFixture(params.has("longblank"));
  else if (params.has("continuousReader")) readerFixture = continuousRouteFixture();
  else if (params.has("chapteredReader")) readerFixture = chapteredRouteFixture();
  else if (params.has("chapterDirectory")) readerFixture = chapterDirectoryRouteFixture();
  if (readerFixture) window.fixture.sourceRows = readerFixture.rows;
  window.isTauri = true;
  window.__TAURI_INTERNALS__ = { metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } } };
  if (params.has("audio")) mockConvertFileSrc("macos");
  const entries = [{ backend: "kokoro", model: "kokoro", name: "Kokoro", technical_spec: "82M · v1.1 zh · g2pW · Candle/ORT", purpose:"speech", design:null, compiled_devices: ["Cpu"], available_devices: ["Cpu"], default_voice: "af_heart", voice_catalog: [{ id: "af_heart", name: "Heart" }, { id: "af_bella", name: "Bella" }], capabilities: { preset: true, reference_cloning: false, style: false, narration_style: false }, voices: 2, resource: "Ready", unavailable_reason: null }];
  if (params.has("secondPresetModel") || params.has("styleNarrator")) {
    entries.push({
      backend: "qwen",
      model: "1.7b-customvoice",
      name: "Qwen3 1.7B · 预置",
      purpose: "speech",
      design: null,
      compiled_devices: ["Cpu", "Metal"],
      available_devices: ["Metal", "Cpu"],
      default_voice: "uncle_fu",
      voice_catalog: [{ id: "uncle_fu", name: "Uncle Fu" }],
      capabilities: { preset: true, reference_cloning: false, style: true, narration_style: true },
      voices: 1,
      resource: params.has("unready") ? { Missing: { missing_bytes: 3_400_000_000 } } : "Ready",
      unavailable_reason: null,
    });
  }
  if (params.has("modelSpaceFailure") || params.has("listenDownload")) {
    Object.assign(entries[0], { resource: { Missing: { missing_bytes: 1000 } } });
  }
  if (params.has("deferNarratorDownload")) {
    let sequence = 0;
    window.fixture.setNarratorResource = (state) => {
      const model = entries[0];
      model.resource = state;
      window.fixture.modelChannel.onmessage({ type: "update", update: {
        backend:model.backend, model:model.model, task_id:19, sequence: ++sequence, state,
      }});
    };
  }
  window.fixture.failModelRead = params.has("modelListFailure");
  window.fixture.delayNextModelRead = params.has("holdModelList");
  const readyTraits = new Set(params.has("missingTraits") || params.has("noClassifiers") ? [] : ["Age", "Gender"]);
  window.fixture.readyTrait = (label) => {
    readyTraits.add(label);
    window.fixture.publishCatalog();
  };
  const emotionTransfer = { current_file: "model.safetensors", total_bytes: 1000, downloaded_bytes: 500 };
  const emotionMissing = { Missing: { missing_bytes: emotionTransfer.total_bytes } };
  const defaultEmotionResource = params.get("emotionModel") === "ready" ? "Ready" : emotionMissing;
  const emotion: ModelEntry = {
    backend: "emotion", model: "roberta-multilabel-28-3-classes", name: "Liudev RoBERTa",
    available_devices: ["Cpu"], purpose:"emotion", design:null, compiled_devices: ["Cpu"], voices: 0, voice_catalog: [], default_voice: "",
    capabilities: { preset: false, reference_cloning: false, style: false, narration_style: false }, unavailable_reason: null,
    resource: defaultEmotionResource,
  };
  const includeEmotion = params.has("emotionModel");
  const asrBytes: Record<string, number> = { "qwen3-asr-0.6b": 1576376677, "sensevoice-small-int8": 239549806 };
  const asrModels: ModelEntry[] = [];
  if (params.has("asrMissing") || params.has("asrReady") || params.has("senseVoiceReady")) {
    asrModels.push(
      { ...emotion, purpose: "asr", backend: "asr", model: "qwen3-asr-0.6b",
        name: "Qwen3-ASR", technical_spec: "0.6B",
        resource: params.has("asrReady") ? "Ready" : { Missing: { missing_bytes: asrBytes["qwen3-asr-0.6b"] } } },
      { ...emotion, purpose: "asr", backend: "asr", model: "sensevoice-small-int8",
        name: "SenseVoiceSmall", technical_spec: "INT8",
        resource: params.has("senseVoiceReady") ? "Ready" : { Missing: { missing_bytes: asrBytes["sensevoice-small-int8"] } } },
    );
  }
  const dialogueWeights = { source: "fixture/bandit", license: "CC BY-SA 4.0", size_bytes: 12000000 };
  const dialogue: ModelEntry = {
    ...emotion, purpose: "reference_audio", backend: "dialogue", model: "bandit-v2-speech",
    name: "Bandit v2", technical_spec: "fixture/bandit · 12 MB · CC BY-SA 4.0",
    resource: { Missing: { missing_bytes: dialogueWeights.size_bytes } },
  };
  if (params.has("dialogueReady")) dialogue.resource = "Ready";
  let subscriptionId = 0;
  let modelSequence = 0;
  let latestEmotionUpdate: ModelResourceUpdate | undefined;
  function publishEmotion(state: ResourceState, taskId?: number): void {
    const sequence = ++modelSequence;
    emotion.resource = state;
    latestEmotionUpdate = {
      backend: emotion.backend, model: emotion.model,
      task_id: taskId ?? sequence, sequence, state,
    };
    window.fixture.modelChannel.onmessage({ type: "update", update: latestEmotionUpdate });
  }
  window.fixture.publishEmotion = publishEmotion;
  if (params.has("emptyModelCatalog")) entries[0].voice_catalog = [];
  if (params.has("longVoiceNames")) { entries[0].name = "非常长的公开模型名称用于键盘识别和窄窗口完整展示"; entries[0].voice_catalog = [{ id: "公开音色", name: "公开音色" }]; }
  if (params.has("manyPresetVoices")) { entries[0].name = "很长的模型名称用于区分不同来源和确认可访问名称"; entries[0].voice_catalog = Array.from({ length: 150 }, (_, index) => ({ id: `voice-${index}`, description: index === 149 ? "男声，中低音，语调平稳" : undefined, name: `公开音色 ${index} ${index === 149 ? "很长的名称用于键盘选择和绑定验证" : ""}`.trim() })); }
  if (params.has("roleVoices")) {
    entries.push({
      ...structuredClone(entries[0]),
      backend: "voxcpm", model: "2b-q8_0", name: "VoxCPM 2", default_voice: "narrator",
      capabilities: { preset: true, reference_cloning: true, style: true, narration_style: true },
      voice_catalog: [{ id: "narrator", name: "自然音色" }, { id: "cg-v1-m-clear", name: "清朗男声 · Clear" }],
      voices: 2,
    });
    window.fixture.speechOrder = [{ backend: "voxcpm", model: "2b-q8_0" }];
  }
  if (params.has("jointPreparation")) {
    const model = entries.find(m=>m.backend==="voxcpm");
    model.resource = {Missing:{missing_bytes:1000000}};
    const voice = (id,name) => ({id,name,group:"narrator",gender:"male",description:"沉稳",terms:"仅供本地测试",attribution:"测试录音",models:["voxcpm/2b-q8_0"],preview_model:"voxcpm/2b-q8_0",bytes:64000,installed:false});
    window.fixture.castSuggestion = {runId:"resource-test",createdAt:"",charactersStale:false,catalogStale:false,audition:null,rejected:[],previews:[],targets:[
      {target:{kind:"narrator"},profile:"沉稳",voiceCandidates:[],design:null,missingVoices:[voice("narrator-01","山风")]},
      {target:{kind:"character",character_id:"character-a"},profile:"青年",voiceCandidates:[],design:null,missingVoices:[voice("narrator-02","海潮")]},
    ]};
  }
  if (params.has("duplicateVoiceNames")) entries[0].voice_catalog = [{ id: "one", name: "同名声音" }, { id: "two", name: "同名声音" }];
  // 朗读设置的可排序样本：两个已就绪的朗读模型在前，一个未就绪的在后。
  if (params.has("speechCandidates")) {
    const candidate = (backend, model, name, resource) => ({ backend, model, name, purpose:"speech", design:null, compiled_devices: ["Cpu"], available_devices: ["Cpu"], default_voice: `${model}-voice`, voice_catalog: [{ id: `${model}-voice`, name }], capabilities: { preset: true, reference_cloning: false, style: false, narration_style: false }, voices: 1, resource, unavailable_reason: null });
    entries.push(candidate("moss", "nano-candle", "MOSS Nano", "Ready"), candidate("qwen3", "qwen3-1.7b-fixed", "Qwen3 1.7B · 预置", "Ready"), candidate("cosyvoice3", "cosyvoice-0.5b", "CosyVoice 3", { Missing: { missing_bytes: 4.1e9 } }));
  }
  if (params.has("auditionForm")) { entries[0].capabilities.reference_cloning = true; entries[0].capabilities.style = true; entries[0].available_devices = ["Cpu", "Metal"]; entries.push({ ...structuredClone(entries[0]), model: "other", name: "Other model" }); }
  if (params.has("cloneDownloads")) {
    entries.push({
      ...structuredClone(entries[0]), backend: "omnivoice", model: "0.6b", name: "OmniVoice",
      capabilities: { ...entries[0].capabilities, reference_cloning: true },
      resource: { Missing: { missing_bytes: 1000 } },
    });
  }
  if (params.has("cudaAudition")) {
    entries.push({ ...structuredClone(entries[0]), backend: "omnivoice", model: "0.6b", name: "OmniVoice", available_devices: ["Cuda", "Cpu"] });
  }
  if (params.has("longClone")) {
    for(const model of ["realtime-1.7b","nano-candle"]) entries.push({...structuredClone(entries[0]), backend:"moss",model,name:model});
  }
  if (params.has("longClone") || params.has("longEmotion")) entries.push({ ...structuredClone(entries[0]), backend: "qwen", model: "1.7b-base", name: "Qwen Base" });
  const otherAuditionModel = entries.find((entry) => entry.model === "other");
  window.fixture.setAuditionModelAvailable = (available) => { const index = entries.findIndex((entry) => entry.model === "other"); if (!available && index >= 0) entries.splice(index, 1); if (available && index < 0 && otherAuditionModel) entries.push(otherAuditionModel); window.fixture.publishCatalog?.(); };
  window.fixture.setAuditionDeviceAvailable = (available) => { entries[0].available_devices = available ? ["Cpu", "Metal"] : ["Cpu"]; window.fixture.publishCatalog?.(); };
  const engines = [{ id: "qwen-design", name: "Qwen Voice Design", devices: ["Cpu"], ready: true, resource: "Ready", missing_bytes: 0, reuses_synthesis_model: false, text_max_chars: 500, description_max_chars: 200, description_max_bytes: 1000, forbid_parentheses: false }];
  if (params.has("designCatalogName")) Object.assign(engines[0], {
    id: "qwen-voicedesign", name: "Qwen3 · 音色设计", technical_spec: "Qwen3-TTS 1.7B VoiceDesign",
  });
  if (params.has("designAvailability")) engines.push({ ...structuredClone(engines[0]), id: "other-design", name: "Other Design", devices: ["Cpu", "Metal"] });
  const sharedDesign = params.has("sharedDesign");
  if (sharedDesign) {
    engines[0].reuses_synthesis_model = true;
    if (params.has("unready")) entries[0].resource = {Missing:{missing_bytes:1000}};
  }
  const otherDesign = engines.find((engine) => engine.id === "other-design");
  window.fixture.setDesignAvailable = (available) => { const index = engines.findIndex((engine) => engine.id === "other-design"); if (!available && index >= 0) engines.splice(index, 1); if (available && index < 0 && otherDesign) engines.push(otherDesign); window.fixture.publishCatalog?.(); };
  window.fixture.setDesignDeviceAvailable = (available) => { if (otherDesign) otherDesign.devices = available ? ["Cpu", "Metal"] : ["Cpu"]; window.fixture.publishCatalog?.(); };
  if (params.has("unready")) { engines[0].ready = false; engines[0].resource = { Missing: { missing_bytes: 1000 } }; engines[0].missing_bytes = 1000; }
  let created = params.has("persistImport") ? JSON.parse(sessionStorage.getItem("fixture-created-project") || "null") : null;
  const createdBooks = new Map();
  let bookmark = null;
  let telemetry = {
    internalInstall: params.has("internalInstall"),
    analyticsEnabled: !params.has("analyticsOff"),
    errorReportingEnabled: !params.has("analyticsOff"),
    prompted: false,
    installId: "inst_fixture_0001",
  };
  const telemetrySnapshot = () => ({
    telemetry,
    telemetryDisabled: params.has("telemetryDisabled"),
    telemetryInternal: telemetry.internalInstall || params.has("internalForced"),
    telemetryInternalForced: params.has("internalForced"),
  });
  const persistCreated = () => { if (params.has("persistImport")) sessionStorage.setItem("fixture-created-project", JSON.stringify(created)); };
  window.fixture.advanceImportRevision = () => { created.revision++; persistCreated(); };
  const importReceipts = new Map();
  const llmReceipts = new Map();
  const llmConnections = params.has("llmFixture") ? [{
    id: "connection-1",
    name: "本地服务",
    protocol: "openai",
    endpoint: "http://localhost:1234/v1",
    revision: 1,
    hasKey: true,
    models: [{ id: "model-1", modelId: "example-model", name: "示例模型", contextWindow: 32768, maxOutputTokens: null, reasoning: "lowest" }],
    probes: [],
  }] : [];
  let llmDefaultModel = params.has("voiceLlm") ? { connectionId:"connection-1", modelId:"model-1" } : null;
  let pendingLlmProbe = null;
  let llmCredentialsCleaned = false;
  const llmSnapshot = () => structuredClone({
    connections: llmConnections, defaultModel: llmDefaultModel, cleanupRequired: params.has("llmCleanupRequired") && !llmCredentialsCleaned, reasoningCatalog: [],
  });
  window.fixture.llmWrites = 0;
  const voiceBindings = params.has("persistBindings") ? JSON.parse(sessionStorage.getItem("fixture-project-bindings") ?? "[]") : [];
  window.fixture.narratorBinding=voiceBindings.find(binding=>binding.target.kind==="narrator");
  if (params.has("libraryNarrator")) voiceBindings.push({
    target: {kind: "narrator"}, validity: "valid", revision: 1,
    voice: {kind: "library", id: "fixture-voice"}, origin: {origin: "manual"},
  });
  if (params.has("paragraphAuditions") || params.has("styleNarrator")) {
    const { backend, model, voice_catalog } = params.has("styleNarrator") ? entries.find(entry=>entry.capabilities.narration_style) : entries[0];
    voiceBindings.push({
      target: {kind: "narrator"}, validity: "valid", revision: 1,
      voice: {kind: "preset", backend, model, voice: voice_catalog[0].id},
    });
  }
  window.fixture.failBindingRead = params.has("initialBindingFailure");
  const voiceProfiles = [];
  const profileReceipts = new Map();
  window.fixture.profileWrites = 0;
  const profileFor = (target) => voiceProfiles.find(entry => JSON.stringify(entry.target) === JSON.stringify(target));
  const getOrAddProfile = (target) => {
    const existing = profileFor(target);
    if (existing) return existing;
    const profile = { target, text: "", revision: 0, provenance: null, updatedAt: "1", gender: { analysis: null, human: null }, effectiveGender: null, traits: {actualAge:null}, evidence: {humanAge:null,chapters:{}}, conflicts:[], targetAge:null };
    voiceProfiles.push(profile);
    return profile;
  };
  window.fixture.setProfile = (target, text) => {
    const profile = getOrAddProfile(target);
    profile.text = text;
    profile.provenance = { source: "human" };
    profile.revision++;
  };
  window.fixture.setAnalyzedGender = (target, value) => {
    const profile = getOrAddProfile(target);
    profile.traits.actualAge = 18; profile.targetAge = "youngAdult";
    profile.gender.analysis = { value, versionId: "analysis-version" };
    profile.effectiveGender = { value, source: "analysis" };
    profile.revision++;
  };
  const bindingReceipts = new Map();
  const referenceSets = new Map();
  const versionReceipts = new Map();
  const heardReferences = new Set();
  function getReferenceSet(id) {
    if (!referenceSets.has(id)) {
      const voice = libraryVoices.find(item => item.id===id);
      if (!voice || voice.origin.kind!=="imported") throw "protected";
      const primary={id:"a".repeat(64),label:"原始旁白",transcript:voice.transcript,duration:voice.duration,bytes:voice.bytes,created_at:1798329600,source:"anchor",parent:null,available:true,confirmed:true};
      const extra={...primary,id:"b".repeat(64),label:"激动",source:"mic",transcript:"不许你这样说！",duration:params.has("longEmotion")?16:3};
      const multi=params.has("multiReference");
      referenceSets.set(id,{revision:multi?4:0,anchor:primary.id,default_version:multi && params.has("alternateDefault") ? extra.id : primary.id,versions:multi?[primary,extra]:[primary],mappings:multi?[{cue:"anger",version:extra.id}]:[]});
    }
    return referenceSets.get(id);
  }
  window.fixture.bindingWrites = 0;
  let voiceInspection = null;
  let voiceImport = null;
  let voiceInspectionId = 10;
  const studioJobs = [];
  const referenceCandidates = [];
  if (params.has("savedClone")) referenceCandidates.push({ id: "saved-reference", voice: { id: "saved-reference", name: "已入库的录音", transcript: "示例录音", description: "公开描述", origin: { kind: "imported" }, duration: 4 }, audio: "/synthetic/reference.wav", saved_id: "fixture-voice" });
  if (params.has("unattributedCandidate")) referenceCandidates.push({ id: "external-candidate", voice: { id: "external-candidate", name: "独立候选", transcript: "公开文本", description: "公开描述", origin: { kind: "designed", engine: "designed" }, created_at: null, imported_at: null, bytes: 32000, duration: 1 }, audio: "/synthetic/candidate.wav", saved_id: "saved-external" });
  const referenceReceipts = new Map();
  window.fixture.referenceSelections = 0;
  const studioReceipts = new Map();
  const retiredStudioKeys = new Set();
  let studioSequence = 0;
  let studioNext = 0;
  if (params.has("queuedAuditions")) {
    const listeners = new Set();
    events.studioUpdate.listen = async (handler) => {
      listeners.add(handler);
      return () => listeners.delete(handler);
    };
    window.fixture.finishAudition = (id) => {
      const job = studioJobs.find((entry) => entry.id === id);
      Object.assign(job, {
        sequence: ++studioSequence, state: "Succeeded",
        stage: "completed", audio: "synthetic-audition-audio",
      });
      for (const handler of listeners) handler({ payload: structuredClone(job) });
    };
  }

  let candidatePresent = true;
  window.fixture.auditionStarts = 0;
  let personalMode = "Off";
  const libraryVoices = [
    { id: "fixture-voice", name: "山风", transcript: "山风穿过松林。", description: "柔和的讲述声", origin: { kind: "imported" }, created_at: null, imported_at: null, bytes: 32000, duration: params.has("traits") ? 5 : 1 },
    ...(params.has("officialFixture") ? [{ id: "fixture-official", name: "晚钟", transcript: "晚钟回荡。", description: "沉稳的官方旁白", origin: { kind: "official", official_id: "narrator-03", group: "narrator", gender: "male", attribution: "测试录音", terms: "仅供本地测试", models: ["qwen/1.7b-base"], preview_model: "qwen/1.7b-base" }, created_at: null, imported_at: null, bytes: 64000, duration: 2 }] : []),
    ...(params.has("manyVoices") ? [{ id: "fixture-voice-2", name: "海潮", transcript: "海潮涌来。", description: "低沉的声音", origin: { kind: "imported" }, created_at: null, imported_at: null, bytes: 32000, duration: 1 }, { id: "fixture-voice-3", name: "山雨", transcript: "山雨将至。", description: "清亮的声音", origin: { kind: "imported" }, created_at: null, imported_at: null, bytes: 32000, duration: params.has("traits") ? 5 : 1 }] : []),
  ];
  window.fixture.changeVoiceDescription = (id, description) => { libraryVoices.find(voice => voice.id === id).description = description; };
  window.fixture.changeVoiceName = (id, name) => { libraryVoices.find(voice => voice.id === id).name = name; };
  const voiceEditReceipts = new Map();
  window.fixture.voiceEditWrites = 0;
  window.fixture.removeVoice = (id) => { const index = libraryVoices.findIndex(voice => voice.id === id); if (index >= 0) libraryVoices.splice(index, 1); };
  let engineSettings = { cache_dir: null, data_dir: null, app_cache_dir: null, download_strategy: params.has("savedAlpha") ? {kind:"custom",endpoint:"https://alpha.hf-mirror.com"} : {kind:"auto"} };
  let engineRevision = 0;
  const engineSettingsView = () => ({ ...engineSettings, revision: String(engineRevision) });
  const engineReceipts = new Map();
  const readerEditReceipts = new Map();
  window.fixture.engineWrites = 0;
  window.fixture.changeEngineEndpoint = value => { engineSettings.download_strategy = {kind:"custom",endpoint:value}; engineRevision++; };
  if (params.has("interruptedRemoval")) entries[0].resource = { Interrupted: { phase: "Downloading", component: "weights" } };
  if (params.has("pausedRemoval")) entries[0].resource = { Paused: { downloaded_bytes: 1, total_bytes: 100 } };
  let hasResidue = params.has("residue");
  let removalPlans = 0;
  let partialRemoval = params.has("partialRemoval");
  // Simulate the native cache across reloads. Never record image bytes in the IPC trace.
  const imagePrefix = "fixture.support.image.";
  let generation = 0;
  function clearImages(scope = "") {
    generation++;
    const keys = Object.keys(sessionStorage).filter((key) => key.startsWith(imagePrefix + scope));
    for (const key of keys) sessionStorage.removeItem(key);
    return keys.length;
  }
  mockIPC((command, args) => {
    if (command === "support_cache_generation") return generation;
    if (command === "save_support_image") {
      if (generation !== args.generation || params.has("cacheSaveFails")) return false;
      sessionStorage.setItem(imagePrefix + args.scope + "." + args.key, args.encoded);
      return true;
    }
    if (command === "load_support_image") {
      return sessionStorage.getItem(imagePrefix + args.scope + "." + args.key);
    }
    if (command === "clear_support_session") {
      if (params.has("cacheClearFails")) return false;
      clearImages(args.scope + ".");
      return true;
    }
    window.fixture.calls.push({ command, args });
    if (command === "has_model_residue") return hasResidue;
    if (command === "plan_model_removal") {
      if (params.has("removalBusy")) throw "Busy";
      if (params.has("unsafeRemoval")) throw "Unsafe";
      return { token: 'plan-' + ++removalPlans, bytes: args.backend === "asr" ? asrBytes[args.model] : 12000000, remaining: 0,
        path: "/fixture/" + "cache".repeat(24), alias: params.get("alias") };
    }
    if (command === "remove_model") {
      if (params.has("changedRemoval")) throw "Changed";
      if (params.has("failedRemoval")) throw "Failed";
      const entry = (args.backend === "asr" ? asrModels : entries).find(item => item.backend === args.backend && item.model === args.model);
      if (entry) entry.resource = { Missing: { missing_bytes: args.backend === "asr" ? asrBytes[args.model] : 12000000 } };
      hasResidue = partialRemoval;
      if (partialRemoval) {
        partialRemoval = false;
        return { token: "", bytes: 2000000, remaining: 10000000, path: "/fixture", alias: null };
      }
      return { token: "", bytes: args.backend === "asr" ? asrBytes[args.model] : 10000000, remaining: 0, path: "/fixture", alias: null };
    }
    if (command === "book_audio_settings") {
      const key = "fixture-book-audio-" + args.projectId;
      const defaultModeConfigured = !params.has("unconfiguredMode");
      const preferences = JSON.parse(sessionStorage.getItem(key) || JSON.stringify({ autoStyle: true, mode: null, device: null, modeConfigured: defaultModeConfigured }));
      if (args.change) {
        if (args.change.kind === "auto_style") preferences.autoStyle = args.change.value;
        else if (args.change.kind === "confirm_mode") preferences.modeConfigured = true;
        else if (args.change.kind === "mode") { preferences.mode = args.change.value; preferences.modeConfigured = true; }
        else if ("value" in args.change) preferences[args.change.kind] = args.change.value;
        sessionStorage.setItem(key, JSON.stringify(preferences));
        const guide = args.change.kind === "dismiss_guide";
        if (guide) sessionStorage.setItem("fixture-audio-guide", "seen");
        void events.bookAudioChanged.emit(guide ? null : args.projectId);
      }
      return { preferences, guideSeen: !!sessionStorage.getItem("fixture-audio-guide") };
    }
    if (readerFixture && command === "local_project_snapshot") {
      const project = structuredClone(readerFixture.project);
      if (params.has("batchCrossProject") && args.id === "fixture-other") project.id = args.id;
      return project;
    }
    if (readerFixture && params.has("chapteredReader") && command === "local_project_edit") {
      if (readerEditReceipts.has(args.commandId)) return structuredClone(readerEditReceipts.get(args.commandId));
      const correction = args.edit.correction;
      if (args.edit.kind !== "boundary" || !correction) throw "unsupported_edit";
      const chapters = readerFixture.project.chapters;
      const row = readerFixture.rows[correction.sourceId][correction.line];
      const existing = chapters.findIndex(c => c.sourceId === correction.sourceId && c.heading === correction.line);
      if (correction.include && existing < 0) {
        const index = chapters.findIndex(c => c.sourceId === correction.sourceId && c.start <= row.start && row.start < c.end);
        const current = chapters[index];
        chapters.splice(index + 1, 0, { ...current, id: `split-${correction.line}`, title: "人工新章", heading: correction.line, start: row.start });
        current.end = row.start;
      } else if (!correction.include && existing > 0) {
        chapters[existing - 1].end = chapters[existing].end;
        chapters.splice(existing, 1);
      } else throw "unsupported_edit";
      readerFixture.project.revision++;
      const receipt = { version: 1, projectId: readerFixture.project.id, revision: readerFixture.project.revision, resultId: null };
      readerEditReceipts.set(args.commandId, receipt);
      return structuredClone(receipt);
    }
    if (readerFixture && command === "local_project_text") {
      const rows = readerFixture.rows[args.sourceId];
      const lines = rows.slice(args.line, args.line + (params.has("shortpages") ? Math.min(args.count, 3) : args.count));
      const response = { sourceId: args.sourceId, sha256: (args.sourceId === "source-2" ? "b" : "a").repeat(64), lines, nextLine: args.line + lines.length < rows.length ? args.line + lines.length : null };
      if (window.fixture.failTextFrom != null && args.sourceId === "source" && args.line >= window.fixture.failTextFrom) throw "read_failed";
      if (window.fixture.delayTextFrom != null && args.sourceId === "source" && args.line >= window.fixture.delayTextFrom) {
        window.fixture.delayTextFrom = null;
        return new Promise(resolve => { window.fixture.releaseText = () => resolve(response); });
      }
      return response;
    }
    if (readerFixture && command === "chapter_analysis_snapshot") {
      const chapter = readerFixture.project.chapters.find(c => c.id === args.chapterId)!;
      return { binding: { projectId: "fixture-project", chapterId: chapter.id, sourceId: chapter.sourceId, sha256: (chapter.sourceId === "source-2" ? "b" : "a").repeat(64), start: chapter.start, end: chapter.end }, revision: 0, humanRevision: 0, versionId: null, stale: false, segmentCount: 0, unreviewedCount: 0, candidateIds: [], canUndo: false };
    }
    if (params.has("batchAnalysis") && command === "chapter_analysis_progress" && args.target.type === "job" && args.target.id.startsWith("batch-analysis-")) {
      const chapter = Number(args.target.id.split("-").at(-1));
      const response = {
        completed: chapter === 1 ? (window.fixture.batchWindows ?? 1) : 0,
        total: chapter === 1 ? 8 : 4,
        resume: false,
        agent: { chapterId: `chapter-${chapter}`, stage: window.fixture.batchAnalysisStage ?? "analysis", requests: 1, inputTokens: null, outputTokens: null, elapsedMs: null, timingComplete: false, reviewFindings: [] },
      };
      if (window.fixture.holdBatchAnalysis === args.target.id) {
        window.fixture.holdBatchAnalysis = null;
        return new Promise((resolve) => { window.fixture.releaseBatchAnalysis = () => resolve(response); });
      }
      return response;
    }
    if (readerFixture && (command.startsWith("agent_") || command === "llm_snapshot" || command === "chapter_analysis_progress")) {
      const result = analysisMock(command, args);
      if (result.handled) return result.value;
    }
    if (command === "desktop_update_status") {
      if (window.fixture.failStatus) throw "read_failed";
      return params.has("updateFixture")
        ? { ...updateState }
        : { status: "disabled", revision: 1 };
    }
    if (params.has("updateFixture")) {
      const f = window.fixture;
      if (command === "window_close_context") {
        f.taskReads = (f.taskReads ?? 0) + 1;
        if (f.failTasks) throw "unknown";
        return {
          active_tasks: f.updateActiveTasks,
          blockers: f.updateActiveTasks ? ["export"] : [],
        };
      }
      if (command.startsWith("desktop_update_")) {
        f.updateActions.push({ command, ...args });
        if (command === "desktop_update_intent") {
          updateState.notified = true;
          return null;
        }
        if (command === "desktop_update_check")
          return publishUpdate({ status: "available", offer: updateOffer });
        if (args.revision !== updateState.revision) throw "stale";
        if (command === "desktop_update_cancel") return publishUpdate({ status: "available" });
        if (command === "desktop_update_download")
          return publishUpdate({ status: params.has("holdUpdate") ? "downloading" : "ready" });
        if (command === "desktop_update_request_install")
          return import("@tauri-apps/api/event").then(({ emit }) =>
            emit("desktop-update-install-requested", args.revision),
          );
        if (command === "desktop_update_install") {
          f.updateInstallCalls = (f.updateInstallCalls ?? 0) + 1;
          if (f.failInstall) {
            return publishUpdate({ status: "ready", problem: "install" }).then(() => {
              throw "failed";
            });
          }
          return publishUpdate({ status: "installing" });
        }
      }
    }
    if (params.has("windowFixture") && command === "window_close_context") return { active_tasks: 0 };
    if (params.has("windowFixture") && command === "confirm_window_close") return null;
    if (command === "voice_binding_bindings") { if (window.fixture.failBindingRead) throw "read_failed"; if (params.has("holdBindingReads")) return new Promise(() => {}); if (params.has("delayFirstBindingRead") && !window.fixture.delayedBindingRead) { window.fixture.delayedBindingRead = true; const snapshot = structuredClone(voiceBindings); return new Promise((resolve, reject) => { window.fixture.releaseInitialBindingRead = () => resolve(snapshot); window.fixture.rejectInitialBindingRead = () => reject("read_failed"); }); } return structuredClone([...voiceBindings, ...(window.fixture.castBindings ?? [])]); }
    if (command === "voice_binding_profiles") { if (window.fixture.failProfileRead) throw "read_failed"; return structuredClone(voiceProfiles); }
    if (params.has("profileRecovery") && ["voice_binding_age_set","voice_binding_gender_set"].includes(command)) {
      if (profileReceipts.has(args.commandId)) return structuredClone(profileReceipts.get(args.commandId));
      const currentRevision = profileFor(args.target)?.revision ?? 0;
      if (currentRevision !== args.expectedProfileRevision) throw "conflict";
      const profile = getOrAddProfile(args.target);
      if (command === "voice_binding_age_set") {
        profile.evidence.humanAge=args.age;
        profile.targetAge=args.age ?? "youngAdult";
      } else {
      profile.gender.human = args.gender;
      profile.effectiveGender = args.gender
        ? { value: args.gender, source: "human" }
        : profile.gender.analysis && { value: profile.gender.analysis.value, source: "analysis" };
      }
      profile.revision++;
      const receipt = { version: 1, projectId: args.projectId, revision: profile.revision, resultId: null };
      profileReceipts.set(args.commandId, receipt);
      return receipt;
    }
    if (params.has("profileRecovery") && command === "voice_binding_profile_set") {
      if (profileReceipts.has(args.commandId)) return structuredClone(profileReceipts.get(args.commandId));
      if (window.fixture.conflictProfile) throw "conflict";
      const commit = () => {
        window.fixture.setProfile(args.target, args.text);
        window.fixture.profileWrites++;
        const receipt = { version: 1, projectId: args.projectId, revision: args.expectedProjectRevision + 1, resultId: null };
        profileReceipts.set(args.commandId, receipt);
        if (window.fixture.failProfileReadAfterWrite) window.fixture.failProfileRead = true;
        if (window.fixture.loseProfileReply) { window.fixture.loseProfileReply = false; throw new Error("profile reply lost"); }
        return receipt;
      };
      if (window.fixture.delayProfile) { window.fixture.delayProfile = false; return new Promise((resolve, reject) => { window.fixture.releaseProfile = () => { try { resolve(commit()); } catch (error) { reject(error); } }; }); }
      return commit();
    }
    if (command === "voice_binding_suggestion") return window.fixture.castSuggestion ? structuredClone(window.fixture.castSuggestion) : null;
    if (command === "voice_binding_references") return [];
    if (command === "voice_binding_edit") {
      if (bindingReceipts.has(args.commandId)) return structuredClone(bindingReceipts.get(args.commandId));
      if (window.fixture.failBinding) throw "write_failed";
      if (window.fixture.conflictBinding) throw "conflict";
      const commit = () => {
      const targetKey = t => t.kind === "narrator" ? "narrator" : t.character_id;
      const previous = voiceBindings.find(b => targetKey(b.target) === targetKey(args.target));
      const next = { target: args.target, revision: (previous?.revision ?? 0) + 1, voice: args.edit.type === "unbind" ? null : args.edit.voice, validity: "valid", origin: { origin: "manual" } };
      if (args.edit.type==="bind_versions") {
        const set=getReferenceSet(args.edit.voice.id);
        if (args.edit.expected!==set.revision || window.fixture.staleVersion) throw "conflict";
        next.cloneRoute={backend:args.edit.backend,model:args.edit.model,revision:"fixture",fingerprint:set.anchor,versions:{revision:set.revision,default_version:set.default_version,mappings:args.edit.emotions?structuredClone(set.mappings):[]}};
      } else next.cloneRoute = args.edit.type === "bind_clone" ? { backend: args.edit.backend, model: args.edit.model, revision: "fixture", fingerprint: "a".repeat(64) } : undefined;
      if (previous) Object.assign(previous, next); else voiceBindings.push(next);
      if (args.target.kind === "narrator") {
        window.fixture.narratorBinding = next;
        if (params.has("persistBindings")) sessionStorage.setItem("fixture-project-bindings",JSON.stringify(voiceBindings));
      }
      // The host advances the binding revision, leaving the project structure unchanged.
      window.fixture.bindingWrites++;
      const receipt = { version: 1, project_id: args.projectId, revision: next.revision, result_id: null };
      bindingReceipts.set(args.commandId, receipt);
      if (window.fixture.failBindingReadAfterWrite) window.fixture.failBindingRead = true;
      if (window.fixture.loseBindingReply) { window.fixture.loseBindingReply = false; throw new Error("binding reply lost"); }
      return receipt;
      };
      if (window.fixture.delayBinding) { window.fixture.delayBinding = false; return new Promise((resolve, reject) => { window.fixture.releaseBinding = () => { try { resolve(commit()); } catch (error) { reject(error); } }; }); }
      return commit();
    }
    if (command === "local_project_import") {
      if (importReceipts.has(args.request.commandId)) return structuredClone(importReceipts.get(args.request.commandId));
      if (window.fixture.failImportSelection && window.fixture.failImportSelection === args.request.selectionId) throw window.fixture.failImportCode || "read_failed";
      const index = created.sources.length;
      const sourceId = index === 0 ? "source" : `source-${index}`;
      created.sources.push({ id: sourceId, filename: "公开样本.txt", sha256: "a".repeat(64), bytes: 100 });
      created.chapters.push({ id: `chapter-${index}`, sourceId, title: "第一章 山雨", heading: 0, start: 0, end: 100, volumeId: null, predecessorIds: [] });
      created.revision++;
      persistCreated();
      const receipt = { version: 1, projectId: created.id, revision: created.revision, resultId: null };
      importReceipts.set(args.request.commandId, receipt);
      if (window.fixture.loseImportReceipt === args.request.selectionId) { window.fixture.loseImportReceipt = null; throw window.fixture.loseImportError || new Error("response lost"); }
      return receipt;
    }
    if (params.has("audio")) { const result = audioMock(command, args, entries); if (result.handled) return result.value; }
    if (params.has("analysis") && command === "local_project_edit" && window.fixture.delayStructure) {
      window.fixture.delayStructure = false;
      return new Promise((resolve, reject) => { window.fixture.releaseStructure = () => { try { resolve(analysisMock(command, args).value); } catch (error) { reject(error); } }; });
    }
    if (params.has("analysis") && command === "split_adopt" && window.fixture.delaySplit) {
      window.fixture.delaySplit = false;
      return new Promise((resolve, reject) => { window.fixture.releaseSplit = () => { try { resolve(analysisMock(command, args).value); } catch (error) { reject(error); } }; });
    }
    if (params.has("batchCrossProject") && command === "local_project_snapshot" && args.id === "fixture-other") {
      return { ...structuredClone(analysisProject), id: args.id, title: "另一册连播" };
    }
    if (params.has("batchCrossProject") && command === "local_project_list") {
      return [["fixture-project", "山海之间"], ["fixture-other", "另一册连播"]].map(([id, title]) => ({ id, title, description: "", revision: 1, sourceCount: 1, chapterCount: analysisProject.chapters.length }));
    }
    if (params.has("analysis")) { const result = analysisMock(command, args); if (result.handled) return result.value; }
    if (command === "local_project_chapter_cleanup") return { revision: readerFixture?.project.revision ?? 1, candidates: [], duplicateNumbers: [], excluded: [] };
    if (command === "local_project_list") { if (params.has("guideLoading")) return new Promise(() => {}); if (params.has("projectListFailure")) throw "read_failed"; if (params.has("empty")) return []; if (params.has("manyProjects")) return ["山海之间", "雨夜航班", "松林信使", "北境霜河", "南屏晚钟", "远山淡影"].map((title, index) => ({ id: `fixture-project-${index}`, title, description: "", revision: 1, sourceCount: 1, chapterCount: 3 + index * 7 })); return [{ id: "fixture-project", title: "山海之间", description: "", revision: 1, sourceCount: params.has("unfinishedProject") ? 0 : 1, chapterCount: params.has("unfinishedProject") ? 0 : 12 }]; }
    if (command === "app_state_snapshot") {
      return {
        bookmark,
        bookmarks: {},
        onboardingCompleted: params.has("onboardingCompleted") || readFixtureOnboarding(),
        ...telemetrySnapshot(),
      };
    }
    if (command === "listening_library") {
      if (params.has("libraryFailure") && !window.fixture.libraryRecovered) throw "read_failed";
      const ready = params.has("batchProgress") ? (window.fixture.batchCurrentChapter ?? 1) : 0;
      return window.fixture.listeningLibrary ?? {ahead:0,playable:Array.from({length:ready},(_,i)=>`chapter-${i}`),history:[]};
    }
    if (command === "listening_ahead") return window.fixture.listeningLibrary?.ahead ?? 0;
    if (command === "listening_change") {
      const library=window.fixture.listeningLibrary ??= {ahead:0,playable:[],history:[]};
      const { kind, chapterId, count } = args.change;
      if (kind === "ahead") library.ahead=count;
      else {
        library.history=library.history.filter(entry=>entry.chapterId!==chapterId);
        if(kind==="finish")library.history.push({chapterId,finished:true,bookmark:null});
      }
      return null;
    }
    if(command==="listening_storage_preview") return {previewId:"preview",totalBytes:4096,selectedBytes:1024,versions:1,chapters:[{title:"第1章",chapterId:"chapter-0"}],unavailable:0,busy:false};
    if(command==="listening_storage_clean") {window.fixture.cleaned=args.previewId;return 0;}
    if (command === "save_listening_bookmark") { bookmark = args.bookmark; return null; }
    if (command === "app_state_complete_onboarding") {
      if(window.fixture.failCompletion) throw new Error("write failed");
      writeFixtureOnboarding();
      telemetry = { ...telemetry, prompted: true };
      return {
        bookmark,
        bookmarks: {},
        onboardingCompleted: true,
        ...telemetrySnapshot(),
      };
    }
    if (command === "app_state_reset_onboarding") {
      clearFixtureOnboarding();
      return {
        bookmark,
        bookmarks: {},
        onboardingCompleted: false,
        ...telemetrySnapshot(),
      };
    }
    if (command === "app_state_set_telemetry") {
      const analyticsEnabled = Boolean(args.analyticsEnabled);
      const errorReportingEnabled = Boolean(args.errorReportingEnabled);
      telemetry = {
        ...telemetry,
        analyticsEnabled,
        errorReportingEnabled,
        prompted: true,
        installId:
          telemetry.installId ??
          (analyticsEnabled || errorReportingEnabled ? "inst_fixture_0001" : null),
      };
      return {
        bookmark,
        bookmarks: {},
        onboardingCompleted: params.has("onboardingCompleted") || readFixtureOnboarding(),
        ...telemetrySnapshot(),
      };
    }
    if (command === "app_state_set_internal_install") {
      if (!params.has("internalForced")) telemetry.internalInstall = args.internalInstall;
      return telemetrySnapshot();
    }
    if (command === "probe_download_strategy") {
      const offline = params.has("offlineSources");
      const throttled = params.has("throttledMirror");
      const preferNet = params.has("preferNet");
      const report = {
        sources: [
          { id: "official", endpoint: "https://huggingface.co", reachable: !offline, rateLimited: false, latencyMs: offline ? null : 180 },
          { id: "mirror", endpoint: "https://hf-mirror.com", reachable: !offline, rateLimited: throttled, latencyMs: offline ? null : 42 },
          { id: "mirror_net", endpoint: "https://hf-mirror.net", reachable: !offline, rateLimited: false, latencyMs: offline ? null : preferNet ? 25 : 220, sampleVerified: offline ? undefined : true },
        ],
        recommendedEndpoint: offline ? null : preferNet ? "https://hf-mirror.net" : throttled ? "https://huggingface.co" : "https://hf-mirror.com",
      };
      const {kind,mirror,endpoint} = args.strategy;
      if (kind==="auto") return report;
      if (kind==="custom" || mirror==="beta") return {recommendedEndpoint:null,sources:[{ id:"custom",endpoint:endpoint ?? "https://beta.hf-mirror.com",reachable:!offline,rateLimited:false,sampleVerified:endpoint==="https://example.org",latencyMs:86 }]};
      const id=kind==="official"?"official":mirror==="net"?"mirror_net":"mirror";
      return {recommendedEndpoint:null,sources:report.sources.filter(source=>source.id===id)};
    }
    if (command === "setup_preflight") {
      const tier = params.get("tier") ?? "standard";
      const isUltra = tier === "ultra";
      const isHigh = tier === "high";
      const deviceProfile = isUltra
        ? {
            chipName: "Apple M4 Pro",
            accelerator: "Metal",
            tier: "ultra",
            totalRamGb: 24,
            availableRamGb: 18.4,
            gpuVramGb: null,
          }
        : isHigh
          ? {
              chipName: "NVIDIA GeForce RTX 5060",
              accelerator: "Cuda",
              tier: "high",
              totalRamGb: 16,
              availableRamGb: 10.2,
              gpuVramGb: 8,
            }
          : {
              chipName: "Apple M2",
              accelerator: "Metal",
              tier,
              totalRamGb: 16,
              availableRamGb: 7.2,
              gpuVramGb: null,
            };
      return {
        os: isHigh ? "windows" : "macos",
        arch: isHigh ? "x86_64" : "aarch64",
        metalSupported: !isHigh,
        deviceProfile,
        cacheDir: engineSettings.cache_dir ?? "/synthetic/cache",
        diskFreeGb: 120.5,
      };
    }
    if (command === "local_project_delete") { if (window.fixture.blockBookDeletion) throw "busy"; createdBooks.delete(args.id); if (created?.id === args.id) created = null; return null; }
    if (command === "local_project_create") { created = { id: createdBooks.size ? `created-project-${createdBooks.size + 1}` : "created-project", title: args.title, description: args.description, revision: 1, sources: [], chapters: [], volumes: [], corrections: [], rules: [], issues: [], canUndo: false }; createdBooks.set(created.id, created); persistCreated(); return structuredClone(created); }
    if (command === "local_project_snapshot" && createdBooks.has(args.id)) {
      if (window.fixture.failImportRefresh) {
        window.fixture.failImportRefresh = false;
        throw "read_failed";
      }
      return structuredClone(createdBooks.get(args.id));
    }
    if (command === "local_project_snapshot" && created?.id === args.id) return structuredClone(created);
    if (command === "local_source_select") {
      if (window.fixture.failSelect) throw "read_failed";
      if (window.fixture.selectedFiles) return structuredClone(window.fixture.selectedFiles);
      return window.fixture.selectionResult === "file" ? [{ id: "selected-source", filename: "公开样本.txt", encoding: "utf-8", bytes: 100, samples: ["第一章 山雨", "第二章 来客", "第三章 归途"] }] : [];
    }
    if (command === "local_source_accept") {
      if (window.fixture.failAccept) throw "invalid_format";
      if (args.paths.some((path: string) => !path.endsWith(".txt"))) throw "invalid_format";
      return args.paths.map((path: string, index: number) => ({ id: `dropped-source-${index}`, filename: path.split("/").pop() || "拖放文件.txt", encoding: "utf-8", bytes: 100, samples: ["第一章 山雨", "第二章 来客", "第三章 归途"] }));
    }
    if (command === "local_source_release") { if (window.fixture.failRelease) throw "read_failed"; return null; }
    if (command === "local_source_preview") {
      if (window.fixture.failPreviewSelection === args.selectionId) throw "invalid_encoding";
      const selected = window.fixture.selectedFiles?.find(file => file.id === args.selectionId);
      if (!selected) throw "not_found";
      return { ...selected, encoding: args.encoding };
    }
    if (command === "official_voice_catalog") {
      if (!params.has("officialFixture")) return null;
      const voice = (id, name, installed, local_id = null) => ({ id, name, group: "narrator", description: "沉稳", terms: "仅供本地测试", attribution: "测试录音", models: params.has("jointPreparation") ? ["voxcpm/2b-q8_0"] : ["Qwen Base"], preview_model: params.has("jointPreparation") ? "voxcpm/2b-q8_0" : "Qwen Base", bytes: 64000, installed, local_id });
      if (params.has("voiceEdition")) {
        const voices = Array.from({ length: 22 }, (_, index) => ({
          ...voice("test-"+index, "配音 "+(index+1), false),
          terms: "仅限非商业用途。允许公开分发、试听、参考克隆与合成，须署名 TaleTwill 并标明 AI 合成。禁止冒充他人、诈骗或传播虚假信息。",
          attribution: "TaleTwill",
          models: ["qwen/1.7b-base", "voxcpm/2b-q8_0"],
          preview_model: "qwen/1.7b-base",
        }));
        return { release: "fixture", voices };
      }
      const voices = [voice("narrator-01","山风",!!window.fixture.officialImported, window.fixture.officialImported ? "fixture-voice" : null),voice("narrator-02","海潮",!!(window.fixture.officialImported && params.has("fullOfficial")), window.fixture.officialImported && params.has("fullOfficial") ? "fixture-voice-2" : null),voice("narrator-03","晚钟",true,"fixture-official")];
      if(params.has("traits")) voices[0].analysis={gender_checked:true,age_checked:true,hz:115,gender:null,span:13,balance:-12,band:null};
      if (params.has("mixedTerms")) voices[1].attribution = "第二来源";
      return {release: "fixture", voices};
    }
    if (command === "cancel_official_voice_download") {
      window.fixture.cancelOfficial?.(args.request);
      return null;
    }
    if (command === "official_voice_packages") {
      if (params.has("offlineOfficial") && !window.fixture.downloadFailed) {
        window.fixture.downloadFailed = true;
        throw "official_io";
      }
      const packages = args.ids.length;
      const total = packages * 64000;
      args.progress.onmessage({ stage: "retrieving", index: 1, packages, bytes: 0, total });
      const finish = () => {
        args.progress.onmessage({ stage: "retrieving", index: packages, packages, bytes: total, total });
        args.progress.onmessage({ stage: "verifying", checked: 0, packages });
        args.progress.onmessage({ stage: "verifying", checked: packages, packages });
        window.fixture.officialSelection = args.ids;
        return {id:7,files:args.ids.map((id,index) => ({index,name:id+".voice"}))};
      };
      if (params.has("streamOfficial")) {
        window.fixture.officialChannels ??= [];
        window.fixture.officialChannels.push(args.progress);
        return new Promise((resolve, reject) => {
          window.fixture.finishOfficial = resolve;
          window.fixture.cancelOfficial = id => {
            if (id === args.request) {
              if (params.has("cachedOfficial")) resolve();
              else reject("official_cancelled");
            }
          };
        }).then(finish);
      }
      if (params.has("holdOfficial") && !window.fixture.cancelOfficial) {
        return new Promise((_, reject) => {
          window.fixture.cancelOfficial = id => { if (id === args.request) reject("official_cancelled"); };
        });
      }
      return finish();
    }
    if (command === "official_voice_preview") return "synthetic-voice-reference";
    if (command === "dismiss_voice_transfer") { if (voiceInspection?.id === args.id) voiceInspection = null; if (voiceImport?.id === args.id) voiceImport = null; return null; }
    if ((params.has("voiceInspect") || params.has("voiceImportForm")) && command === "select_voice_packages") return { id: 7, files: [{ index: 0, name: "好.voice" }, { index: 1, name: "坏.voice" }, { index: 2, name: "另一坏.voice" }] };
    if (params.has("voiceImportForm") && command === "inspect_voice_packages") {
      const voice = (id, name, description) => ({ id, name, description, transcript: "公开参考文本", origin: { kind: "imported" }, created_at: null, imported_at: null, bytes: 32000, duration: 1 });
      voiceInspection = { id: 11, sequence: 1, kind: "Inspect", state: "Completed", stage: "Completed", completed: 3, total: 3, bytes: 0, items: [], filename: null, error: null, preview: { id: 11, entries: [{ index: 0, voice: voice("a", "山风", null), existing_voice: null, existing_id: null, sources: [0], conflicts: ["IdentityConflict"] }, { index: 1, voice: voice("b", "海潮", "低沉"), existing_voice: null, existing_id: null, sources: [1], conflicts: [] }] } };
      const localTerms = params.get("localTerms");
      for (const entry of voiceInspection.preview.entries) {
        if (localTerms === "all") {
          entry.conflicts = [];
          entry.voice.description = "清晰";
        }
        entry.official_terms = localTerms === "all" || (localTerms === "mixed" && entry.index === 1)
          ? { attribution: "测试录音", terms: "仅限离线测试" }
          : null;
      }
      if (window.fixture.officialSelection) {
        const entries = window.fixture.officialSelection.map((id,index) => ({
          index,voice:voice(id,id.endsWith("01") ? "山风" : "海潮","沉稳"),existing_voice:null,existing_id:null,sources:[index],conflicts:[]
        }));
        voiceInspection = {...voiceInspection,total:entries.length,completed:entries.length,preview:{id:11,entries}};
      }
      return 11;
    }
    if (params.has("voiceImportForm") && command === "import_voice_entries") {
      const full = params.has("fullOfficial");
      if (params.has("partialOfficial") || full) {
        // 与宿主一致：导入是独立于检查的任务，任一项失败则任务为 Failed；提交后检查记录不再带预览。
        window.fixture.officialImported = true;
        voiceInspection = {...voiceInspection,preview:null};
        voiceImport = {id:12,sequence:1,kind:"Import",state:full?"Completed":"Failed",stage:"Completed",completed:2,total:2,bytes:128000,preview:null,error:null,filename:null,items:[
          {entry:0,name:"山风",status:"Imported",local_id:"local-01",files:["narrator-01.voice"],error:null},
          full
            ? {entry:1,name:"海潮",status:"Imported",local_id:"local-02",files:["narrator-02.voice"],error:null}
            : {entry:1,name:"海潮",status:"Failed",local_id:null,files:["narrator-02.voice"],error:{code:"Unavailable",input_index:null}},
        ]};
        return 12;
      }
      if (params.has("rejectVoiceImport") && !window.fixture.voiceImportRejected) {
        window.fixture.voiceImportRejected = true;
        throw { code: "Busy", input_index: null };
      }
      if (params.has("loseVoiceImport") && !window.fixture.voiceImportLost) {
        window.fixture.voiceImportLost = true;
        voiceInspection = { ...voiceInspection, sequence: 2, preview: null };
        throw { code: "Unavailable", input_index: null };
      }
      return 12;
    }
    if (params.has("voiceInspect") && command === "inspect_voice_packages") {
      const legacy = args.indices.includes(1);
      voiceInspection = { id: ++voiceInspectionId, sequence: 1, kind: "Inspect", state: "Failed", stage: "Completed", completed: 0, total: args.indices.length, bytes: 0, preview: null, items: [], filename: null, error: { code: legacy ? "UnsupportedFormat" : "InvalidPackage", input_index: args.indices.indexOf(legacy ? 1 : 2) } };
      return voiceInspection.id;
    }
    if ((params.has("voiceInspect") || params.has("voiceImportForm")) && command === "release_voice_selection") return null;
    if (command === "local_project_snapshot" && args.id === "fixture-project") {
      const size = params.has("veryLargeDirectory") ? 10000 : params.has("largeDirectory") ? 2335 : 12;
      const snapshot = { id: "fixture-project", title: "山海之间", description: "", revision: 1, sources: [{ id: "source", filename: "山海之间.txt", sha256: "a".repeat(64), bytes: params.has("veryLargeDirectory") ? 1000000 : 2400 }], chapters: Array.from({ length: size }, (_, i) => ({ id: `chapter-${i}`, sourceId: "source", title: `第 ${i + 1} 章 山海之间的来客与归途`, heading: i * 10, start: i * 100, end: (i + 1) * 100, volumeId: null, predecessorIds: [] })), volumes: [], rules: [], corrections: [], issues: [], canUndo: true,
        // Mirror LocalProjectSnapshot for the numbered headings above.
        chapterNumbers: Object.fromEntries(Array.from({length:size}, (_, i) => [`chapter-${i}`, i+1])),
      };
      if (params.has("grouped")) {
        const perVolume = params.has("veryLargeDirectory") ? 1000 : 500;
        snapshot.volumes = Array.from({ length: params.has("veryLargeDirectory") ? 10 : 5 }, (_, i) => ({ id: `volume-${i}`, sourceId: "source", title: `第 ${i + 1} 卷 山海之间`, line: i * perVolume * 10, manual: false }));
        snapshot.chapters = snapshot.chapters.map((chapter, i) => ({ ...chapter, volumeId: `volume-${Math.floor(i / perVolume)}` }));
        snapshot.issues = Array.from({ length: params.has("veryLargeDirectory") ? 50 : 6 }, (_, i) => ({ sourceId: "source", line: i * 100 + 1, kind: "numbering_gap" }));
      }
      return snapshot;
    }
    if (command === "local_project_text") {
      const total = params.has("veryLargeDirectory") ? 100000 : params.has("largeDirectory") ? 23350 : 120;
      const count = Math.min(args.count, Math.max(0,total-args.line));
      return { sourceId: args.sourceId, sha256: "a".repeat(64), lines: Array.from({ length: count }, (_, i) => ({ line: args.line + i, start: (args.line+i)*10, end:(args.line+i+1)*10, text: params.has("whitespace") && (args.line+i)%10 >= 3 && (args.line+i)%10 <= 7 ? "　\t \r\n" : (args.line+i) % 10 === 0 ? "第一章 山雨" : "山风穿过长街，远处的灯火渐渐亮了起来。" })), nextLine: args.line+count<total?args.line+count:null };
    }
    if (command === "chapter_analysis_snapshot") { const n=Number(args.chapterId.replace("chapter-","")); return {binding:{projectId:"fixture-project",chapterId:args.chapterId,sourceId:"source",sha256:"a".repeat(64),start:n*100,end:(n+1)*100},revision:0,humanRevision:0,versionId:null,stale:false,segmentCount:0,unreviewedCount:0,candidateIds:[],canUndo:false}; }
    if (command === "chapter_analysis_characters" && params.has("cloneRole") && !window.fixture.removeCloneRole)
      return [{ id: "role-1", projectId: args.projectId, displayName: "林苒", status: "confirmed", revision: 1, evidence: [], origin: {projectId:args.projectId,chapterId:"chapter-0",sourceId:"source"} }];
    if (["chapter_analysis_characters","chapter_analysis_directory"].includes(command)) return [];
    if (command === "chapter_analysis_issues") return {issues:[],next:null};
    if (command === "chapter_audio_next") return null;
    if (command === "listening_batch_edit") {
      const f=window.fixture;
      (f.queueEdits??=[]).push(args.edit);
      return commands.listeningBatchStatus(args.projectId,args.batchId).then(batch=>{
        if (!batch) throw "not_found";
        return batch;
      });
    }
    if (command === "listening_batch_start") {
      const f = window.fixture;
      const { projectId, firstChapterId: chapterId, requestId: id, target } = args.request;
      if (f.singleBatch?.id === id) return structuredClone(f.singleBatch);
      if (f.failStart) throw f.failStart;
      if (target.kind === "prepare_range") {
        return commands.localProjectSnapshot(projectId).then(book=>{
        const at=book.chapters.findIndex(item=>item.id===chapterId);
        const chapters=book.chapters.slice(at,at+target.count).map((item,i)=>({chapterId:item.id,title:item.title,stage:i===0?"generating":"queued",runId:null,error:null}));
        f.singleBatch={id,projectId,mode:"narrator",status:"running",total:chapters.length,ready:0,failed:0,chapters,analysisJobs:{}};
        f.notifyBatchChange(id,projectId);
        return structuredClone(f.singleBatch);
        });
      }
      if (target.kind !== "multi_role_chapter") throw "invalid_data";
      const key = "fixture-book-audio-" + projectId;
      const prefs = JSON.parse(sessionStorage.getItem(key) || '{"autoStyle":true,"mode":null,"device":null,"voice":null}');
      if (!f.failListeningSettings) {
        prefs.mode = "multi_role";
        sessionStorage.setItem(key, JSON.stringify(prefs));
        void events.bookAudioChanged.emit(projectId);
      }
      const item = { chapterId, title: "山雨", stage: "checking", runId: null, error: null };
      const batch = f.singleBatch = { id, projectId, mode:"multi_role", settingsSaveFailed:!!f.failListeningSettings, total:1, ready:0, failed:0, status:"running", chapters:[item], analysisJobs:{} };
      f.checkpointListening = (stage, error = null) => {
        if (stage === "waiting_for_audio" || stage === "generating") {
          f.generationBlockers = (f.generationBlockers ?? []).filter(row => row.kind !== "missing_binding");
        }
        if (stage === "generating" && params.has("audio") && !item.runId) {
          const response = audioMock("chapter_audio_start", {
            projectId, chapterId, input:{ mode:"multi_role", device:prefs.device },
            request: {kind:"fresh", inherit_from:null},
          }, entries);
          item.runId = response.value.run.id;
        }
        Object.assign(item, {stage, error});
        batch.ready = ["completed", "reused"].includes(stage) ? 1 : 0;
        batch.failed = stage === "failed" ? 1 : 0;
        batch.status = batch.ready || batch.failed ? "finished" : "running";
        f.notifyBatchChange(id, projectId);
      };
      f.notifyListeningBatch(id, projectId);
      if (!params.has("holdListening")) f.checkpointListening("generating");
      if (f.dropListeningReceipt) throw "transport";
      return structuredClone(batch);
    }
    if (command === "listening_batch_resume" && window.fixture.singleBatch?.id === args.batchId) {
      window.fixture.checkpointListening("analyzing");
      return structuredClone(window.fixture.singleBatch);
    }
    if (command === "listening_batch_stop" && window.fixture.singleBatch?.id === args.batchId) {
      const f = window.fixture;
      f.singleBatch.status = "stopped";
      if (f.audio) audioMock("chapter_audio_cancel", {runId:f.audio.run.id}, entries);
      f.notifyBatchChange(args.batchId);
      return null;
    }
    if (command === "listening_batch_status") {
      const f = window.fixture;
      if (f.failListeningRead) throw "read_failed";
      if (f.singleBatch?.projectId === args.projectId && (!args.batchId || f.singleBatch.id === args.batchId)) {
        const batch = structuredClone(f.singleBatch);
        if (f.audio?.run.id === batch.chapters[0].runId && batch.status === "running" &&
          ["succeeded", "failed", "cancelled", "interrupted"].includes(f.audio.run.status)) {
          batch.ready = Number(f.audio.run.status === "succeeded");
          batch.status = f.audio.run.status === "cancelled" ? "stopped" : "finished";
          batch.chapters[0].stage = batch.ready ? "completed" : "failed";
        }
        return batch;
      }
      if (!params.has("batchProgress") && !params.has("batchAnalysis")) return null;
      const analysis = params.has("batchAnalysis");
      if (params.has("batchCrossProject") && args.projectId !== (window.fixture.batchProjectId ?? "fixture-project")) return null;
      const id = window.fixture.listeningBatchId ?? (params.has("batchFromAssistant") ? null : "batch");
      if (!id || (args.batchId && args.batchId !== id)) return null;
      const current = window.fixture.batchCurrentChapter ?? 1;
      return {
        id, projectId: args.projectId, mode: analysis ? "multi_role" : "narrator",
        status: window.fixture.batchStatus ?? "running", total: 3, ready: current, failed: 0,
        analysisJobs: analysis ? Object.fromEntries(Array.from({ length: current }, (_, i) => [
          `chapter-${i + 1}`,
          { id: `batch-analysis-${i + 1}`, status: window.fixture.batchAnalysisStatus ?? "running" },
        ])) : {},
        chapters: Array.from({ length: 3 }, (_, index) => ({
          chapterId: `chapter-${index}`, title: `第 ${index + 1} 章 山海之间的来客与归途`,
          stage: index < current ? "reused" : index === current ? (window.fixture.batchChapterStage ?? (analysis ? "analyzing" : "generating")) : "queued",
          runId: null, error: null,
        })),
      };
    }
    if (command === "chapter_audio_status" || command === "chapter_audio_active") return null;
    if (command === "chapter_audio_versions") return [];
    if (command === "chapter_audio_recent_tasks") return [];
    if (command === "chapter_audio_check") return { ready: true, blockers: [], plan: null };
    if (command === "chapter_narration_styles") {
      if (window.fixture.failStyleRead) throw "read_failed";
      return readNarrationStyles(args.projectId, args.chapterId);
    }
    if (command === "set_chapter_narration_style") {
      if (window.fixture.failStyleSave) throw "write_failed";
      const overrides = writeNarrationStyle(args.projectId, args.chapterId, args.range, args.cue ?? null);
      const report = {
        overrides,
        redo: "no_adopted_audio",
        runId: null,
        redoUnits: 0,
        unsupportedVoices: window.fixture.unsupportedStyleVoices ?? [],
      };
      if (window.fixture.styleSaveDelayMs) {
        return new Promise((resolve) => setTimeout(() => resolve(report), window.fixture.styleSaveDelayMs));
      }
      return report;
    }
    if (command === "agent_remember_model") return null;
    if (command === "agent_sessions") return { sessions: [], before: null };
    if (command === "desktop_platform") return params.get("platform") === "windows" ? "windows" : "macos";
    if (command === "plugin:opener|open_url") return null;
    if (command === "component_cache") {
      if (args.clear) window.fixture.cachedComponent = null;
      const cache = window.fixture.cachedComponent === undefined && params.has("gpuCache")
        ? { kind: "rocm", bytes: 975145761, status: params.get("gpuCache") }
        : window.fixture.cachedComponent;
      return cache ? [cache] : [];
    }
    if (command === "component_progress") {
      if (args.cancel) window.fixture.cancelComponent?.(args.pause);
      return window.fixture.componentProgress ?? null;
    }
    if (command === "manage_component") {
      if (window.fixture.componentError) {
        if (window.fixture.componentError === "probe") {
          window.fixture.cachedComponent = {kind: args.kind, bytes: 975145761, status: "probe"};
        }
        throw window.fixture.componentError;
      }
      if (params.has("slow")) {
        window.fixture.componentProgress = {
          kind: args.kind,
          phase: { kind: "download", part: { kind: "program" }, received: 1200000, total: 48826449 },
          bytes_per_second: 2500000,
          cancellable: true,
        };
        return new Promise((_, reject) => {
          window.fixture.cancelComponent = (pause) => {
            const status = pause ? "paused" : "cancelled";
            window.fixture.cachedComponent = {kind: args.kind, bytes: 1200000, status};
            window.fixture.componentProgress = null;
            reject(status);
          };
        });
      }
      window.fixture.cachedComponent = null;
      window.fixture.componentInstalled = !args.remove;
      if (args.kind === "rocm")
        window.fixture.rocmStatus = args.remove ? "unsupported" : "enabled";
      else
        window.fixture.cudaStatus =
          args.remove && args.kind === "cuda"
            ? { kind: "runtime_missing" }
            : {
                kind: "ready",
                cudnn:
                  args.kind === "cudnn" && !args.remove ? "ready" : "missing",
              };
      return null;
    }
    if (command === "inference_acceleration") {
      const mode = params.get("cuda") ?? "unsupported";
      const cuda =
        window.fixture.cudaStatus ??
        (mode === "ready" ? { kind: "ready", cudnn: "ready" } : { kind: mode });
      if (cuda === "read_error") throw "read_failed";
      const rocm =
        window.fixture.rocmStatus ?? params.get("rocm") ?? "unsupported";
      const vulkan = window.fixture.vulkanStatus ?? params.get("vk") ?? "passed";
      const available = [
        cuda.kind === "ready" && "Cuda",
        rocm === "enabled" && "Rocm",
        vulkan === "passed" && "Vulkan",
        "Cpu",
      ].filter(Boolean);
      if (args.action.kind === "set")
        sessionStorage.setItem("fixtureDevice", args.action.device ?? "");
      const preference = sessionStorage.getItem("fixtureDevice") || null;
      const components = params.has("rocm")
        ? [
            {
              kind: "rocm",
              uncertain: params.has("uncertain"),
              state: params.has("outdated") && window.fixture.componentInstalled == null
                ? "update"
                : rocm === "enabled" ? "ready" : window.fixture.componentInstalled ? "repair" : "missing",
              system: false,
              worker_bytes: 42000000,
              bytes: 1440000000,
            },
          ]
        : params.get("platform") === "windows" && params.has("cuda")
          ? [
              {
                kind: "cuda",
                state: cuda.kind === "ready" ? "ready" : "missing",
                system: cuda.kind === "ready",
                worker_bytes: 48826449,
                bytes: 828000000,
              },
              ...(cuda.kind === "ready"
                ? [
                    {
                      kind: "cudnn",
                      state: cuda.cudnn === "ready" ? "ready" : "missing",
                      system: false,
                      worker_bytes: 42000000,
                      bytes: 350000000,
                    },
                  ]
                : []),
            ]
          : [];
      return {
        components: params.get("platform") === "windows" ? components : null,
        cuda,
        rocm,
        vulkan,
        metal: "unsupported",
        available,
        preference,
        selected: preference
          ? available.includes(preference)
            ? preference
            : "Cpu"
          : available[0],
      };
    }
    if (command === "plugin:event|listen") return 1;
    if (command === "plugin:event|unlisten") return null;
    if (command === "plugin:window|is_focused") return true;
    if (["plugin:window|is_maximized", "plugin:window|is_fullscreen"].includes(command)) return false;
    if (command === "subscribe_model_resources") {
      if (params.has("guideLoading")) return new Promise(() => {});
      if (window.fixture.failModelRead) throw "read_failed";
      const id = ++subscriptionId;
      window.fixture.modelChannel = args.onEvent;
      const catalog = () => {
        const resources = includeEmotion ? [...entries, emotion] : [...entries];
        if (params.has("dialogueModel")) resources.push(dialogue);
        if (params.has("prosodyModel")) resources.push({
          ...emotion, purpose: "prosody", backend: "wetts", model: "baker-bert", name: "WeTTS Baker",
          resource: { Missing: { missing_bytes: 430644758 } },
        });
        if (params.has("ecapa")) {
          resources.unshift(
            { ...emotion, purpose:"voice_analysis", backend: "voice-analysis", model: "speaker-ecapa", name: "ECAPA-TDNN", resource: "Ready" },
            { ...emotion, purpose:"voice_analysis", backend: "voice-analysis", model: "speaker-centers", name: "AISHELL-3",
              resource: params.has("encoderOnly") ? { Missing: { missing_bytes: 50964 } } : "Ready" },
          );
        }
        if(params.has("traits"))resources.unshift(...["Age","Gender"].map((label)=>({...emotion,purpose:"voice_analysis",backend:"voice-analysis",model:"speaker-"+label.toLowerCase(),name:"Speaker "+label,resource:readyTraits.has(label) ? "Ready" : { Missing: { missing_bytes: 3000 } }})));
        resources.unshift(...asrModels);
        const updates = latestEmotionUpdate ? [latestEmotionUpdate] : [];
        for (const {id, name, devices, resource, ready, missing_bytes, technical_spec, ...design} of engines) {
          resources.push({
            ...emotion, purpose: "design", backend: "design", model: id, name, technical_spec,
            available_devices: devices, compiled_devices: devices, resource, design,
          });
        }
        return structuredClone({ type: "snapshot", entries: resources, updates });
      };
      window.fixture.publishCatalog = () => args.onEvent.onmessage(catalog());
      const snapshot = catalog();
      if (window.fixture.delayNextModelRead || params.has("holdCatalog")) {
        window.fixture.delayNextModelRead = false;
        return new Promise((resolve, reject) => {
          window.fixture.releaseModelRead = (failed = false) => {
            if (failed) return reject("read_failed");
            args.onEvent.onmessage(snapshot);
            resolve(id);
          };
        });
      }
      args.onEvent.onmessage(snapshot);
      return id;
    }
    if (command === "unsubscribe_model_resources") return null;
    if (command === "list_models") return entries;
    if (command === "recommend_clone_model") {
      if (params.has("cloneUnavailable")) return null;
      if (params.has("cloneReadError")) throw "unavailable";
      const choice = entries.find(e => e.capabilities.reference_cloning &&
        e.resource === "Ready" && (!params.has("preferSecond") || e.model === "other"));
      const recommendation = choice ? { backend: choice.backend, model: choice.model } : null;
      if (params.has("delayedClone")) return new Promise((resolve) => {
        window.fixture.releaseCloneRecommendation = () => resolve(recommendation);
      });
      return recommendation;
    }
    if (command === "tts_recommend") {
      const tier = params.get("tier") ?? "standard";
      const deviceProfile =
        tier === "ultra"
          ? {
              chipName: "Apple M4 Pro",
              accelerator: "Metal",
              tier: "ultra",
              totalRamGb: 24,
              availableRamGb: 18.4,
              gpuVramGb: null,
            }
          : tier === "high"
            ? {
                chipName: "NVIDIA GeForce RTX 5060",
                accelerator: "Cuda",
                tier: "high",
                totalRamGb: 16,
                availableRamGb: 10.2,
                gpuVramGb: 8,
              }
            : {
                chipName: "Apple M2",
                accelerator: "Metal",
                tier,
                totalRamGb: 16,
                availableRamGb: 7.2,
                gpuVramGb: null,
              };
      if (params.has("recommendationDiskBlock")) {
        return {
          language: args.language ?? "chinese",
          preference: window.fixture.speechPreference ?? "balanced",
          reason: null,
          deviceProfile,
          readyVoice: null,
          primary: null,
          lighter: null,
          blockers: ["disk"],
        };
      }
      const presets = entries.filter(
        (entry) =>
          entry.purpose === "speech" &&
          entry.capabilities.preset &&
          entry.available_devices.includes(args.device === "metal" ? "Metal" : "Cpu"),
      );
      const expressive =
        (tier === "ultra" || tier === "high")
          ? presets.find((entry) => entry.backend !== "kokoro")
          : undefined;
      const compact = presets.find((entry) => entry.backend === "kokoro") ?? presets[0];
      const primary = expressive ?? compact;
      const lighter =
        expressive && compact && compact !== expressive ? compact : null;
      const ready = primary?.resource === "Ready";
      const primaryDevice =
        tier === "high" ? "Cuda" : tier === "ultra" ? "Metal" : "Cpu";
      return {
        language: args.language ?? "chinese",
        preference: window.fixture.speechPreference ?? "balanced",
        reason: expressive ? "expressive" : primary ? "compact" : null,
        deviceProfile,
        readyVoice:
          ready && primary
            ? {
                kind: "preset",
                backend: primary.backend,
                model: primary.model,
                voice: primary.default_voice,
              }
            : null,
        primary: primary
          ? {
              backend: primary.backend,
              model: primary.model,
              name: primary.name,
              device: primaryDevice,
              ready,
              missingBytes: ready ? 0 : 1000,
            }
          : null,
        lighter: lighter
          ? {
              backend: lighter.backend,
              model: lighter.model,
              name: lighter.name,
              device: "Cpu",
              ready: lighter.resource === "Ready",
              missingBytes: lighter.resource === "Ready" ? 0 : 500,
            }
          : null,
        blockers: [],
      };
    }
    if (command === "speech_model_order" || command === "speech_model_order_save") {
      if (params.has("speechOrderFailure") || window.fixture.failSpeechOrder) throw "read_failed";
      if (command === "speech_model_order_save") {
        if (args.preference) window.fixture.speechPreference = args.preference;
        else {
          if (!Array.isArray(args.order)) throw "invalid_order";
          window.fixture.speechOrder = args.order;
        }
      }
      const saved = window.fixture.speechOrder ?? [];
      const rankOf = (entry) => { const index = saved.findIndex((key) => key.backend === entry.backend && key.model === entry.model); return index < 0 ? Number.MAX_SAFE_INTEGER : index; };
      const narrating = entries.filter((entry) => entry.capabilities.preset && entry.voice_catalog.length > 0).map((entry, position) => {
        const ready = entry.resource === "Ready";
        // 与宿主规则一致：Kokoro 中文模型不适用于「其他语言」的书籍。
        const unsupported = args.language === "other" && entry.backend === "kokoro";
        const blockers = [];
        if (!ready) blockers.push("not_ready");
        if (unsupported) blockers.push("language");
        if (params.has("voiceMemoryLimit") && entry.backend === "voxcpm") blockers.push("memory");
        return { entry, position, rank: rankOf(entry), automatic: blockers.length === 0, blockers, verified: entry.backend !== "qwen3", device: entry.backend === "cosyvoice3" ? null : "Cpu", startupMs: ready ? [2100, 900, 3400][Math.min(position, 2)] : null };
      });
      narrating.sort((a, b) => Number(b.automatic) - Number(a.automatic) || a.rank - b.rank || a.position - b.position);
      const first = narrating.find((row) => row.automatic);
      return { language: args.language ?? "chinese", preference: window.fixture.speechPreference ?? "balanced", reason: first ? (saved.length ? "manual" : "compact") : null, customized: saved.length > 0, defaultVoice: first ? { kind: "preset", backend: first.entry.backend, model: first.entry.model, voice: first.entry.default_voice } : null, rows: narrating.map(({ entry, automatic, blockers, verified, device, startupMs }) => ({ backend: entry.backend, model: entry.model, automatic, blockers, verified, device, startupMs })) };
    }
    if (command === "sentence_break_mode") {
      if (args.mode === null) {
        if (window.fixture.breakReadFailed) throw "read_failed";
        return sessionStorage.getItem("fixture-break-mode") ?? "wetts";
      }
      if (window.fixture.breakSaveFailed) throw "save_failed";
      sessionStorage.setItem("fixture-break-mode",args.mode);
      return args.mode;
    }
    if (command === "transcription_preference") {
      const key = "fixture-transcription-preference";
      if (args.preference === null) {
        if (window.fixture.failTranscriptionRead ?? params.has("transcriptionReadFailure")) throw "read_failed";
        return sessionStorage.getItem(key) ?? "qwen";
      }
      if (args.preference !== "qwen" && args.preference !== "sense_voice") {
        throw "invalid_preference";
      }
      if (window.fixture.failTranscriptionSave) throw "save_failed";
      sessionStorage.setItem(key, args.preference);
      return args.preference;
    }
    if (command === "style_analysis_mode") {
      if (args.mode == null) {
        if (window.fixture.failStyleModeRead ?? params.has("styleModeReadFailure")) throw "read_failed";
        return window.fixture.styleAnalysisMode ?? params.get("styleMode") ?? "prefer_local";
      }
      if (window.fixture.failStyleModeSave) throw "save_failed";
      window.fixture.styleAnalysisMode = args.mode;
      void import("@tauri-apps/api/event").then(({ emit }) =>
        emit("style-analysis-mode-changed", args.mode),
      );
      return args.mode;
    }
    if (command === "list_clone_favorites") return JSON.parse(sessionStorage.getItem("clone-test-favorites") ?? "[]");
    if (command === "reference_set") return structuredClone(getReferenceSet(args.id));
    if (command === "preview_reference_version") return "preview-reference";
    if (command === "export_reference_version") return 130;
    if (command === "prepare_reference_version") {
      const row=getReferenceSet(args.id).versions.find(v=>v.id===args.version);
      const id="review-"+referenceCandidates.length;
      const voice={...libraryVoices.find(v=>v.id===args.id),id,transcript:row.transcript,duration:row.duration,name:row.label};
      referenceCandidates.push({id,voice,audio:"review-"+id,saved_id:null});
      return id;
    }
    if (command === "edit_reference_set") {
      const set=getReferenceSet(args.id);
      if (versionReceipts.has(args.key)) return structuredClone(set);
      if (args.expected!==set.revision || window.fixture.versionConflict) throw "conflict";
      const edit=args.edit;
      const row=set.versions.find(v=>v.id===edit.version);
      switch(edit.type) {
        case "add":{
          const candidate=referenceCandidates.find(v=>v.id===edit.candidate);
          set.versions.push({id:"c".repeat(64),label:edit.label,source:"file",parent:edit.parent,duration:candidate.voice.duration,bytes:32000,created_at:234,transcript:candidate.voice.transcript,confirmed:false,available:true});
          personalMode="off";
          break;
        }
        case "default": set.default_version=row.id; break;
        case "rename": row.label=edit.label; break;
        case "confirm":
          if(!heardReferences.has(edit.candidate)) throw "unheard";
          row.confirmed=true;
          break;
        case "map":
          if(edit.version && !row.confirmed) throw "unheard";
          set.mappings=set.mappings.filter(m=>m.cue!==edit.cue);
          if(edit.version) set.mappings.push({cue:edit.cue,version:row.id});
          break;
        case "delete":
          if(window.fixture.versionReferenced) throw "referenced";
          if(row.id===set.anchor || row.id===set.default_version || set.mappings.some(m=>m.version===row.id)) throw "protected";
          set.versions=set.versions.filter(v=>v.id!==row.id);
          break;
        default: throw "invalid";
      }
      set.revision++;
      versionReceipts.set(args.key,true);
      if (window.fixture.loseVersionReply) {window.fixture.loseVersionReply=false;throw new Error("reply lost");}
      return structuredClone(set);
    }
    if (command === "mark_clone_preview_played") {
      const job=studioJobs.find(item=>item.id===args.job);
      if(job)heardReferences.add(job.request.voice.id);
      return null;
    }
    if (command === "save_clone_favorite") {
      const job = studioJobs.find(entry=>entry.id===args.job);
      if (!job?.audio) throw new Error("unknown job");
      const item={id:job.audio,name:"测试旁白",text:job.request.text,model:job.request.model,device:job.request.device,backend:job.request.backend,bytes:64000};
      const items=JSON.parse(sessionStorage.getItem("clone-test-favorites") ?? "[]");
      sessionStorage.setItem("clone-test-favorites",JSON.stringify([item,...items.filter(row=>row.id!==item.id)]));
      return item;
    }
    if (command === "delete_clone_favorite") {
      const items=JSON.parse(sessionStorage.getItem("clone-test-favorites") ?? "[]");
      sessionStorage.setItem("clone-test-favorites",JSON.stringify(items.filter(row=>row.id!==args.id)));
      return null;
    }
    if (command === "play_clone_favorite") return "favorite-playback";
    if (command === "voice_studio_snapshot") { if (window.fixture.failStudioRead) throw "read_failed"; return { sequence: studioSequence, jobs: structuredClone(studioJobs), candidates: [...structuredClone(referenceCandidates), ...(params.has("inspectors") && candidatePresent ? [{ id: "fixture-candidate", voice: { id: "candidate-voice", name: "山风候选", transcript: "山风穿过松林。", description: "柔和的讲述声", origin: { kind: "imported" }, created_at: null, imported_at: null, bytes: 32000, duration: 1 }, audio: "/synthetic/candidate.wav", saved_id: null }] : [])] }; }
    if (command === "listen_sources") return [["system", "Fixture output"], ["mic:default","Fixture input"]];
    if (command === "listen_snapshot") return null;
    if (command === "isolate_voice_reference") return { audio:"isolated-"+args.audio,duration:4.2,file_name:"Dialogue.wav" };
    if (command === "preview_voice_reference") {
      if(!args.confirmed || !args.transcript.trim()) throw "unconfirmed";
      const id = "preview-"+args.audio;
      referenceCandidates.push({id,voice:{id,name:"试听",transcript:args.transcript,origin:{kind:"imported"},duration:4.2},audio:args.audio,saved_id:null});
      return id;
    }
    if (command === "voice_selection_peaks") return Array.from({length: Math.min(1024,args.end-args.start)},(_,index)=>index%2===0?0.3:0.75);
    if (command === "inspect_voice_clip") return {frames:67200,rate:16000,trim:[1600,65600],suggestions:[[3200,62400]],active_frames:59000,clipped:false,quiet:false,noisy:false,...window.fixture.clipReport};
    if (command === "edit_voice_clip") {
      const serial = window.fixture.calls.filter((call) => call.command === command).length;
      return { audio: "clip-sample-" + serial, duration: (args.edit.end - args.edit.start) / 16000, file_name: serial === 1 ? "Clip.wav" : "Clip-" + serial + ".wav" };
    }
    if(command==="voice_audio_waveform"&&/^(staged-audio|mic-reference|clip-sample)/.test(args.id))return {duration:4.2,peaks:[Array.from({length:256},(_,i)=>0.2+Math.abs(Math.sin(i/11)*0.4+Math.sin(i/3)*0.16))]};
    if (command === "cancel_voice_reference_import") return;
    if (command === "pick_voice_reference_audio") {
      window.fixture.referenceSelections++;
      if (window.fixture.cancelReference) return [];
      const clip = {
        audio: `staged-audio-${window.fixture.referenceSelections}`,
        file_name: `sample-${window.fixture.referenceSelections}.wav`,
        duration: (window.fixture.clipReport?.frames ?? 67200) / 16000,
      };
      if(window.fixture.holdPicker) return new Promise(resolve=>{window.fixture.finishPicker=()=>resolve([{kind:"ready",clip}]);});
      return window.fixture.mixedClips ? [{kind:"failed",file_name:"bad.wav",limit:false},{kind:"ready",clip},{kind:"failed",file_name:"large.wav",limit:true},{kind:"ready",clip:{...clip,audio:"staged-audio-b",file_name:"second.wav"}}] : [{kind:"ready",clip}];
    }
    if (command === "discard_voice_reference_audio") return null;
    if (command === "transcribe_voice_reference_audio") {
      if(window.fixture.delayAsr) return new Promise(resolve=>{window.fixture.completeAsr=()=>resolve({text:"自动识别的参考文本",language:"Chinese"});});
      if (window.fixture.failAsr) throw new Error("asr failed");
      return { text: window.fixture.asrText ?? "自动识别的参考文本", language: "Chinese" };
    }
    if (command === "analyze_voice_reference_audio") {
      return {
        hz: 210,
        span: 9,
        balance: -17,
        gender: readyTraits.has("Gender") ? "female" : null,
        band: readyTraits.has("Age") ? "20s" : null,
        gender_checked: readyTraits.has("Gender"),
        age_checked: readyTraits.has("Age"),
        ecapa_v1: null,
      };
    }
    if (command === "describe_voice_reference_audio") {
      return {
        description: "青年女声（听感约 20–29 岁），中音，语调起伏适中，高频适中。",
        source: "template",
        llm_fallback: false,
      };
    }
    if (params.has("referenceRecovery") && command === "create_voice_reference_candidate") {
      if (referenceReceipts.has(args.key)) return structuredClone(referenceReceipts.get(args.key));
      window.fixture.referenceSelections++;
      const candidate = { id: `reference-${window.fixture.referenceSelections}`, voice: { id: `reference-${window.fixture.referenceSelections}`, name: args.name, transcript: args.transcript, description: args.description ?? null, origin: { kind: "imported" }, created_at: null, imported_at: null, bytes: 32000, duration: params.has("longClone") ? 16 : 1 }, audio: "/synthetic/reference.wav", saved_id: null };
      referenceCandidates.push(candidate);
      referenceReceipts.set(args.key, candidate.id);
      if (window.fixture.failStudioReadAfterReference) window.fixture.failStudioRead = true;
      if (window.fixture.loseReferenceReply) { window.fixture.loseReferenceReply = false; throw new Error("reference reply lost"); }
      return candidate.id;
    }
    if (params.has("voiceCandidateDeletion") && command === "discard_voice_candidate") { candidatePresent = false; return null; }
    if (params.has("voiceAudition") && command === "start_voice_job") {
      if (studioReceipts.has(args.key)) return studioReceipts.get(args.key);
      if (retiredStudioKeys.has(args.key)) throw "request already dismissed";
      const id = ++studioNext;
      const candidateId = params.has("designCandidate") && args.request.kind === "design" ? `design-${id}` : null;
      if (candidateId) referenceCandidates.push({ id: candidateId, voice: { id: candidateId, name: args.request.name, transcript: args.request.text, description: args.request.description, origin: { kind: "designed", engine: "designed" }, created_at: null, imported_at: null, bytes: 32000, duration: 1 }, audio: "/synthetic/candidate.wav", saved_id: null });
      const comparing = args.request.model === "other" && id === 2;
      const queued = params.has("queuedAuditions") || (comparing && params.has("cancelComparison"));
      const failedComparison = comparing && params.has("failComparison") && !queued;
      studioJobs.push({
        id, sequence: ++studioSequence, request: structuredClone(args.request),
        started_at: Math.floor(Date.now()/1000), completed:queued?0:1,total:1,
        report: queued||failedComparison ? null : { wetts:0, fallback:0, rulesOnly:false, classified:0,classificationFailed:0,annotated:0,explicit:0,directed:0,toneSkip:args.request.book?"unsupported":null,loadMs:7,synthMs:300,audioMs:1200 },
        state: failedComparison?"Failed":queued ? (id === 1 ? "Running" : "Queued") : "Succeeded",
        stage: queued ? (id === 1 ? (params.has("roleVoices") ? "preparing_voice" : "generating") : "queued") : "completed",
        error: null, candidate: candidateId,
        audio: queued || failedComparison ? null : params.has("failComparison") ? "comparison-"+id : "synthetic-audition-audio",
      });
      studioReceipts.set(args.key, id); window.fixture.auditionStarts++;
      if (window.fixture.failStudioReadAfterStart) window.fixture.failStudioRead = true;
      if (window.fixture.loseAuditionReply) { window.fixture.loseAuditionReply = false; throw new Error("audition reply lost"); }
      return id;
    }
    if (params.has("designCandidate") && command === "save_voice_candidate") { const candidate = referenceCandidates.find(entry => entry.id === args.id); if (!candidate) throw "unknown candidate"; candidate.saved_id = `saved-${args.id}`; if (candidate.voice.origin.kind==="imported" && !libraryVoices.some(row=>row.id===candidate.saved_id)) libraryVoices.push({...candidate.voice,id:candidate.saved_id}); if (window.fixture.failReadAfterCandidate) window.fixture.failStudioRead = true; if (window.fixture.loseCandidateSave) { window.fixture.loseCandidateSave = false; throw new Error("save reply lost"); } return { ...candidate.voice, id: candidate.saved_id }; }
    if (params.has("designCandidate") && command === "discard_voice_candidate") { const index = referenceCandidates.findIndex(entry => entry.id === args.id); if (index < 0) throw "unknown candidate"; referenceCandidates.splice(index, 1); if (window.fixture.failReadAfterCandidate) window.fixture.failStudioRead = true; if (window.fixture.loseCandidateRemove) { window.fixture.loseCandidateRemove = false; throw new Error("remove reply lost"); } return null; }
    if (params.has("voiceAudition") && command === "cancel_voice_job") {
      const job = studioJobs.find((entry) => entry.id === args.id);
      if (!job || !["Queued", "Running"].includes(job.state)) throw "job not active";
      Object.assign(job, { state: "Cancelled", sequence: ++studioSequence, stage: "completed", audio: null });
      return null;
    }
    if (params.has("voiceAudition") && command === "dismiss_voice_job") { const index = studioJobs.findIndex((job) => job.id === args.id); if (index >= 0) { studioJobs.splice(index, 1); studioSequence++; for (const [key, id] of studioReceipts) if (id === args.id) { studioReceipts.delete(key); retiredStudioKeys.add(key); } } return null; }
    if (command === "voice_transfer_tasks") {
      if (params.has("voiceInspect") || params.has("voiceImportForm")) return [voiceInspection, voiceImport].filter(Boolean);
      if (!params.has("inspectors")) return [];
      const voice = { id: "fixture-voice", name: "山风", transcript: "山风穿过松林。", description: "柔和的讲述声", origin: { kind: "imported" }, created_at: null, imported_at: null, bytes: 32000, duration: 1 };
      // settledImport：首次读取即已全部成功的导入，页面上不应留下记录或补提示。默认带一项失败，用来查看逐项结果。
      const imported = { name: "山风", entry: 1, files: ["公开样本.voice"], status: "Imported", local_id: voice.id, error: null };
      const failed = { name: "海潮", entry: 2, files: [], status: "Failed", local_id: null, error: { code: "Unavailable", input_index: null } };
      const task = { id: 1, sequence: 1, kind: "Import", state: "Failed", stage: "Completed", completed: 2, total: 2, bytes: 32000, preview: null, items: [imported, failed], error: null, filename: "公开样本.voice" };
      if (params.has("settledImport")) return [{ ...task, state: "Completed", items: [imported] }];
      return [task, { ...task, id: 2, kind: "Inspect", state: "Completed", completed: 1, items: [], preview: { id: 2, entries: [{ index: 1, voice, existing_voice: voice, existing_id: voice.id, sources: [0], conflicts: ["SameName"] }] } }];
    }
    if (command === "set_personal_casting") { personalMode = args.permission.mode; return null; }
    if(command==="analyze_library_voices" && params.has("traits")){
      const failed = [];
      for(const id of args.ids){
        if(id==="fixture-voice-2") {failed.push(id);continue;}
        libraryVoices.find(v=>v.id===id).analysis={ecapa_v1:params.has("ecapa")&&!params.has("encoderOnly")?[0,42]:null,hz:182,gender:params.has("noClassifiers")?null:"female",gender_checked:!params.has("noClassifiers"),age_checked:!params.has("noClassifiers"),span:6,balance:-21,band:params.has("noClassifiers")?null:"30s"};
      }
      return failed;
    }
    if (command === "list_library_voices") {
      const read = () => {
        if (window.fixture.failVoiceRead) throw "read_failed";
        return { analysis_models:params.has("traits")&&!params.has("noClassifiers")?["speaker-gender","speaker-age",...(params.has("ecapa")?params.has("encoderOnly")?["speaker-ecapa"]:["speaker-ecapa","speaker-centers"]:[])]:[], personal_casting: params.has("personal") ? [{id:"fixture-voice",fingerprint:"fixture",mode:personalMode}] : [], voices: params.has("empty") ? structuredClone(libraryVoices.filter(row=>row.id.startsWith("saved-"))) : structuredClone(libraryVoices), diagnostics: [] };
      };
      if (params.has("holdVoiceRead"))
        return new Promise<void>((resolve) => { window.fixture.releaseVoiceRead = resolve; }).then(read);
      return read();
    }
    if (params.has("voiceLibraryDeletion") && command === "delete_library_voice") { const index = libraryVoices.findIndex((voice) => voice.id === args.id); if (index >= 0) libraryVoices.splice(index, 1); return true; }
    if (params.has("manyVoices") && (command === "rename_library_voice" || command === "describe_library_voice")) {
      const fingerprint = JSON.stringify([command, args.id, args.name, args.description]);
      const receipt = voiceEditReceipts.get(args.operationId);
      if (receipt) { if (receipt.fingerprint !== fingerprint) throw "identity_mismatch"; if (receipt.error) throw receipt.error; return null; }
      const write = () => { try { if (window.fixture.failVoiceEdit) throw "write_failed"; const target = libraryVoices.find((voice) => voice.id === args.id); if (!target) throw "not_found"; window.fixture.voiceEditWrites++; if (command === "rename_library_voice") target.name = args.name; else target.description = args.description; voiceEditReceipts.set(args.operationId, { fingerprint }); if (window.fixture.failVoiceReadAfterWrite) { window.fixture.failVoiceReadAfterWrite = false; window.fixture.failVoiceRead = true; } return null; } catch (error) { voiceEditReceipts.set(args.operationId, { fingerprint, error }); throw error; } };
      if (window.fixture.delayVoiceEdit) { window.fixture.delayVoiceEdit = false; return new Promise((resolve) => { window.fixture.releaseVoiceEdit = () => resolve(write()); }); }
      if (window.fixture.loseVoiceReply) { window.fixture.loseVoiceReply = false; write(); throw "response_lost"; }
      return write();
    }
    if (command === "export_voice_entries" && params.has("manyVoices")) return null;
    if (params.has("auditionMedia") && command === "voice_audio_lease") return null;
    if (params.has("auditionMedia") && command === "voice_audio_waveform") return { duration: params.has("briefClip") ? 0.35 : 2, peaks: [[0, 0.2, 0.5, 0.2, 0]] };
    if (params.has("audio") && command === "voice_reference_audio") return "synthetic-voice-reference";
    if (params.has("audio") && command === "voice_audio_lease") {
      if (args.playing) return new Promise((resolve) => { window.fixture.releaseVoiceLease = () => resolve(null); });
      return null;
    }
    if (command === "llm_snapshot") {
      if (params.has("holdLlmSnapshot"))
        return new Promise((resolve, reject) => {
          window.fixture.finishLlmRead = (failed: boolean) => {
            if (failed) reject("storage");
            else resolve(llmSnapshot());
          };
        });
      return llmSnapshot();
    }
    if (command === "llm_cleanup_credentials" && params.has("llmFixture")) {
      if (window.fixture.failLlmCleanup) throw "credential_unavailable";
      llmCredentialsCleaned = true;
      return llmSnapshot();
    }
    if (command === "llm_update_connection" && params.has("llmFixture")) {
      if (llmReceipts.has(args.operationId)) return llmSnapshot();
      if (window.fixture.failLlmSave) throw "write_failed";
      const { id, expectedRevision, credential, ...configuration } = args.change;
      const index = llmConnections.findIndex((connection) => connection.id === id);
      const previous = llmConnections[index];
      if ((previous?.revision ?? null) !== expectedRevision) throw "conflict";
      const updated = {
        ...configuration,
        id: id ?? crypto.randomUUID(),
        revision: (previous?.revision ?? 0) + 1,
        hasKey: credential.kind === "replace" || (credential.kind === "keep" && !!previous?.hasKey),
        probes: previous?.probes ?? [],
      };
      if (index < 0) llmConnections.push(updated);
      else llmConnections[index] = updated;
      if (llmDefaultModel?.connectionId === updated.id &&
          !updated.models.some((model) => model.id === llmDefaultModel.modelId)) llmDefaultModel = null;
      llmReceipts.set(args.operationId, updated.id);
      window.fixture.llmWrites++;
      if (window.fixture.loseLlmReply) { window.fixture.loseLlmReply = false; throw new Error("synthetic reply lost"); }
      return llmSnapshot();
    }
    if (command === "llm_list_remote_models" && params.has("llmFixture")) {
      if (window.fixture.failLlmList) throw "network";
      const result = window.fixture.emptyLlmList ? [] : [
        { model: { id: "remote", modelId: "remote-model", name: "Remote model", contextWindow: 32768, maxOutputTokens: null, reasoning: "lowest" }, outputLimit: 2048 },
        { model: { id: "example-model", modelId: "example-model", name: "Existing model", contextWindow: 32768, maxOutputTokens: null, reasoning: "lowest", advertisedReasoning: { endpoint: args.endpoint, protocol: args.protocol, modelId: "example-model", levels: ["low", "medium", "high"] } }, outputLimit: null },
      ];
      if (params.has("llmCatalog") && !window.fixture.emptyLlmList) {
        result.push({
          model: { id: "second-remote", modelId: "sample/extra-model", name: "Extra model", contextWindow: 131072, maxOutputTokens: null, reasoning: "lowest" },
          outputLimit: 4096,
        });
        const modelCount = params.get("llmCatalog") === "large" ? 268 : 36;
        for (let i = 1; i <= modelCount; i++) {
          const modelId = `sample/fixture-${i}`;
          result.push({ model: { id: modelId, modelId, name: `Fixture model ${i}`, contextWindow: null, maxOutputTokens: null, reasoning: "lowest" }, outputLimit: null });
        }
      }
      if (window.fixture.delayLlmList) return new Promise((resolve) => { window.fixture.releaseLlmList = () => resolve(result); });
      return result;
    }
    if (command === "llm_set_default" && params.has("llmFixture")) {
      llmDefaultModel = args.selected;
      return llmSnapshot();
    }
    if (command === "llm_delete_connection" && params.has("llmFixture")) {
      if (window.fixture.failLlmDelete) throw "busy";
      const index = llmConnections.findIndex((connection) => connection.id === args.id);
      if (index < 0 || llmConnections[index].revision !== args.revision) throw "conflict";
      llmConnections.splice(index, 1);
      if (llmDefaultModel?.connectionId === args.id) llmDefaultModel = null;
      const snapshot = llmSnapshot();
      // 扣住回执以核对删除进行中的界面；调用 releaseLlmDelete 后才返回。
      if (window.fixture.holdLlmDelete) return new Promise((resolve) => { window.fixture.releaseLlmDelete = () => resolve(snapshot); });
      return snapshot;
    }
    if (command === "llm_probe" && params.has("llmFixture")) {
      const connection = llmConnections.find((entry) => entry.id === args.selected.connectionId);
      const { modelId } = args.selected;
      if (!connection?.models.some((model) => model.id === modelId)) throw "model_not_found";
      const revision = connection.revision;
      const record = (failure) => {
        const probe = { modelId, kind: args.kind, revision, failure, testedAt: "1796169600" };
        connection.probes = connection.probes.filter((previous) => previous.modelId !== modelId || previous.kind !== args.kind);
        connection.probes.push(probe);
        return llmSnapshot();
      };
      if (!window.fixture.delayLlmProbe) return record(null);
      return new Promise((resolve) => {
        const finish = (failure = null) => {
          pendingLlmProbe = null;
          delete window.fixture.releaseLlmProbe;
          resolve(record(failure));
        };
        pendingLlmProbe = { id: args.requestId, finish };
        window.fixture.releaseLlmProbe = finish;
      });
    }
    if (command === "llm_cancel_probe" && params.has("llmFixture")) {
      if (pendingLlmProbe?.id === args.requestId) pendingLlmProbe.finish("cancelled");
      return null;
    }
    if (command === "get_engine_settings") {
      const read = () => {
        if (window.fixture.failEngineRead) throw "read_failed";
        return engineSettingsView();
      };
      if (window.fixture.delayEngineRead) {
        return new Promise<void>((resolve) => {
          window.fixture.releaseEngineRead = resolve;
        }).then(() => {
          delete window.fixture.releaseEngineRead;
          return read();
        });
      }
      return read();
    }
    if (command === "update_engine_settings") {
      const fingerprint = JSON.stringify(args.settings);
      if (engineReceipts.has(args.operationId)) {
        const receipt = engineReceipts.get(args.operationId);
        if (receipt.fingerprint !== fingerprint) throw "identity_conflict";
        if (receipt.error) throw receipt.error;
        return engineSettingsView();
      }
      if (args.settings.expected_revision !== String(engineRevision)) { engineReceipts.set(args.operationId, { fingerprint, error: "Conflict" }); throw "Conflict"; }
      const { expected_revision, ...settings } = args.settings;
      if (settings.cache_dir !== engineSettings.cache_dir) {
        engines[0].resource = settings.cache_dir ? {Missing:{missing_bytes:4000}} : "Ready";
        engines[0].ready = !settings.cache_dir;
        if (sharedDesign) entries[0].resource = engines[0].resource;
      }
      if (includeEmotion && settings.cache_dir !== engineSettings.cache_dir) {
        emotion.resource = settings.cache_dir ? emotionMissing : defaultEmotionResource;
        latestEmotionUpdate = undefined;
      }
      engineSettings = settings;
      engineRevision++;
      engineReceipts.set(args.operationId, { fingerprint });
      window.fixture.engineWrites++;
      if (window.fixture.loseEngineReply) { window.fixture.loseEngineReply = false; throw "reply_lost"; }
      return engineSettingsView();
    }
    if (command === "storage_locations") return { active_data: "/synthetic/data", active_cache: "/synthetic/app-cache", default_data: "/synthetic/data", default_cache: "/synthetic/app-cache" };
    if (command === "clear_application_cache" && params.has("storageFixture")) return 2 + clearImages();
    if (command === "plugin:dialog|open" && params.has("storageFixture")) return window.fixture.cancelDirectory ? null : "/synthetic/new-data";
    if (command === "get_storage_status") return { cache_dir: "/synthetic/cache", available_bytes: 10000000000 };
    if ((args?.backend === "design" && args.model === engines[0]?.id) ||
        (sharedDesign && args?.backend === entries[0].backend && args.model === entries[0].model)) {
      const engine = engines[0];
      const publish = (state) => {
        engine.resource = state;
        engine.ready = state === "Ready";
        const update = {sequence:++modelSequence, task_id:42, state};
        const send = (backend,model) => window.fixture.modelChannel.onmessage({
          type:"update", update:{backend,model,...update},
        });
        if (sharedDesign) {
          entries[0].resource = state;
          send(entries[0].backend,entries[0].model);
        }
        send("design",engine.id);
      };
      const paused = engine.resource.Paused;
      const failed = engine.resource.Failed;
      const fingerprint = failed ? "design-retry" : paused ? "design-resume" : "design-plan";
      const transfer = {current_file:"design.bin",downloaded_bytes:250,total_bytes:1000};
      if (command === "model_preparation_plan") {
        const bytes = failed?.missing_bytes ?? (paused ? 750 : 1000);
        return {fingerprint,download_bytes:bytes,
          cache_dir:"/synthetic/cache",available_bytes:1000000,peak_additional_bytes:bytes};
      }
      if (command === "prepare_model") {
        if (args.fingerprint !== fingerprint) throw "invalid plan";
        if (params.has("designNetworkFailure")) {
          publish(failed ? "Ready" : {Failed:{error:"Network",missing_bytes:625}});
          return "Started";
        }
        publish(paused ? "Ready" : {Downloading:{...transfer,stalled:false}});
        return "Started";
      }
      if (command === "pause_prepare") { publish({Paused:transfer}); return true; }
      if (command === "cancel_prepare") { publish({Missing:{missing_bytes:750}}); return true; }
    }
    if (args?.backend === "asr") {
      const entry = asrModels.find(item => item.model === args.model);
      if (!entry) throw "bad_model";
      const fingerprint = "plan-" + entry.model;
      if (command === "model_preparation_plan") {
        const bytes = entry.resource === "Ready" ? 0 : entry.resource.Missing?.missing_bytes;
        return { fingerprint, download_bytes: bytes, cache_dir: "/synthetic/cache",
          available_bytes: 10000000000, peak_additional_bytes: bytes };
      }
      if (command === "prepare_model" && args.fingerprint === fingerprint) {
        entry.resource = "Ready";
        window.fixture.modelChannel.onmessage({ type: "update", update: {
          backend: entry.backend, model: entry.model, task_id: 1, sequence: ++modelSequence, state: "Ready",
        } });
        return "Started";
      }
      if (command === "verify_model" && entry.resource === "Ready") return null;
    }
    if (params.has("dialogueModel") && args?.backend === dialogue.backend && args.model === dialogue.model) {
      if (command === "model_preparation_plan") {
        return { fingerprint: "dialogue-plan", weights: dialogueWeights, download_bytes: 9000000,
          cache_dir: "/synthetic/cache", available_bytes: 10000000000, peak_additional_bytes: 9000000 };
      }
      if (command === "prepare_model" && args.fingerprint === "dialogue-plan") {
        dialogue.resource = "Ready";
        window.fixture.modelChannel.onmessage({ type: "update", update: {
          backend: dialogue.backend, model: dialogue.model, task_id: 1, sequence: ++modelSequence, state: "Ready",
        } });
        return "Started";
      }
    }
    const emotionRequest = includeEmotion && args?.backend === emotion.backend && args.model === emotion.model;
    const paused = typeof emotion.resource === "string" ? undefined : emotion.resource.Paused;
    if (params.has("jointPreparation") && command === "prepare_model") {
      entries.find(m=>m.backend===args.backend && m.model===args.model).resource="Ready";
      return "Started";
    }
    if (params.has("jointPreparation") && command === "model_preparation_plan") {
      return {fingerprint:"plan-test",download_bytes:1000000,peak_additional_bytes:1000000,cache_dir:"/fixture",available_bytes:9000000};
    }
    if (command === "model_preparation_plan" && (params.has("listenDownload") || params.has("modelSpaceFailure"))) {
      const reads = window.fixture.calls.filter(c => c.command === command).length;
      if (params.has("planReadFailure") && reads === 1) throw new Error("plan read failed");
      const changed = params.has("planChange") && reads > 1;
      const bytes = changed ? 2500000 : 1000;
      return { fingerprint: changed ? "new-plan" : "fixture", download_bytes: bytes,
        cache_dir: "/synthetic/cache", available_bytes: params.has("planShort") ? 500 : 10000000000,
        peak_additional_bytes: bytes };
    }
    if (command === "model_preparation_plan") {
      const downloaded = paused?.downloaded_bytes ?? 0;
      const remaining = emotionRequest ? emotionTransfer.total_bytes - downloaded : 0;
      return { fingerprint: "fixture", download_bytes: remaining, cache_dir: "/synthetic/cache", available_bytes: 10000000000, peak_additional_bytes: remaining };
    }
    if (emotionRequest) {
      if (command === "prepare_model" && args.fingerprint === "fixture") {
        if (paused) publishEmotion("Ready");
        else publishEmotion({ Downloading: { ...emotionTransfer, bytes_per_second: null, remaining_seconds: null, stalled: false } });
        return "Started";
      }
      if (command === "pause_prepare" || command === "cancel_prepare") {
        const state = command === "pause_prepare" ? { Paused: emotionTransfer } : emotionMissing;
        publishEmotion(state, latestEmotionUpdate?.task_id);
        return true;
      }
      if (command === "verify_model") {
        if (params.has("emotionFilesRemoved")) {
          emotion.resource = emotionMissing;
          throw "missing_files";
        }
        return null;
      }
    }
    if (command === "prepare_model" && params.has("cloneDownloads")) {
      const entry = entries.find(item => item.backend === args.backend && item.model === args.model);
      if (!entry || args.fingerprint !== "fixture") throw "bad_model";
      entry.resource = "Ready";
      return "AlreadyReady";
    }
    if (command === "prepare_model" && params.has("listenDownload")) {
      if (params.has("planChange") && args.fingerprint === "fixture") return "PlanChanged";
      if (params.has("deferNarratorDownload")) {
        window.fixture.setNarratorResource({Downloading:{
          downloaded_bytes: 250, total_bytes: 1000, stalled:false, current_file:"audio.bin",
          bytes_per_second:60, remaining_seconds:13,
        }});
        return "Started";
      }
      entries[0].resource = "Ready";
      return "Started";
    }
    if (command === "prepare_model" && params.has("modelSpaceFailure")) return { InsufficientSpace: { available: 500, required: 1000 } };
    window.fixture.unexpected.push(command);
    throw new Error(`Unmocked desktop fixture command: ${command}`);
  }, { shouldMockEvents: true });
  // Tauri 拖放事件模拟：emit 经 mocks 的事件分发送达 onDragDropEvent 注册的监听。
  window.fixture.fireDragEvent = (type: "enter" | "over" | "drop" | "leave", paths: string[]) =>
    import("@tauri-apps/api/event").then(({ emit }) =>
      emit(`tauri://drag-${type}`, type === "drop" || type === "enter" ? { paths, position: { x: 1, y: 1 } } : { position: { x: 1, y: 1 } }),
    );
  window.fixture.emitStyleChanged = (projectId = "fixture-project", chapterId = "chapter-0") =>
    import("@tauri-apps/api/event").then(({ emit }) =>
      emit("chapter-narration-style-changed", { projectId, chapterId }),
    );
  window.fixture.emitStyleAnalysisModeChanged = (mode = "prefer_local") =>
    import("@tauri-apps/api/event").then(({ emit }) =>
      emit("style-analysis-mode-changed", mode),
    );
}
i18n.load("en", en);
if (params.get("locale") === "en") i18n.activate("en");
document.documentElement.lang = params.get("locale") === "en" ? "en" : "zh";
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
await import("../../src/main");
