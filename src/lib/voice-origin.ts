import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { LibraryVoice, VoiceOrigin } from "@/lib/bindings";

export type VoiceOriginFilter = "all" | "official" | "personal";

export function officialGroupLabel(group: string, i18n: I18n): string {
  switch (group) {
    case "narrator":
      return i18n._(msg`旁白`);
    case "young-m":
      return i18n._(msg`青年男声`);
    case "young-f":
      return i18n._(msg`青年女声`);
    case "mature-m":
      return i18n._(msg`成熟男声`);
    case "mature-f":
      return i18n._(msg`成熟女声`);
    case "special":
      return i18n._(msg`特色角色`);
    default:
      return group;
  }
}

export function voiceOriginCategory(
  origin: VoiceOrigin,
): "official" | "personal" {
  return origin.kind === "official" ? "official" : "personal";
}

export function voiceOriginLabel(origin: VoiceOrigin, i18n: I18n): string {
  switch (origin.kind) {
    case "official":
      return i18n._(msg`官方 · ${officialGroupLabel(origin.group, i18n)}`);
    case "designed":
      return i18n._(msg`文字设计`);
    case "imported":
      return i18n._(msg`导入录音`);
  }
}

export function voiceOriginDetail(origin: VoiceOrigin): string | null {
  switch (origin.kind) {
    case "official":
      return origin.official_id;
    case "designed":
      return origin.engine;
    case "imported":
      return null;
  }
}

export function voiceMatchesOriginFilter(
  voice: LibraryVoice,
  filter: VoiceOriginFilter,
): boolean {
  if (filter === "all") return true;
  return voiceOriginCategory(voice.origin) === filter;
}

export function voiceOriginSearchText(origin: VoiceOrigin, i18n: I18n): string {
  const terms = [voiceOriginLabel(origin, i18n), voiceOriginDetail(origin)];
  if (origin.kind === "official") {
    terms.push(i18n._(msg`官方音色`), origin.group, ...origin.models);
  }
  return terms.filter(Boolean).join(" ");
}
