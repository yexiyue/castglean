import { Trans, useLingui } from "@lingui/react/macro";
import { isTauri } from "@tauri-apps/api/core";
import { useId, useMemo, useState } from "react";
import { AppState } from "@/components/app-state";
import { CudaRuntimeControl } from "@/components/models/cuda-runtime-control";
import { InlineModelPrompt } from "@/components/models/inline-model-prompt";
import { ModelInventoryRefresh } from "@/components/models/model-inventory-progress";
import { useSpeechReasons } from "@/components/models/speech-recommendation";
import { ListRefreshError, ListResults } from "@/components/resource-list";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { useModelResources } from "@/hooks/use-model-resources";
import { useSpeechModelOrder } from "@/hooks/use-speech-model-order";
import { useStyleAnalysisMode } from "@/hooks/use-style-analysis-mode";
import type {
  Language,
  SpeechPreference,
  StyleAnalysisMode,
} from "@/lib/bindings";
import { useWorkspaceState } from "@/lib/desktop-session";
import { modelId, transcriptionModels } from "@/lib/models";
import {
  STYLE_ANALYSIS_MODES,
  styleAnalysisModeLabels,
} from "@/lib/narration-style";
import { SpeechModelOrder } from "./speech-model-order";
import { TranscriptionSettings } from "./transcription-settings";

