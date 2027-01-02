import { z } from "zod";

const action = z.enum([
  "import_first_book",
  "enter_library",
  "finish",
  "create_voice",
  "official_voices",
]);
const source = z.enum(["file", "mic", "system"]);
const entry = z.enum(["setup", "library", "model_center", "project", "other"]);
const outcome = z.enum(["success", "failed", "cancelled"]);
const reason = z
  .enum([
    "permission",
    "device",
    "silent",
    "format",
    "limit",
    "unavailable",
    "incompatible",
    "timeout",
    "conflict",
    "storage",
    "interrupted",
    "other",
  ])
  .optional();
const duration = z.enum(["lt3", "3_10", "10_30", "30_60", "gte60", "unknown"]);
const countBucket = z.enum(["0", "1", "2", "3_plus"]);
const quality = z.enum(["good", "review", "retake", "unknown"]);
const flag = z.boolean();
const auxiliaryKinds = {
  roberta: "emotion",
  wetts: "segmentation",
  sensevoice: "transcription",
  qwen3_asr: "transcription",
  bandit_v2: "dialogue",
} as const;
const auxiliaryModel = z
  .strictObject({
    first_run: flag,
    kind: z.enum(["emotion", "segmentation", "transcription", "dialogue"]),
    model: z.enum(["roberta", "wetts", "sensevoice", "qwen3_asr", "bandit_v2"]),
    ready: flag,
  })
  .refine(({ kind, model }) => auxiliaryKinds[model] === kind);

const auxiliaryCodes = new Map<string, keyof typeof auxiliaryKinds>([
  ["emotion/roberta-multilabel-28-3-classes", "roberta"],
  ["wetts/baker-bert", "wetts"],
  ["asr/sensevoice-small-int8", "sensevoice"],
  ["asr/qwen3-asr-0.6b", "qwen3_asr"],
  ["dialogue/bandit-v2-speech", "bandit_v2"],
]);

export function setupAuxiliaryModel(id: string) {
  const model = auxiliaryCodes.get(id);
  return model ? { kind: auxiliaryKinds[model], model } : null;
}

