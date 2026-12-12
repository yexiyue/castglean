import { Trans, useLingui } from "@lingui/react/macro";
import { isTauri } from "@tauri-apps/api/core";
import { useMemo, useState } from "react";
import { AppState } from "@/components/app-state";
import {
  ListRefreshError,
  ListRefreshing,
  ListResults,
} from "@/components/resource-list";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useSpeechModelOrder } from "@/hooks/use-speech-model-order";
import type { Language } from "@/lib/bindings";
import { useWorkspaceState } from "@/lib/desktop-session";
import { modelId } from "@/lib/models";
import { SpeechModelOrder } from "./speech-model-order";

/** 设置里的「朗读」分区：默认旁白与自动选择朗读模型的顺序。 */
export function SpeechSettings() {
  const { t } = useLingui();
  const [stored, setStored] = useWorkspaceState<string>(
    "settings",
    "speechLanguage",
    "chinese",
  );
  const language: Language =
    stored === "english" || stored === "other" ? stored : "chinese";
  const speech = useSpeechModelOrder(true, language);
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
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        {/* 读取失败时不下「没有可朗读的模型」的结论，原因由下方读取失败的提示交代。 */}
        <p className="min-w-72 flex-1 text-sm leading-6">
          {speech.order &&
            (entry ? (
              <Trans comment="当前默认旁白：模型名与音色名">
                默认旁白：<strong>{entry.name}</strong> 的「{voiceName}
                」，由下面的顺序自动选出。
              </Trans>
            ) : (
              <Trans>
                还没有可用于朗读的模型，在模型中心准备后会被自动选用。
              </Trans>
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

      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h3 className="text-sm font-medium">
            <Trans comment="自动选择朗读模型的顺序列表标题">自动选择顺序</Trans>
          </h3>
          <div className="flex items-center gap-2">
            {speech.pending && speech.order && (
              <ListRefreshing label={loadingLabel} />
            )}
            {speech.order?.customized && (
              <>
                <Badge variant="secondary" data-slot="speech-order-customized">
                  <Trans comment="顺序已被手动调整的状态">已手动排序</Trans>
                </Badge>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={speech.stale}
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
        <ListResults
          scroll={false}
          loadingLabel={initialLoading ? loadingLabel : undefined}
        >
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
              disabled={speech.stale}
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
    </div>
  );
}
