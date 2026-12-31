import { Trans, useLingui } from "@lingui/react/macro";
import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { AppState } from "@/components/app-state";
import { LoaderCircleIcon } from "@/components/icons";
import {
  DownloadSourceSelect,
  OFFICIAL_ENDPOINT,
  useDownloadSourceDraft,
} from "@/components/models/download-source-select";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FieldDescription, FieldError, FieldSet } from "@/components/ui/field";
import { errorMessage, useEngineSettings } from "@/hooks/use-engine-settings";
import { invalidateModelCache } from "@/hooks/use-model-resources";
import { useSetupPreflight } from "@/hooks/use-setup-preflight";
import type { EngineSettingsChange, EngineSettingsView } from "@/lib/bindings";
import { commands, type StorageLocations } from "@/lib/bindings";
import { useDesktopSession } from "@/lib/desktop-session";
import { EngineStorageSettings } from "./engine-storage-settings";
import { SettingsPageHeader } from "./settings-page-header";

type SaveFeedback = "idle" | "saving" | "saved" | { error: string };
type RecoveryRead = "idle" | "reading" | "ready" | "failed";
type SaveOperation = {
  id: string;
  change: EngineSettingsChange;
};

export function EngineSettingsSection({
  sectionTitle,
  active,
}: {
  sectionTitle: string;
  active: boolean;
}) {
  const { t } = useLingui();
  const formId = useId();
  const titleId = `${formId}-title`;
  const headerActions = useRef<HTMLDivElement>(null);
  const recoveryNotice = useRef<HTMLDivElement>(null);
  const lastEditingControl = useRef<HTMLElement | null>(null);
  const resumeEditing = useRef(false);
  const { workspace } = useDesktopSession();
  const [draft, setDraft] = useState<
    Partial<
      Pick<EngineSettingsView, "cache_dir" | "data_dir" | "app_cache_dir">
    >
  >({});
  const hasDirectoryDraft = Object.keys(draft).length > 0;
  const sourceDraft = useDownloadSourceDraft();
  const [pendingSave, setPendingSave] = useState<SaveOperation | null>(null);
  const {
    settings,
    error: loadError,
    setSettings,
  } = useEngineSettings(
    active && !sourceDraft.edited && !hasDirectoryDraft && !pendingSave,
  );
  const {
    report: preflight,
    loading: checking,
    failed: probeFailed,
  } = useSetupPreflight(active);
  const savedEndpoint = settings?.download_endpoint ?? OFFICIAL_ENDPOINT;
  const source = sourceDraft.resolve(
    settings ? savedEndpoint : null,
    preflight,
    settings?.automatic_weight_sources,
  );
  const [invalid, setInvalid] = useState(false);
  const [locations, setLocations] = useState<StorageLocations | null>(null);
  const [locationsError, setLocationsError] = useState<string | null>(null);
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    void commands.storageLocations().then(
      (value) => {
        if (active) setLocations(value);
      },
      (cause) => {
        if (active) setLocationsError(errorMessage(cause));
      },
    );
    return () => {
      active = false;
    };
  }, []);
  const current = settings ? { ...settings, ...draft } : null;
  const [feedback, setFeedback] = useState<SaveFeedback>("idle");
  const [recoveryRead, setRecoveryRead] = useState<RecoveryRead>("idle");
  const [saveConflict, setSaveConflict] = useState(false);
  const savingRef = useRef(false);
  const saving = feedback === "saving";
  const reading = recoveryRead === "reading";
  const locked = saving || !!pendingSave;
  const showRecovery = !!pendingSave && !saving;
  useLayoutEffect(() => {
    if (!showRecovery || reading) return;
    const notice = recoveryNotice.current;
    const activeElement = document.activeElement;
    if (
      notice?.getClientRects().length &&
      (activeElement === document.body ||
        activeElement?.id === titleId ||
        activeElement === lastEditingControl.current)
    ) {
      notice.focus();
    }
  }, [showRecovery, reading, titleId]);

  useLayoutEffect(() => {
    if (locked || !resumeEditing.current) return;
    resumeEditing.current = false;
    const control = lastEditingControl.current;
    if (control?.isConnected && !control.matches(":disabled")) {
      control.focus();
    } else {
      document.getElementById(titleId)?.focus();
    }
  }, [locked, titleId]);
  const error =
    typeof feedback === "object"
      ? feedback.error
      : (loadError ?? locationsError);

  const storageDirty =
    !!settings &&
    (current?.cache_dir !== settings.cache_dir ||
      current?.data_dir !== settings.data_dir ||
      current?.app_cache_dir !== settings.app_cache_dir);
  const sourceDirty =
    !!settings &&
    sourceDraft.edited &&
    (source.invalid || source.endpoint !== savedEndpoint);
  const automaticDirty =
    !!settings &&
    source.automatic !== (settings.automatic_weight_sources ?? true);
  const dirty = sourceDirty || automaticDirty || storageDirty;
  const unsaved = dirty || locked;

  // Reverted edits must not mask a later change made in the setup wizard.
  useEffect(() => {
    if (active || unsaved) return;
    if (sourceDraft.edited) sourceDraft.reset();
    if (hasDirectoryDraft) setDraft({});
  }, [
    active,
    unsaved,
    hasDirectoryDraft,
    sourceDraft.edited,
    sourceDraft.reset,
  ]);

  useEffect(() => {
    const session = workspace("settings");
    session.unsavedEngineSettings = unsaved;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!unsaved) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      session.unsavedEngineSettings = false;
      window.removeEventListener("beforeunload", beforeUnload);
    };
  }, [unsaved, workspace]);

  // 保存回执丢失时，重新读取也可能是首次确认目录已切换。
  function acceptSettings(next: EngineSettingsView): void {
    if (settings && next.cache_dir !== settings.cache_dir)
      invalidateModelCache();
    setSettings(next);
  }

  /** 保存设置并以互斥状态呈现本次提交结果。 */
  const apply = async (operation: SaveOperation): Promise<void> => {
    if (savingRef.current) return;
    savingRef.current = true;
    setFeedback("saving");
    try {
      const saved = await commands.updateEngineSettings(
        operation.change,
        operation.id,
      );
      acceptSettings(saved);
      clearDraft();
      setPendingSave(null);
      setRecoveryRead("idle");
      setSaveConflict(false);
      setFeedback("saved");
    } catch (cause) {
      const conflict = cause === "Conflict";
      setSaveConflict(conflict);
      setFeedback({
        error: conflict
          ? t`设置已变化，请重新读取并核对草稿后再保存。`
          : t`保存结果尚未确认，请核对或重试原保存。`,
      });
    } finally {
      savingRef.current = false;
    }
  };

  function returnFocusToTitle() {
    if (headerActions.current?.contains(document.activeElement)) {
      document.getElementById(titleId)?.focus({ preventScroll: true });
    }
  }

  function clearDraft() {
    setDraft({});
    sourceDraft.reset();
    setInvalid(false);
  }

  function discard() {
    returnFocusToTitle();
    clearDraft();
    setFeedback("idle");
  }

  function save() {
    if (!dirty || !current || !settings || locked || savingRef.current) return;
    if (source.invalid) {
      setInvalid(true);
      source.input.current?.focus();
      return;
    }
    returnFocusToTitle();
    const operation: SaveOperation = {
      id: crypto.randomUUID(),
      change: {
        expected_revision: settings.revision,
        cache_dir: current.cache_dir,
        data_dir: current.data_dir,
        app_cache_dir: current.app_cache_dir,
        automatic_weight_sources: automaticDirty
          ? source.automatic
          : settings.automatic_weight_sources,
        download_endpoint: sourceDirty
          ? source.endpoint
          : settings.download_endpoint,
      },
    };
    setPendingSave(operation);
    setRecoveryRead("idle");
    setSaveConflict(false);
    void apply(operation);
  }

  if (!isTauri()) {
    return (
      <section>
        <SettingsPageHeader title={sectionTitle} />
        <AppState
          kind="unavailable"
          title={<Trans>存储管理需要桌面应用</Trans>}
          description={<Trans>请在桌面应用中选择模型目录和下载源。</Trans>}
          align="start"
          className="min-h-0 px-0 pt-8 pb-4"
        />
      </section>
    );
  }

  return (
    <>
      <SettingsPageHeader
        title={sectionTitle}
        titleId={titleId}
        className="@max-sm/storage:flex-col @max-sm/storage:items-stretch @max-sm/storage:gap-2"
        action={
          <div
            ref={headerActions}
            className="flex flex-wrap items-center justify-end gap-2 @max-sm/storage:min-h-8"
          >
            <p
              role="status"
              className="text-right text-xs text-muted-foreground empty:sr-only"
            >
              {feedback === "saved" && !dirty && (
                <Trans comment="设置已保存的确认，说明生效范围">
                  已保存，对后续任务生效。
                </Trans>
              )}
            </p>
            {((dirty && !pendingSave) || saving) && (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={locked}
                  onClick={discard}
                >
                  <Trans>放弃修改</Trans>
                </Button>
                <Button type="submit" form={formId} disabled={locked}>
                  {saving ? (
                    <Trans comment="正在保存设置">保存中…</Trans>
                  ) : (
                    <Trans comment="保存下载源与目录设置">保存设置</Trans>
                  )}
                </Button>
              </>
            )}
          </div>
        }
      />
      <form
        id={formId}
        className="pt-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        {showRecovery && (
          <Alert ref={recoveryNotice} tabIndex={-1}>
            <AlertDescription>
              <div className="space-y-2">
                <p>
                  {saveConflict ? (
                    <Trans>
                      本次保存因设置已变化而被拒绝，请重新读取并核对草稿。
                    </Trans>
                  ) : (
                    <Trans>
                      保存结果尚未确认。重试使用原请求；停止核对不会撤销可能已完成的保存。
                    </Trans>
                  )}
                </p>
                {recoveryRead === "ready" && (
                  <p>
                    {saveConflict ? (
                      <Trans>
                        已重新读取设置；草稿仍保留，请核对后决定如何处理。
                      </Trans>
                    ) : (
                      <Trans>
                        已重新读取设置，仍无法确认本次保存是否完成。
                      </Trans>
                    )}
                  </p>
                )}
                {recoveryRead === "failed" && (
                  <p role="alert" className="text-destructive">
                    <Trans>设置读取失败，请重试。</Trans>
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  {!saveConflict && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={reading}
                      onClick={() => void apply(pendingSave)}
                    >
                      <Trans>重试原保存</Trans>
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    disabled={reading}
                    aria-busy={reading}
                    onClick={() => {
                      setRecoveryRead("reading");
                      void commands.getEngineSettings().then(
                        (next) => {
                          acceptSettings(next);
                          setRecoveryRead("ready");
                        },
                        () => setRecoveryRead("failed"),
                      );
                    }}
                  >
                    {reading && (
                      <LoaderCircleIcon
                        aria-hidden
                        data-icon="inline-start"
                        className="motion-safe:animate-spin"
                      />
                    )}
                    <Trans>重新读取设置</Trans>
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={recoveryRead !== "ready"}
                    onClick={() => {
                      resumeEditing.current = true;
                      setPendingSave(null);
                      setRecoveryRead("idle");
                      setSaveConflict(false);
                      setFeedback("idle");
                    }}
                  >
                    <Trans>停止核对并继续编辑</Trans>
                  </Button>
                </div>
              </div>
            </AlertDescription>
          </Alert>
        )}
        <FieldSet
          disabled={locked}
          className="min-w-0 gap-3 pb-4"
          onFocusCapture={(event) => {
            lastEditingControl.current = event.target;
          }}
        >
          <div className="min-w-0 space-y-2 border-b border-border/60 pt-2 pb-3">
            {active && (
              <DownloadSourceSelect
                report={preflight}
                loading={checking}
                disabled={!settings || locked}
                source={source}
                errorId={invalid ? `${formId}-error` : undefined}
                onChange={() => {
                  setFeedback("idle");
                  setInvalid(false);
                }}
              />
            )}
            {invalid && (
              <FieldError id={`${formId}-error`}>
                <Trans>请输入不含内嵌凭据的有效 HTTP 或 HTTPS 地址。</Trans>
              </FieldError>
            )}
            {probeFailed && (
              <FieldDescription role="alert">
                <Trans>下载源检测失败，请稍后重试。</Trans>
              </FieldDescription>
            )}
          </div>
          <EngineStorageSettings
            settings={settings}
            current={current}
            locations={locations}
            disabled={locked}
            onChange={(key, value) => {
              setDraft((previous) => ({ ...previous, [key]: value }));
              setFeedback("idle");
            }}
          />
          {error && (
            <Alert variant="destructive">
              <AlertTitle>
                {typeof feedback === "object" ? (
                  saveConflict ? (
                    <Trans>设置已变化</Trans>
                  ) : (
                    <Trans>设置保存结果未确认</Trans>
                  )
                ) : (
                  <Trans>设置读取失败</Trans>
                )}
              </AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
        </FieldSet>
      </form>
    </>
  );
}
