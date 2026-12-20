import { Trans } from "@lingui/react/macro";
import type { OfficialVoice } from "@/lib/bindings";

type License = Pick<OfficialVoice, "attribution" | "terms">;

export function sharedLicense(voices: (License | null | undefined)[]) {
  const first = voices[0];
  return first &&
    voices.every(
      (v) => v?.attribution === first.attribution && v.terms === first.terms,
    )
    ? first
    : undefined;
}

export function voiceModelName(id: string) {
  switch (id) {
    case "qwen/1.7b-base":
      return "Qwen3-TTS 1.7B Base";
    case "voxcpm/2b-q8_0":
      return "VoxCPM2 2B Q8";
    default:
      return id;
  }
}

export function isNoncommercialLicense(license: License) {
  // Never substitute the translation of this edition for different legal terms.
  return (
    license.attribution === "CastGlean" &&
    license.terms ===
      "仅限非商业用途。允许公开分发、试听、参考克隆与合成，须署名 CastGlean 并标明 AI 合成。禁止冒充他人、诈骗或传播虚假信息。"
  );
}

export function VoiceTerms({ license }: { license: License }) {
  return (
    <p className="text-xs leading-5 wrap-anywhere text-muted-foreground">
      {isNoncommercialLicense(license) ? (
        <Trans>
          仅限非商业用途。允许公开分发、试听、参考克隆与合成，须署名 CastGlean
          并标明 AI 合成。禁止冒充他人、诈骗或传播虚假信息。
        </Trans>
      ) : (
        <>
          {license.attribution} · {license.terms}
        </>
      )}
    </p>
  );
}
