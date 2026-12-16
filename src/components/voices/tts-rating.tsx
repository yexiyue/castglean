import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useEffectEvent, useState } from "react";
import { ThumbsDownIcon, ThumbsUpIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Toggle } from "@/components/ui/toggle";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { Rating } from "@/lib/bindings";

export function TtsRatingButtons({
  rating,
  pending,
  onChange,
}: {
  rating: Rating | null;
  pending: boolean;
  onChange: (rating: Rating | null) => void;
}) {
  const { t } = useLingui();
  const disliked = rating !== null && rating !== "like";
  const reasons = [
    {
      value: "dislike",
      label: <Trans>不指定原因</Trans>,
      text: t`不指定原因`,
    },
    {
      value: "voice_fit",
      label: <Trans>声音不贴角色</Trans>,
      text: t`声音不贴角色`,
    },
    {
      value: "pronunciation",
      label: <Trans>读错或有杂音</Trans>,
      text: t`读错或有杂音`,
    },
    {
      value: "too_slow",
      label: <Trans>生成等太久</Trans>,
      text: t`生成等太久`,
    },
  ];
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Tooltip>
        <TooltipTrigger
          render={
            <Toggle
              className="size-6 min-w-6 p-0 text-muted-foreground aria-pressed:bg-foreground/10 aria-pressed:text-foreground [&_svg]:size-3"
              aria-label={t({
                comment: "Rate this synthesized audio positively",
                message: "赞",
              })}
              pressed={rating === "like"}
              disabled={pending}
              onPressedChange={(pressed) => onChange(pressed ? "like" : null)}
            />
          }
        >
          <ThumbsUpIcon />
        </TooltipTrigger>
        <TooltipContent>
          <Trans comment="Rate this synthesized audio positively">赞</Trans>
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger
          render={
            <Toggle
              className="size-6 min-w-6 p-0 text-muted-foreground aria-pressed:bg-foreground/10 aria-pressed:text-foreground [&_svg]:size-3"
              aria-label={t({
                comment: "Rate this synthesized audio negatively",
                message: "踩",
              })}
              pressed={disliked}
              disabled={pending}
              onPressedChange={(pressed) =>
                onChange(pressed ? "dislike" : null)
              }
            />
          }
        >
          <ThumbsDownIcon />
        </TooltipTrigger>
        <TooltipContent>
          <Trans comment="Rate this synthesized audio negatively">踩</Trans>
        </TooltipContent>
      </Tooltip>
      {disliked && (
        <Select
          items={reasons.map(({ value, text }) => ({ value, label: text }))}
          value={rating}
          onValueChange={(value) => {
            if (
              value === "dislike" ||
              value === "voice_fit" ||
              value === "pronunciation" ||
              value === "too_slow"
            )
              onChange(value);
          }}
        >
          <SelectTrigger size="sm" aria-label={t`点踩原因`} className="w-28">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {reasons.map((reason) => (
                <SelectItem key={reason.value} value={reason.value}>
                  {reason.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      )}
    </div>
  );
}

export function TtsArtifactRating({
  read,
  write,
}: {
  read: () => Promise<Rating | null>;
  write: (rating: Rating | null) => Promise<unknown>;
}) {
  const readRating = useEffectEvent(read);
  const [rating, setRating] = useState<Rating | null>();
  const [readAttempt, setReadAttempt] = useState(0);
  const [pending, setPending] = useState(true);
  const [failed, setFailed] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: A read retry refreshes the same artifact.
  useEffect(() => {
    let current = true;
    setPending(true);
    setFailed(false);
    void readRating()
      .then((value) => {
        if (current) setRating(value);
      })
      .catch(() => {
        if (current) setFailed(true);
      })
      .finally(() => {
        if (current) setPending(false);
      });
    return () => {
      current = false;
    };
  }, [readAttempt]);
  async function save(next: Rating | null) {
    setPending(true);
    setFailed(false);
    try {
      await write(next);
      setRating(next);
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {rating !== undefined && (
        <TtsRatingButtons
          rating={rating}
          pending={pending}
          onChange={(next) => void save(next)}
        />
      )}
      {rating === undefined && failed && (
        <Button
          size="xs"
          variant="outline"
          onClick={() => setReadAttempt((attempt) => attempt + 1)}
        >
          <Trans>重新读取评价</Trans>
        </Button>
      )}
      {failed && (
        <p role="alert" className="text-xs text-destructive">
          <Trans>无法读取或保存评价，请重试。</Trans>
        </p>
      )}
    </div>
  );
}
