import { describe, expect, it } from "vitest";
import type { IpcReason } from "./bindings";
import { classifyIpcFault } from "./ipc-fault";

describe("classifyIpcFault", () => {
  const faults: [string, unknown, IpcReason][] = [
    ["local_project_snapshot", "checksum_mismatch", "storage"],
    ["local_project_import", "write_failed", "storage"],
    ["local_source_select", "dialog_failed", "runtime"],
    ["local_source_accept", "read_failed", "storage"],
    ["split_adopt", "write_failed", "storage"],
    ["app_state_snapshot", "unavailable", "runtime"],
    ["listening_change", "write_failed", "storage"],
    ["storage_locations", "storage unavailable", "storage"],
    ["setup_preflight", "private cache path", "storage"],
    ["llm_snapshot", "read_failed", "storage"],
    ["llm_update_connection", "credential_unavailable", "storage"],
    ["llm_list_remote_models", "credential_unavailable", "storage"],
    ["llm_probe", "write_failed", "storage"],
    ["llm_cancel_probe", "read_failed", "storage"],
    ["list_models", "Internal", "runtime"],
    ["subscribe_model_resources", "Internal", "runtime"],
    ["plan_model_removal", "Failed", "storage"],
    ["remove_model", "Failed", "storage"],
    ["speech_model_order", "catalog", "runtime"],
    ["speech_model_order_save", "preferences", "storage"],
    ["agent_sessions", "storage_failed", "storage"],
    ["agent_history", "storage_failed", "storage"],
    ["agent_start", "storage_failed", "storage"],
    ["agent_subscribe", "storage_failed", "storage"],
    ["agent_cancel", "storage_failed", "storage"],
    ["chapter_analysis_snapshot", "read_failed", "storage"],
    ["voice_binding_edit", "write_failed", "storage"],
    ["chapter_audio_playback", "read_failed", "storage"],
    ["listening_batch_edit", "write_failed", "storage"],
    ["inspect_voice_packages", { code: "Io", input_index: 1 }, "storage"],
    ["import_voice_entries", { code: "Disk", input_index: null }, "storage"],
    ["list_library_voices", { code: "Unavailable" }, "runtime"],
    ["delete_library_voice", { kind: "unavailable" }, "runtime"],
    ["official_voice_catalog", "official_io", "storage"],
    ["official_voice_packages", "official_io", "unknown"],
    ["voice_input_devices", "input_unavailable", "runtime"],
    ["start_voice_recording", "input_start_failed", "runtime"],
    ["voice_studio_snapshot", "studio unavailable", "runtime"],
    ["voice_reference_audio", "studio audio unavailable", "runtime"],
    ["rename_library_voice", "voice edit unavailable", "runtime"],
    ["list_clone_favorites", "favorites unavailable", "storage"],
    ["start_voice_job", "job identity exhausted", "runtime"],
    ["cancel_voice_job", "sequence exhausted", "runtime"],
    ["export_voice_audio", "encode_failed", "runtime"],
    ["export_voice_audio", "write_failed", "storage"],
    ["voice_audio_waveform", "waveform_failed", "runtime"],
    ["voice_audio_waveform", "read_failed", "storage"],
    ["window_close_context", "task_status_unavailable", "runtime"],
    ["confirm_window_close", "private OS error", "runtime"],
    ["manage_component", new Error("bridge failed"), "transport"],
    [
      "desktop_update_install",
      "Command desktop_update_install not found",
      "transport",
    ],
    ["diagnostics_inventory", new Error("bridge failed"), "transport"],
    ["agent_history", new TypeError("private bridge detail"), "transport"],
    ["list_models", "Command list_models not found", "transport"],
    ["agent_start", "Command agent_start not allowed by ACL", "transport"],
    [
      "app_state_snapshot",
      "state not managed for field `state` on command `app_state_snapshot`",
      "transport",
    ],
    [
      "agent_start",
      "invalid args `request` for command `agent_start`: private",
      "transport",
    ],
  ];

  it.each(faults)("classifies %s rejection %#", (command, error, reason) => {
    expect(classifyIpcFault(command, error)).toBe(reason);
  });

  it.each(["network", "timeout", "invalid_response"])(
    "leaves %s to the host for the two provider operations",
    (error) => {
      expect(classifyIpcFault("llm_list_remote_models", error)).toBeNull();
      expect(classifyIpcFault("llm_probe", error)).toBeNull();
      // Exercise the general LlmError mapping independently of those reports.
      expect(classifyIpcFault("llm_snapshot", error)).toBe("network");
    },
  );

  const ignored: [string, unknown[]][] = [
    ["voice_audio_waveform", ["unknown audio", "audio was released"]],
    ["export_voice_audio", ["invalid export filename", "invalid export path"]],
    ["local_source_select", ["cancelled", "invalid_format", "too_large"]],
    [
      "local_project_import",
      [
        "invalid_encoding",
        "duplicate_source",
        "invalid_project",
        "invalid_rule",
      ],
    ],
    ["local_project_edit", ["busy", "not_found", "conflict"]],
    ["app_state_complete_onboarding", ["invalid_change"]],
    ["llm_update_connection", ["invalid_configuration", "conflict"]],
    [
      "llm_probe",
      [
        "cancelled",
        "authentication",
        "capability_unavailable",
        "model_not_found",
      ],
    ],
    [
      "agent_start",
      [
        "invalid_request",
        "configuration_changed",
        "configuration_unavailable",
        "budget_exhausted",
      ],
    ],
    [
      "chapter_audio_start",
      ["narrator_changed", { blocked: { blockers: [] } }],
    ],
    [
      "chapter_analysis_edit",
      ["source_changed", "invalid_data", "capacity_exceeded"],
    ],
    ["voice_binding_edit", ["invalid_voice_ref", "invalid_target"]],
    ["update_engine_settings", ["Conflict", { Invalid: "private path" }]],
    [
      "prepare_model",
      [
        { Invalid: "engine thread unavailable" },
        { Invalid: "update_in_progress" },
      ],
    ],
    ["get_engine_settings", ["Internal"]],
    ["model_preparation_plan", ["Internal"]],
    ["remove_model", ["Changed", "Busy", "Unsafe"]],
    [
      "import_voice_entries",
      [{ code: "Cancelled" }, { code: "Conflict" }, { code: "InvalidAudio" }],
    ],
    [
      "delete_library_voice",
      [{ kind: "busy" }, { kind: "referenced", references: [] }],
    ],
    [
      "official_voice_packages",
      ["official_cancelled", "official_busy", "official_invalid"],
    ],
    ["start_voice_recording", ["input_busy", "input_unsupported"]],
    ["confirm_window_close", ["update_in_progress", "cancelled"]],
    ["local_project_list", ["local_data_unavailable"]],
    ["manage_component", ["download", "probe", "cancelled", "unsupported"]],
    ["desktop_update_install", ["update_install_failed"]],
    ["frontend_log", [new Error()]],
    ["telemetry_report", ["write_failed", new Error()]],
    ["record_clone_listening", [new Error()]],
    ["diagnostics_inventory", ["Unavailable"]],
    ["diagnostics_export", ["WriteFailed", "PreviewExpired"]],
  ];

  it.each(ignored)(
    "skips expected or already reported %s failures",
    (command, errors) => {
      for (const error of errors)
        expect(classifyIpcFault(command, error)).toBeNull();
    },
  );

  it("does not inspect untrusted payloads or stringify unknown rejections", () => {
    const unreadable = {
      get code() {
        throw new Error("private");
      },
    };
    const error = Object.freeze({
      code: "Disk",
      get message() {
        throw new Error("private");
      },
    });
    expect(classifyIpcFault("inspect_voice_packages", error)).toBe("storage");
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    for (const value of [
      null,
      undefined,
      42,
      unreadable,
      proxy,
      Object.create(null),
      "private text containing read_failed",
      { message: "write_failed" },
      Object.assign(new Error(), { name: "AbortError" }),
    ]) {
      expect(classifyIpcFault("local_project_import", value)).toBeNull();
    }
  });
});
