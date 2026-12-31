import { Trans, useLingui } from "@lingui/react/macro";
import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Disclosure } from "@/components/disclosure";
import { InlineModelPrompt } from "@/components/models/inline-model-prompt";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { useLlmConnections } from "@/hooks/use-llm-connections";
import { useModelResources } from "@/hooks/use-model-resources";
import { commands, type VoiceAnalysis } from "@/lib/bindings";
import { analysisCapability, findModel } from "@/lib/models";
import { descriptionTarget, sameTarget } from "./description-target";
import { type ListenBatch, type ListenClip, validText } from "./listen-batch";
import { VoiceAnalysisLine } from "./voice-analysis";

type Props = {
  batch: ListenBatch;
  disabled: boolean;
  onChange: () => void;
};

// The mutable batch outlives the editor. A manual edit (even clearing the
// field or typing a default verbatim) permanently opts out of auto-fill.
const drafts = new WeakMap<
  ListenBatch,
  { audio: string; text: string } | null
>();

function reference(batch: ListenBatch) {
  const find = (id: string) =>
    batch.rows.find(({ clip }) => clip.id === id)?.clip;
  return find(batch.primary) ?? find(batch.active);
}

export function CloneDescription(props: Props) {
  const clip = reference(props.batch);
  if (!clip) return null;
  return (
    <DescriptionEditor
      key={clip.selected.audio}
      batch={props.batch}
      disabled={props.disabled}
      onChange={props.onChange}
      clip={clip}
    />
  );
}

