import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { AuxiliaryDialog } from "@/components/auxiliary-dialog";
import {
  Property,
  PropertyGroup,
  SectionTag,
} from "@/components/detail-properties";
import {
  AudioLinesIcon,
  FileAudioIcon,
  FingerprintIcon,
} from "@/components/icons";
import type { LibraryVoice } from "@/lib/bindings";
import { voiceRecordingSummary } from "@/lib/voices";
import { InlineVoicePreview } from "./inline-voice-preview";
import { VoiceAnalysisLine } from "./voice-analysis";

export function LibraryVoiceProperties({ voice }: { voice: LibraryVoice }) {
  const { i18n } = useLingui();
  const date = (seconds: number | null) => {
    if (seconds === null || !Number.isFinite(seconds)) return "—";
    const value = new Date(seconds * 1000);
    return Number.isNaN(value.getTime())
      ? "—"
      : value.toLocaleString(i18n.locale);
  };
  return (
    <div className="flex flex-col gap-4" data-slot="voice-properties">
      <section className="flex flex-col gap-2">
        <SectionTag icon={AudioLinesIcon}>
          <Trans comment="音色详情中的声音描述">声音描述</Trans>
        </SectionTag>
        <p className="text-sm leading-6 wrap-break-word text-foreground">
          {voice.description?.trim() || "—"}
        </p>
        <VoiceAnalysisLine row={voice.analysis} />
      </section>
      <PropertyGroup
        title={<Trans comment="音色的稳定标识与时间记录分组">标识</Trans>}
        icon={FingerprintIcon}
      >
        <Property
          secondary
          label={<Trans comment="稳定音色 ID 字段">音色身份</Trans>}
        >
          {voice.id}
        </Property>
        <Property
          secondary
          label={
            <Trans comment="音色资产首次创建的时间，导入时保留">
              原始创建时间
            </Trans>
          }
        >
          {date(voice.created_at)}
        </Property>
        <Property
          secondary
          label={
            <Trans comment="音色导入本设备音色库的时间">本机入库时间</Trans>
          }
        >
          {date(voice.imported_at)}
        </Property>
      </PropertyGroup>
    </div>
  );
}

export function VoiceReference({
  voice,
  busy = false,
  failed = false,
  onLoadAudio,
}: {
  voice: LibraryVoice;
  busy?: boolean;
  failed?: boolean;
  onLoadAudio?: () => Promise<string>;
}) {
  const { t, i18n } = useLingui();
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionTag icon={FileAudioIcon}>
          <Trans comment="库内音色的原始声音及其准确参考文本">原始录音</Trans>
        </SectionTag>
        <span className="text-xs wrap-anywhere text-muted-foreground tabular-nums">
          {[
            voice.source?.trim() || t({ message: "导入录音" }),
            voiceRecordingSummary(voice, i18n.locale),
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </div>
      <InlineVoicePreview
        key={voice.id}
        name={voice.name}
        label={t({
          comment: "播放库内音色的原始录音，不运行模型",
          message: "播放原始录音",
        })}
        disabled={busy || !onLoadAudio}
        loadAudio={onLoadAudio}
      />
      <p className="text-xs text-muted-foreground">
        <Trans>直接播放保存的录音，无需加载模型。</Trans>
      </p>
      <div className="space-y-1">
        <p className="text-xs text-muted-foreground">
          <Trans comment="原始录音对应的准确文本">参考文本</Trans>
        </p>
        <p className="text-sm leading-6 wrap-anywhere whitespace-pre-wrap">
          {voice.transcript.trim() ? voice.transcript : "—"}
        </p>
      </div>
      {failed && (
        <p role="alert" className="text-sm text-destructive">
          <Trans>无法读取原始录音，请检查音色文件是否仍可访问后重试。</Trans>
        </p>
      )}
    </div>
  );
}

export function VoiceDetailContent({
  properties,
  reference,
  references,
  audition,
  results,
  management,
}: {
  properties?: ReactNode;
  reference?: ReactNode;
  references?: ReactNode;
  audition: ReactNode;
  results?: ReactNode;
  management?: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-5 py-4">
        {reference && (
          <section className="flex flex-col gap-3">{reference}</section>
        )}
        <section
          className={
            reference
              ? "flex flex-col gap-4 border-t border-border pt-4"
              : "flex flex-col gap-4"
          }
        >
          {audition}
          {results}
        </section>
        {properties && (
          <section className="flex flex-col gap-4 border-t border-border pt-4">
            {properties}
          </section>
        )}
        {references && (
          <section className="flex flex-col gap-3 border-t border-border pt-4">
            {references}
          </section>
        )}
      </div>
      {management && (
        <div
          data-slot="panel-footer"
          className="flex shrink-0 items-center justify-start gap-2 border-t border-border bg-muted/50 px-5 py-3.5"
        >
          <AuxiliaryDialog
            title={
              <Trans comment="展开音色名称编辑、导出和永久删除操作">
                管理音色
              </Trans>
            }
          >
            <div className="space-y-5">{management}</div>
          </AuxiliaryDialog>
        </div>
      )}
    </div>
  );
}