/** 设置里的「朗读」分区：默认旁白与自动选择朗读模型的顺序。 */
export function SpeechSettings() {
  const { t, i18n } = useLingui();
  const styleModeId = useId();
  const preferenceId = useId();
  const [savingPreference, setSavingPreference] = useState(false);
  const [preferenceFailed, setPreferenceFailed] = useState(false);
  const preferences: { value: SpeechPreference; label: string }[] = [
    { value: "quality", label: t`音质优先` },
    { value: "balanced", label: t`均衡` },
    { value: "speed", label: t`速度优先` },
  ];
  const reasons = useSpeechReasons();
  const [stored, setStored] = useWorkspaceState<string>(
    "settings",
    "speechLanguage",
    "chinese",
  );
  const language: Language =
    stored === "english" || stored === "other" ? stored : "chinese";
  const speech = useSpeechModelOrder(true, language);
  const styleMode = useStyleAnalysisMode();
  const styleDescriptionId = `${styleModeId}-desc`;
  const styleErrorId = `${styleModeId}-error`;
  const analysisModels = useModelResources("analysis");
  const { qwen, senseVoice } = transcriptionModels(analysisModels.entries);
  const emotionModel = analysisModels.entries.find(
    (entry) => entry.purpose === "emotion",
  );
  const styleModeOptions = STYLE_ANALYSIS_MODES.map((value) => ({
    value,
    label: i18n._(styleAnalysisModeLabels[value]),
  }));
  const initialLoading = speech.pending && !speech.order;
  const loadingLabel = t`正在读取朗读模型…`;
  const errorTitle = t`朗读模型读取失败`;
  const retry = (
    <Button variant="outline" size="sm" onClick={speech.retry}>
      <Trans comment="重新读取朗读模型的顺序">重试读取</Trans>
    </Button>
  );
  const [restoreFailed, setRestoreFailed] = useState(false);
  const rows = useMemo(
    () =>
      (speech.order?.rows ?? []).flatMap((row) => {
        const entry = speech.entries.find(
          (candidate) =>
            candidate.backend === row.backend && candidate.model === row.model,
        );
        return entry ? [{ ...row, id: modelId(entry), entry }] : [];
      }),
    [speech.order, speech.entries],
  );
  const languages = [
    {
      value: "chinese",
      label: t({ comment: "书籍语言选项", message: "中文" }),
    },
    {
      value: "english",
      label: t({ comment: "书籍语言选项", message: "英语" }),
    },
    {
      value: "other",
      label: t({ comment: "书籍语言选项", message: "其他语言" }),
    },
  ];
  const narrator = speech.order?.defaultVoice;
  const entry =
    narrator?.kind === "preset"
      ? speech.entries.find(
          (candidate) =>
            candidate.backend === narrator.backend &&
            candidate.model === narrator.model,
        )
      : undefined;
  const voiceName =
    narrator?.kind === "preset"
      ? (entry?.voice_catalog.find((voice) => voice.id === narrator.voice)
          ?.name ?? narrator.voice)
      : "";

  return (
    <div
      className="flex max-w-3xl flex-col gap-6 py-2"
      data-slot="settings-speech"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        {/* 读取失败时不下「没有可朗读的模型」的结论，原因由下方读取失败的提示交代。 */}
        <p className="min-w-52 flex-1 text-sm leading-6 wrap-anywhere">
          {speech.order &&
            (entry ? (
              <Trans comment="当前默认旁白：模型名与音色名">
                默认旁白 <strong>{voiceName}</strong> · {entry.name}
              </Trans>
            ) : (
              <Trans>还没有可用于朗读的模型。请先在模型中心准备。</Trans>
            ))}
        </p>
        <div className="flex items-center gap-2">
          <Label
            htmlFor="settings-book-language"
            className="text-muted-foreground"
          >
            <Trans comment="顺序按这种书籍语言判断适用性">书籍语言</Trans>
          </Label>
          <Select
            items={languages}
            value={language}
            onValueChange={(value) => {
              if (value) setStored(value);
            }}
          >
            <SelectTrigger
              id="settings-book-language"
              size="sm"
              className="w-28"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {languages.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
      </div>

      {speech.order && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <span
            className="text-sm font-medium"
            id={preferenceId}
          >{t`朗读偏好`}</span>
          <SegmentedControl
            aria-labelledby={preferenceId}
            aria-describedby={`${preferenceId}-reason`}
            options={preferences}
            value={speech.order.preference}
            disabled={speech.stale || savingPreference}
            onValueChange={async (value) => {
              if (!value || value === speech.order?.preference) return;
              setSavingPreference(true);
              setPreferenceFailed(false);
              try {
                await speech.save(null, value);
              } catch {
                setPreferenceFailed(true);
              } finally {
                setSavingPreference(false);
              }
            }}
          />
          <p
            id={`${preferenceId}-reason`}
            role="status"
            className="w-full text-xs leading-5 text-muted-foreground"
          >
            {speech.order.reason
              ? reasons[speech.order.reason]
              : t`偏好也用于首次推荐下载的模型。`}
          </p>
          {preferenceFailed && (
            <p
              className="w-full text-xs text-destructive"
              role="alert"
            >{t`朗读偏好保存失败，请重试。`}</p>
          )}
        </div>
      )}
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h3 className="text-sm font-medium">
            <Trans comment="自动选择朗读模型的顺序列表标题">自动选择顺序</Trans>
          </h3>
          <div className="flex items-center gap-2">
            {(speech.pending || initialLoading) && (
              <ModelInventoryRefresh label={loadingLabel} />
            )}
            {speech.order?.customized && (
              <>
                <Badge variant="secondary" data-slot="speech-order-customized">
                  <Trans comment="顺序已被手动调整的状态">已手动排序</Trans>
                </Badge>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={speech.stale || savingPreference}
                  onClick={() => {
                    setRestoreFailed(false);
                    speech.save([]).catch(() => setRestoreFailed(true));
                  }}
                >
                  <Trans comment="清除手动顺序，回到系统排序">
                    恢复自动顺序
                  </Trans>
                </Button>
              </>
            )}
          </div>
        </div>
        {speech.failed && speech.order && (
          <ListRefreshError message={errorTitle} action={retry} />
        )}
        <ListResults scroll={false} busy={initialLoading}>
          {!isTauri() ? (
            <AppState
              kind="unavailable"
              className="min-h-32"
              title={<Trans>朗读设置需要桌面应用</Trans>}
            />
          ) : speech.failed && !speech.order ? (
            <AppState
              kind="error"
              className="min-h-32"
              title={errorTitle}
              actions={retry}
            />
          ) : initialLoading ? (
            <ul>
              {[1, 2, 3].map((row) => (
                <li
                  key={row}
                  className="flex items-center gap-3 border-b border-border py-2 pr-1 last:border-b-0"
                >
                  <Skeleton className="size-4 shrink-0" />
                  <Skeleton className="size-6 shrink-0" />
                  <div className="grid gap-1">
                    <Skeleton className="h-4 w-24" />
                    <Skeleton className="h-3 w-16" />
                  </div>
                </li>
              ))}
            </ul>
          ) : rows.length === 0 ? (
            <AppState
              kind="empty"
              className="min-h-32"
              title={
                <Trans comment="这个应用版本里没有能用来朗读的模型">
                  当前版本没有可朗读的模型。
                </Trans>
              }
            />
          ) : (
            <SpeechModelOrder
              rows={rows}
              disabled={speech.stale || savingPreference}
              languageLabel={
                languages.find((option) => option.value === language)?.label ??
                ""
              }
              onSave={speech.save}
            />
          )}
        </ListResults>
        {restoreFailed && (
          <p role="status" className="text-sm text-destructive">
            <Trans>未能恢复自动顺序，请重试。</Trans>
          </p>
        )}
      </section>
      <Separator />
      <section
        className="flex flex-col gap-3"
        data-slot="settings-style-analysis"
      >
        <Field className="gap-2" data-invalid={!!styleMode.error || undefined}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <FieldLabel htmlFor={styleModeId} className="text-sm font-medium">
              <Trans comment="多角色章节分析产出朗读语气的方式">
                朗读语气分析方式
              </Trans>
            </FieldLabel>
            <Select
              items={styleModeOptions}
              value={styleMode.mode}
              disabled={!styleMode.mode || styleMode.saving}
              onValueChange={(value) => {
                if (value) void styleMode.setMode(value as StyleAnalysisMode);
              }}
            >
              <SelectTrigger
                id={styleModeId}
                size="sm"
                className="w-fit max-w-full"
                aria-invalid={!!styleMode.error || undefined}
                aria-describedby={
                  styleMode.error
                    ? `${styleDescriptionId} ${styleErrorId}`
                    : styleDescriptionId
                }
              >
                <SelectValue placeholder={t`尚未读取`} />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {styleModeOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
          <FieldDescription
            id={styleDescriptionId}
            className="text-xs leading-5"
          >
            <Trans>
              仅用于新的多角色分析。单音色旁白只用本地
              Liudev，未下载时保持原声。
            </Trans>
          </FieldDescription>
          {emotionModel && emotionModel.resource !== "Ready" && (
            <InlineModelPrompt
              entry={emotionModel}
              onReady={() => void analysisModels.refresh()}
              description={
                <Trans>
                  下载 {emotionModel.name} 后即可自动按段落情绪调整朗读语气。
                </Trans>
              }
            />
          )}
          {styleMode.error === "read" && (
            <div
              id={styleErrorId}
              role="alert"
              className="flex flex-wrap items-center gap-2 text-xs"
            >
              <span className="text-destructive">
                <Trans>朗读语气分析方式读取失败。</Trans>
              </span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void styleMode.refresh()}
              >
                <Trans>重试读取</Trans>
              </Button>
            </div>
          )}
          {styleMode.error === "save" && (
            <p
              id={styleErrorId}
              role="alert"
              className="text-xs text-destructive"
            >
              <Trans>朗读语气分析方式保存失败，请重试。</Trans>
            </p>
          )}
        </Field>
      </section>
      {qwen?.resource === "Ready" && senseVoice?.resource === "Ready" && (
        <TranscriptionSettings qwen={qwen.name} senseVoice={senseVoice.name} />
      )}
      {isTauri() && <CudaRuntimeControl />}
    </div>
  );
}