export type SetupAction = z.infer<typeof action>;
export function durationBucket(
  seconds?: number | null,
): z.infer<typeof duration> {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0)
    return "unknown";
  return seconds < 3
    ? "lt3"
    : seconds < 10
      ? "3_10"
      : seconds < 30
        ? "10_30"
        : seconds < 60
          ? "30_60"
          : "gte60";
}
export function audioFormat(file: string) {
  const ext = file.split(".").at(-1)?.toLowerCase();
  switch (ext) {
    case "wav":
    case "mp3":
    case "m4a":
    case "aac":
    case "flac":
    case "ogg":
      return ext;
    default:
      return "other";
  }
}
const cloneModel = z.enum([
  "qwen/0.6b-base",
  "qwen/1.7b-base",
  "voxcpm/2b-q8_0",
  "voxcpm/2b-bf16",
  "omnivoice/0.6b",
  "indextts/2.5",
  "moss/nano-candle",
  "moss/realtime-1.7b",
  "cosyvoice3/0.5b",
  "other",
]);
export function cloneModelCode(request: { backend: string; model: string }) {
  const parsed = cloneModel.safeParse(`${request.backend}/${request.model}`);
  return parsed.success ? parsed.data : "other";
}
const device = z.enum(["Cpu", "Metal", "Cuda", "Rocm", "Vulkan"]);
const elapsed = z.number().int().nonnegative().max(3600000);
const textKind = z.enum(["same", "narration", "dialogue", "emotion", "custom"]);
export type PreviewTextKind = z.infer<typeof textKind>;
const attempt = { model: cloneModel, device, elapsed_ms: elapsed };
const events = {
  setup_auxiliary_model_viewed: auxiliaryModel,
  setup_auxiliary_model_requested: auxiliaryModel.refine(({ ready }) => !ready),
  setup_voice_destination_viewed: z.strictObject({ action, first_run: flag }),
  voice_clone_attempt_ended: z.strictObject({
    source_kind: source,
    last_stage: z.enum([
      "source",
      "edited",
      "candidate",
      "requested",
      "played",
      "saved",
    ]),
    outcome: z.enum(["success", "cancelled"]),
    processed: flag,
    reverted: flag,
    preview_played: flag,
    asr_edited: flag,
    asr_used: flag,
    retry_bucket: countBucket,
    rerecord_bucket: countBucket.optional(),
    feedback_given: flag,
    model_changed: flag,
    first_attempt_accepted: flag,
    applied_operations: z.strictObject({
      trim: flag,
      dc: flag,
      normalize: flag,
    }),
    recommended_offered: flag,
    recommended_accepted: flag,
  }),
  voice_clone_preview_requested: z.strictObject({
    model: cloneModel,
    device,
    source_kind: source,
    text_kind: textKind,
    retry: flag,
  }),
  voice_clone_preview_completed: z.strictObject({
    ...attempt,
    outcome: z.literal("success"),
  }),
  voice_clone_preview_failed: z.strictObject({
    ...attempt,
    outcome: z.enum(["failed", "cancelled"]),
    reason,
  }),
  voice_clone_preview_played: z.strictObject({
    ...attempt,
    source_kind: source,
    first_attempt: flag,
  }),
  voice_clone_comparison_used: z.strictObject({
    comparison: z.enum(["original", "models", "blind"]),
  }),
  voice_clone_model_changed: z.strictObject({
    from_model: cloneModel,
    to_model: cloneModel,
  }),
  voice_clone_feedback_submitted: z.strictObject({
    model: cloneModel,
    rating: z.enum(["up", "down"]),
    reason: z
      .enum([
        "similar",
        "natural",
        "listenable",
        "expressive",
        "dissimilar",
        "noise",
        "unnatural",
        "pace",
        "pronunciation",
        "emotion",
        "unstable",
        "slow",
        "other",
      ])
      .optional(),
    preferred_model: cloneModel.optional(),
    compared_model: cloneModel.optional(),
  }),
  setup_voice_options_viewed: z.strictObject({ first_run: flag }),
  setup_voice_action_selected: z.strictObject({ action, first_run: flag }),
  setup_started: z.strictObject({ first_run: flag }),
  setup_skipped: z.strictObject({
    first_run: flag,
    step: z.number().int().min(1).max(3),
    step_name: z.enum(["environment", "local_models", "online_llm", "ready"]),
  }),
  setup_completed: z.strictObject({
    speech_models_ready: z.number().int().min(0).max(1000),
    llm_configured: flag,
    action,
    first_run: flag,
  }),
  voice_creation_method_selected: z.strictObject({
    method: z.enum(["clone", "design"]),
    entry,
    trigger: z.enum(["default", "user", "deep_link"]),
  }),
  voice_clone_source_selected: z.strictObject({ source_kind: source, entry }),
  voice_listen_window_result: z.strictObject({
    entry,
    outcome: z.enum(["success", "failed"]),
  }),
  voice_listen_handoff: z.strictObject({
    entry,
    clips: z.enum(["1", "2", "3_plus"]),
    source_kind: z.enum(["system", "mic", "mixed"]),
  }),
  voice_clone_save_blocked: z.strictObject({
    reason: z.enum(["duplicate", "capacity", "conflict", "retry"]),
    partial: flag,
  }),
  voice_reference_import_result: z.strictObject({
    outcome,
    reason,
    format: z.enum(["wav", "mp3", "m4a", "aac", "flac", "ogg", "other"]),
    duration_bucket: duration,
  }),
  voice_reference_trimmed: z.strictObject({
    method: z.enum(["manual", "silence", "recommended"]),
    duration_bucket: duration,
  }),
  voice_reference_quality_checked: z.strictObject({
    source_kind: source,
    quality,
    duration_bucket: duration,
    silent: flag,
    clipped: flag,
    quiet: flag,
    noisy: flag.nullable(),
    music: flag.nullable().optional(),
    multiple_speakers: flag.nullable().optional(),
  }),
  voice_reference_processing_result: z.strictObject({
    operation: z.enum([
      "trim",
      "dc",
      "normalize",
      "denoise",
      "music",
      "vocal",
      "speaker",
    ]),
    action: z.enum(["preview", "apply", "undo"]),
    outcome,
    reason,
    elapsed_ms: z.number().int().nonnegative().max(3600000),
  }),
  voice_reference_ready: z.strictObject({
    source_kind: source,
    edited: flag,
    recommended_offered: flag.optional(),
    recommended_accepted: flag.optional(),
    processed: flag.optional(),
    quality,
    text_source: z.enum(["manual", "script", "asr"]),
  }),
};
export type CloneAnalyticsEvents = {
  [K in keyof typeof events]: z.infer<(typeof events)[K]>;
};
export function cloneProperties(name: string, input: unknown) {
  if (!Object.hasOwn(events, name)) return null;
  const parsed = events[name as keyof typeof events].safeParse(input);
  return parsed.success ? { ...parsed.data, clone_schema: 1 } : null;
}

export const isCloneEvent = (name: string) =>
  /^(voice_|setup_voice_|setup_auxiliary_model_|setup_(started|skipped|completed)$)/.test(
    name,
  );