function DescriptionEditor({
  batch,
  disabled,
  onChange,
  clip,
}: Props & { clip: ListenClip }) {
  const { t, i18n } = useLingui();
  const id = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const audio = clip.selected.audio;
  const { snapshot, failed } = useLlmConnections();
  const target = descriptionTarget(failed ? null : snapshot);
  const [consent, setConsent] = useState<typeof target>(null);
  const online = sameTarget(consent, target);
  const [analysis, setAnalysis] = useState<VoiceAnalysis | null>();
  const {
    entries,
    refresh,
    error: catalogError,
  } = useModelResources("analysis");
  const gender = findModel(entries, "voice-analysis/speaker-gender");
  const age = findModel(entries, "voice-analysis/speaker-age");
  const genderReady = gender?.resource === "Ready";
  const ageReady = age?.resource === "Ready";
  const measurement = useRef<{
    genderReady: boolean;
    ageReady: boolean;
    result: Promise<VoiceAnalysis | null>;
  } | null>(null);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState(false);
  const [notice, setNotice] = useState("");
  const request = useRef(0);
  const traits = [
    t`温暖柔和`,
    t`低沉浑厚`,
    t`清亮通透`,
    t`沉稳克制`,
    t`轻快活泼`,
    t`语速舒缓`,
  ];

  function invalidate() {
    request.current++;
    setGenerating(false);
    setError(false);
    setNotice("");
  }

  // Returning to a previous provider must not resurrect its consent.
  useLayoutEffect(() => {
    if (consent && !online) {
      setConsent(null);
      request.current++;
      setGenerating(false);
      setNotice("");
    }
  }, [consent, online]);

  function edit(text: string) {
    invalidate();
    drafts.set(batch, null);
    batch.description = text;
    onChange();
  }

  async function generate(measured: VoiceAnalysis | null, automatic: boolean) {
    if (disabled || batch.plan || reference(batch)?.selected.audio !== audio)
      return;
    const before = batch.description;
    const seq = ++request.current;
    const transmit = !automatic && online;
    const transcript = transmit
      ? Array.from(clip.transcript.trim()).slice(0, 120).join("") || null
      : null;
    setGenerating(true);
    setError(false);
    setNotice("");
    try {
      const result = await commands.describeVoiceReferenceAudio(
        audio,
        measured,
        transcript,
        automatic ? [] : traits.filter((trait) => before.includes(trait)),
        i18n.locale,
        transmit ? consent : null,
      );
      if (
        seq !== request.current ||
        batch.plan ||
        reference(batch)?.selected.audio !== audio ||
        (transmit && reference(batch)?.transcript !== clip.transcript) ||
        batch.description !== before
      )
        return;
      drafts.set(batch, automatic ? { audio, text: result.description } : null);
      batch.description = result.description;
      if (result.llm_fallback)
        setNotice(t`AI 描述生成暂不可用，已根据录音分析生成基础描述。`);
      else if (result.source === "llm")
        setNotice(t`已结合录音分析与 AI 生成描述，可按听感微调。`);
      onChange();
    } catch {
      if (seq === request.current) setError(true);
    } finally {
      if (seq === request.current) setGenerating(false);
    }
  }

  const autoFill = useEffectEvent((measured: VoiceAnalysis) => {
    const previous = drafts.get(batch);
    const text = batch.description;
    const eligible =
      previous === undefined
        ? !text.trim() || text === t`听声克隆` || text === t`我的声音`
        : previous && previous.audio !== audio && previous.text === text;
    if (eligible && !generating) void generate(measured, true);
  });

  // A catalog update must not cancel an explicit description request.
  useEffect(() => {
    if (disabled) setGenerating(false);
    return () => {
      request.current++;
    };
  }, [disabled]);

  useEffect(() => {
    if (disabled) return;
    let cancelled = false;
    // Reuse the measurement across busy states and StrictMode replays.
    if (
      !measurement.current ||
      (genderReady && !measurement.current.genderReady) ||
      (ageReady && !measurement.current.ageReady)
    ) {
      measurement.current = {
        genderReady,
        ageReady,
        result: commands.analyzeVoiceReferenceAudio(audio).catch(() => null),
      };
    }
    void measurement.current.result.then((measured) => {
      if (cancelled) return;
      setAnalysis(measured);
      if (measured) autoFill(measured);
    });
    return () => {
      cancelled = true;
    };
  }, [audio, disabled, genderReady, ageReady]);

  const valid = validText(batch.description);
  const index = batch.rows.findIndex((row) => row.clip.id === clip.id) + 1;
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-2">
          <FieldLabel htmlFor={id}>
            <Trans>声音描述</Trans>
          </FieldLabel>
          {batch.rows.length > 1 && (
            <span className="text-xs text-muted-foreground">
              <Trans>第 {index} 段</Trans>
              {batch.primary === clip.id && (
                <>
                  {" "}
                  · <Trans>默认参考</Trans>
                </>
              )}
            </span>
          )}
        </div>
        {!disabled && (analysis === undefined || generating) ? (
          <span role="status" className="text-xs text-muted-foreground">
            {generating ? (
              <Trans>正在生成描述…</Trans>
            ) : (
              <Trans>正在分析音色…</Trans>
            )}
          </span>
        ) : (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={disabled}
            onClick={() => void generate(analysis ?? null, false)}
          >
            {online ? <Trans>AI 生成描述</Trans> : <Trans>自动生成描述</Trans>}
          </Button>
        )}
      </div>
      <Textarea
        ref={input}
        id={id}
        rows={2}
        className="max-h-32 min-h-14 text-sm"
        disabled={disabled}
        required
        aria-invalid={!valid}
        aria-describedby={valid ? undefined : `${id}-error`}
        placeholder={t`例如，温和沉稳的女声，适合旁白或讲述。`}
        value={batch.description}
        onChange={(event) => edit(event.target.value)}
      />
      {!valid && (
        <p id={`${id}-error`} role="alert" className="text-xs text-destructive">
          <Trans>请输入声音描述，最多 16384 字节。</Trans>
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          <Trans>自动生成声音描述失败，请重试或手动填写。</Trans>
        </p>
      )}
      {notice && (
        <p role="status" className="text-xs text-muted-foreground">
          {notice}
        </p>
      )}
      <Disclosure title={<Trans>声音特征与描述选项</Trans>}>
        <div className="mt-2 grid min-w-0 gap-3">
          <VoiceAnalysisLine row={analysis} />
          <div className="flex flex-wrap gap-1.5">
            {traits.map((trait) => (
              <Button
                key={trait}
                type="button"
                size="xs"
                variant="outline"
                disabled={disabled || batch.description.includes(trait)}
                onClick={() => {
                  const text = batch.description;
                  const separator =
                    !text || /[\s，。！？、,.!?]$/u.test(text)
                      ? ""
                      : i18n.locale.startsWith("zh")
                        ? "，"
                        : ", ";
                  edit(text + separator + trait);
                  input.current?.focus();
                }}
              >
                {trait}
              </Button>
            ))}
          </div>
          {target && (
            <FieldLabel
              htmlFor={`${id}-online`}
              className="items-start gap-2 text-xs leading-5 font-normal text-muted-foreground has-data-checked:bg-transparent dark:has-data-checked:bg-transparent"
            >
              <Checkbox
                id={`${id}-online`}
                checked={online}
                disabled={disabled}
                onCheckedChange={(checked) => {
                  setConsent(checked ? target : null);
                  if (!checked) invalidate();
                }}
              />
              <Trans>
                允许点击 AI 生成描述时向已配置的语言模型发送逐字稿前 120
                字、所选特征、音高、语调、频谱和估计的年龄段与性别。不发送录音或声纹。
              </Trans>
            </FieldLabel>
          )}
          {!disabled &&
            analysis &&
            !catalogError &&
            [
              !analysis.gender_checked && gender,
              !analysis.age_checked && age,
            ].map(
              (entry) =>
                entry && (
                  <InlineModelPrompt
                    key={entry.model}
                    entry={entry}
                    label={t(analysisCapability(entry))}
                    onReady={() => void refresh()}
                  />
                ),
            )}
        </div>
      </Disclosure>
    </div>
  );
}
