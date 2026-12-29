import type { IpcReason } from "./bindings";

// Tauri rejects with the serialized Rust error. Only inspect discriminants,
// never Invalid's text, blocker details, references or an Error's message.
function objectFault(command: string, error: object): IpcReason | null {
  try {
    if (error instanceof Error) {
      return error.name === "AbortError" ? null : "transport";
    }
    if (command === "delete_library_voice") {
      return "kind" in error && error.kind === "unavailable" ? "runtime" : null;
    }
    if ("code" in error) {
      switch (error.code) {
        case "Disk":
        case "Io":
          return "storage";
        case "Unavailable":
          return "runtime";
      }
    }
  } catch {
    // A proxy or throwing getter must not replace the original rejection.
  }
  return null;
}

export function classifyIpcFault(
  command: string,
  error: unknown,
): IpcReason | null {
  if (
    command.startsWith("frontend_") ||
    command.startsWith("telemetry_") ||
    command === "record_clone_listening" ||
    error === "cancelled"
  ) {
    return null;
  }
  if (typeof error !== "string") {
    return typeof error === "object" && error !== null
      ? objectFault(command, error)
      : null;
  }

  const reason = wireReason(error, command);
  if (reason !== undefined) return reason;
  if (
    error === `Command ${command} not found` ||
    error === `Command ${command} not allowed by ACL` ||
    error.startsWith("invalid args `") ||
    error.startsWith("state not managed for field `")
  ) {
    return "transport";
  }
  // Preflight rejects only when loading the local download configuration.
  // Connectivity results are part of the successful response.
  if (command === "setup_preflight") return "storage";
  if (command === "confirm_window_close" && error !== "update_in_progress") {
    return "runtime";
  }
  // Other strings can be validation feedback, cancellations or errors
  // already reported by the host. Do not guess from free-form text.
  return null;
}

// undefined is an unknown string, null is a known code owned by the host.
// Only this finite set may be retained across the browser rejection callback.
export function wireReason(
  error: string,
  command?: string,
): IpcReason | null | undefined {
  switch (error) {
    case "cuda_runtime_prepare_failed":
    case "update_install_failed":
    case "PreviewExpired":
    case "Unavailable":
    case "WriteFailed":
    case "local_data_unavailable":
      return null;
    case "read_failed":
    case "write_failed":
    case "storage_failed":
    case "checksum_mismatch":
    case "credential_unavailable":
    case "preferences":
    case "storage unavailable":
    case "favorites unavailable":
      return "storage";
    case "Failed":
      return command === "plan_model_removal" || command === "remove_model"
        ? "storage"
        : null;
    case "Internal":
      // These requests also map channel failures and the model removal gate
      // to Internal. Only the engine can distinguish them from a genuine fault.
      return command === "get_engine_settings" ||
        command === "model_preparation_plan"
        ? null
        : "runtime";
    case "dialog_failed":
    case "unavailable":
    case "catalog":
    case "task_status_unavailable":
    case "studio unavailable":
    case "studio audio unavailable":
    case "voice edit unavailable":
    case "sequence exhausted":
    case "job identity exhausted":
    case "encode_failed":
    case "waveform_failed":
    case "input_unavailable":
    case "input_start_failed":
      return "runtime";
    case "network":
    case "timeout":
    case "invalid_response":
      // Only the provider call has a dedicated report. Local reads, keyring
      // access and saving a probe result can still reject independently.
      return command === "llm_list_remote_models" || command === "llm_probe"
        ? null
        : "network";
    case "official_io":
      // Download and cache failures share the same wire code.
      return command === "official_voice_catalog" ? "storage" : "unknown";
  }
  return undefined;
}
