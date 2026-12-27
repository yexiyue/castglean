import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import {
  Property,
  PropertyGroup,
  SectionTag,
} from "@/components/detail-properties";
import {
  AudioLinesIcon,
  CircleCheckIcon,
  FileAudioIcon,
  FingerprintIcon,
} from "@/components/icons";
import type { LibraryVoice } from "@/lib/bindings";
import { localizedModelName } from "@/lib/models";
import { officialGroupLabel, voiceOriginLabel } from "@/lib/voice-origin";
import { voiceRecordingSummary } from "@/lib/voices";
import { InlineVoicePreview } from "./inline-voice-preview";
import { VoiceTerms } from "./official-voice-details";
import { VoiceAnalysisLine } from "./voice-analysis";

export function LibraryVoiceProperties({
  voice,
  descriptionEditor,
}: {
  voice: LibraryVoice;
  descriptionEditor?: ReactNode;
}) {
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
        {descriptionEditor ?? (
          <p className="text-sm leading-6 wrap-break-word text-foreground">
            {voice.description?.trim() || "—"}
          </p>
        )}
      </section>
      {voice.origin.kind === "official" && (
        <PropertyGroup
          title={<Trans comment="官方音色的发布与使用条件信息">官方来源</Trans>}
          icon={CircleCheckIcon}
        >
          <Property label={<Trans>官方分组</Trans>}>
            {officialGroupLabel(voice.origin.group, i18n)}
          </Property>
          <Property secondary label={<Trans>官方标识</Trans>}>
            {voice.origin.official_id}
          </Property>
          {voice.origin.models.length > 0 && (
            <Property label={<Trans>实测模型</Trans>}>
              {voice.origin.models
                .map((id) => localizedModelName(id, id, i18n))
                .join(" · ")}
            </Property>
          )}
          <div className="pt-1">
            <VoiceTerms license={voice.origin} />
          </div>
        </PropertyGroup>
      )}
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
            voiceOriginLabel(voice.origin, i18n),
            voiceRecordingSummary(voice, i18n.locale),
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </div>
      <VoiceAnalysisLine row={voice.analysis} />
      <InlineVoicePreview
        key={voice.id}
        name={voice.name}
        duration={voice.duration}
        label={t({
          comment: "播放库内音色的原始录音，不运行模型",
          message: "播放原始录音",
        })}
        disabled={busy || !onLoadAudio}
        loadAudio={onLoadAudio}
      />
      <p className="text-xs text-muted-foreground">
        {voice.origin.kind === "imported" ? (
          <Trans>
            音色菜单只导出初始录音和转写。其他录音请在「参考版本」中单独导出。
          </Trans>
        ) : (
          <Trans>直接播放保存的录音，无需加载模型。</Trans>
        )}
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
  banner,
  properties,
  reference,
  references,
  audition,
  results,
}: {
  banner?: ReactNode;
  properties?: ReactNode;
  reference?: ReactNode;
  references?: ReactNode;
  audition: ReactNode;
  results?: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-5 py-4">
        {banner}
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
    </div>
  );
}
