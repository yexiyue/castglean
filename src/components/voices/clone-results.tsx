import { Trans, useLingui } from "@lingui/react/macro";
import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { commands, type CloneFavorite, type StudioJob } from "@/lib/bindings";
import {
  cloneModelCode,
  type CloneAnalyticsEvents,
} from "@/lib/clone-analytics";
import { useWorkspaceState } from "@/lib/desktop-session";
import { captureAnalyticsEvent } from "@/lib/telemetry";
import { synthesisDeviceLabel } from "@/lib/models";
import { InlineVoicePreview } from "./inline-voice-preview";
import { AuditionText } from "./audition-text";

type Feedback = CloneAnalyticsEvents["voice_clone_feedback_submitted"];
type Review = {
  heard?: boolean;
  rating?: Feedback["rating"];
  reason?: Feedback["reason"];
  sent?: boolean;
};
type Reviews = Record<number, Review>;
const Favorites = createContext<{
  items: CloneFavorite[];
  pending: boolean;
  save: (job: number) => Promise<boolean>;
} | null>(null);

export function CloneFavorites({
  enabled,
  children,
}: {
  enabled: boolean;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const [items, setItems] = useState<CloneFavorite[]>([]);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState("");
  const lock = useRef(false);
  const generation = useRef(0);
  const read = useCallback(async () => {
    if (lock.current) return;
    const seq = ++generation.current;
    setPending(true);
    try {
      const rows = await commands.listCloneFavorites();
      if (seq !== generation.current) return;
      setItems(rows);
      setFailed(false);
    } catch {
      if (seq === generation.current) setFailed(true);
    } finally {
      if (seq === generation.current) setPending(false);
    }
  }, []);
  useEffect(() => {
    if (enabled) void read();
    return () => {
      generation.current++;
    };
  }, [enabled, read]);
  if (!enabled) return children;
  const mutate = async (job: number | null, id: string) => {
    if (lock.current || pending) return false;
    lock.current = true;
    setPending(true);
    try {
      if (job !== null) {
        const item = await commands.saveCloneFavorite(job);
        setItems((rows) => [item, ...rows.filter((row) => row.id !== item.id)]);
      } else {
        await commands.deleteCloneFavorite(id);
        setRemoving("");
        setItems((rows) => rows.filter((row) => row.id !== id));
      }
      return true;
    } catch {
      setFailed(true);
      return false;
    } finally {
      lock.current = false;
      setPending(false);
    }
  };
  const size = (
    items.reduce((sum, row) => sum + row.bytes, 0) / 1048576
  ).toFixed(1);
  return (
    <Favorites.Provider
      value={{ items, pending, save: (job) => mutate(job, "") }}
    >
      {failed && (
        <div role="alert" className="text-xs text-destructive">
          <Trans>无法读取或更新本机收藏，请检查存储空间后重试。</Trans>{" "}
          <Button
            size="xs"
            variant="outline"
            disabled={pending}
            onClick={() => void read()}
          >
            <Trans>重新读取</Trans>
          </Button>
        </div>
      )}
      {items.length > 0 && (
        <div className="min-w-0 border-b pb-2">
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <Trans>收藏的试听</Trans> · {items.length} · {size} MiB
          </Button>
          {open && (
            <div className="max-h-80 divide-y overflow-y-auto">
              {items.map((row) => (
                <div
                  key={row.id}
                  className="flex min-w-0 flex-col gap-2 py-3 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong className="min-w-0 wrap-anywhere">
                      {row.name}
                    </strong>
                    <span className="text-muted-foreground">
                      {row.backend} / {row.model} ·{" "}
                      {synthesisDeviceLabel(row.device)}
                    </span>
                  </div>
                  <AuditionText text={row.text} />
                  <InlineVoicePreview
                    name={row.name}
                    label={t`播放收藏`}
                    loadAudio={() => commands.playCloneFavorite(row.id)}
                    disabled={pending}
                  />
                  {removing === row.id ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Trans>仅删除此条收藏的合成音频和记录。</Trans>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={pending}
                        onClick={() => setRemoving("")}
                      >
                        <Trans>取消</Trans>
                      </Button>
                      <Button
                        size="xs"
                        variant="destructive"
                        disabled={pending}
                        onClick={() => void mutate(null, row.id)}
                      >
                        <Trans>确认删除</Trans>
                      </Button>
                    </div>
                  ) : (
                    <Button
                      className="self-end"
                      size="xs"
                      variant="ghost"
                      onClick={() => setRemoving(row.id)}
                    >
                      <Trans>删除收藏</Trans>
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {children}
    </Favorites.Provider>
  );
}

export function useCloneReviews(candidate: string | undefined) {
  return useWorkspaceState<Reviews>("voices", `clone-reviews:${candidate}`, {});
}
export function CloneResultActions({
  job,
  review,
  update,
  other,
  preferred,
  prefer,
}: {
  job: StudioJob;
  review: Review;
  update: (value: Review) => void;
  other?: StudioJob;
  preferred: boolean;
  prefer: () => void;
}) {
  const { t } = useLingui();
  const favorites = useContext(Favorites);
  const [confirm, setConfirm] = useState(false);
  const [failed, setFailed] = useState(false);
  if (
    !favorites ||
    job.request.kind !== "audition" ||
    job.state !== "Succeeded" ||
    !job.audio
  )
    return null;
  const saved = favorites.items.some((item) => item.id === job.audio);
  const model = cloneModelCode(job.request);
  const reasons: Partial<Record<NonNullable<Feedback["reason"]>, string>> =
    review.rating === "up"
      ? {
          similar: t`像原声`,
          natural: t`自然`,
          listenable: t`适合长听`,
          expressive: t`表现力好`,
          other: t`其他`,
        }
      : {
          dissimilar: t`不像原声`,
          noise: t`有杂音`,
          unnatural: t`不自然`,
          pace: t`语速不合适`,
          pronunciation: t`读音有误`,
          emotion: t`情绪不合适`,
          unstable: t`不稳定`,
          slow: t`生成太慢`,
          other: t`其他`,
        };
  return (
    <div className="flex flex-col gap-2 text-xs">
      <div className="flex flex-wrap items-center gap-1">
        <Button
          size="xs"
          variant="outline"
          disabled={saved || favorites.pending}
          onClick={() => setConfirm(!confirm)}
        >
          {saved ? t`已收藏` : t`收藏试听`}
        </Button>
        {review.heard &&
          !review.sent &&
          (["up", "down"] as const).map((value) => (
            <Button
              key={value}
              size="xs"
              variant={review.rating === value ? "secondary" : "ghost"}
              aria-pressed={review.rating === value}
              onClick={() =>
                update({
                  rating: review.rating === value ? undefined : value,
                  reason: undefined,
                })
              }
            >
              {value === "up" ? t`满意` : t`不满意`}
            </Button>
          ))}
        {review.sent && (
          <span role="status" className="text-muted-foreground">
            <Trans>已评价</Trans>
          </span>
        )}
        {review.heard && (other || preferred) && (
          <Button
            size="xs"
            variant="ghost"
            aria-pressed={preferred}
            disabled={preferred}
            onClick={prefer}
          >
            {preferred ? t`当前偏好` : t`更喜欢这条`}
          </Button>
        )}
      </div>
      {confirm && !saved && (
        <div className="flex flex-wrap items-center gap-2">
          <Trans>在本机保存合成音频、名称、试听文本和模型信息。</Trans>
          <Button
            size="xs"
            disabled={favorites.pending}
            onClick={async () => {
              const ok = await favorites.save(job.id);
              setFailed(!ok);
              if (ok) setConfirm(false);
            }}
          >
            <Trans>确认收藏</Trans>
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              setConfirm(false);
              setFailed(false);
            }}
          >
            <Trans>取消</Trans>
          </Button>
          {failed && (
            <span role="alert">
              <Trans>收藏失败，请重试。</Trans>
            </span>
          )}
        </div>
      )}
      {review.rating && !review.sent && (
        <div className="flex flex-wrap items-center gap-2">
          <NativeSelect
            aria-label={t`评价原因`}
            value={review.reason ?? ""}
            onChange={(e) =>
              update({
                reason: (e.target.value || undefined) as Feedback["reason"],
              })
            }
          >
            <option value="">{t`选择原因（可选）`}</option>
            {Object.entries(reasons).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </NativeSelect>
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              if (!review.rating) return;
              captureAnalyticsEvent("voice_clone_feedback_submitted", {
                model,
                rating: review.rating,
                reason: review.reason,
              });
              update({ sent: true });
            }}
          >
            <Trans>提交评价</Trans>
          </Button>
        </div>
      )}
    </div>
  );
}
