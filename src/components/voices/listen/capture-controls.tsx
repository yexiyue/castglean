import { Trans, useLingui } from "@lingui/react/macro";
import { type Ref, useCallback, useEffect, useState } from "react";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
  SquareIcon,
  XIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldLabel } from "@/components/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Progress } from "@/components/ui/progress";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { commands, type ListenCapture } from "@/lib/bindings";
import { formatClock } from "@/lib/chapter-playback";
import { DialoguePlan, useDialogue } from "./resources";
import { type Control, type Snapshot, useListenRead } from "./session";
import { ListenError } from "./status";

type Mode = "system" | "mic";

function modeOf(id?: string | null): Mode {
  return id?.startsWith("mic:") ? "mic" : "system";
}

export function useCaptureSettings(snapshot: Snapshot, error?: string | null) {
  const { ticket, capture, source } = snapshot;
  const [mode, setMode] = useState<Mode>(capture ? modeOf(source) : "system");
  const [chosen, setChosen] = useState<Partial<Record<Mode, string>>>(
    source ? { [modeOf(source)]: source } : {},
  );
  const [smart, setSmart] = useState(true);
  const [isolate, setIsolate] = useState(true);
  const [prompt, setPrompt] = useState(false);
  const sourceList = useListenRead(
    useCallback(() => commands.listenSources(ticket), [ticket]),
  );
  const dialogue = useDialogue(ticket);
  const isolationReady = dialogue.data?.state === "Ready";
  const needsModel = isolate && !isolationReady;
  const current = capture ? modeOf(source) : mode;
  const sources = sourceList.data?.filter(([id]) => modeOf(id) === current);
  const preferred =
    current === "mic" && sources?.some(([id]) => id === "mic:default")
      ? "mic:default"
      : sources?.[0]?.[0];
  const selected = capture ? source : (chosen[current] ?? preferred);
  // Pin the initial selection for each mode. A refresh or mode switch must
  // never substitute a different device when a chosen one disappears.
  useEffect(() => {
    if (!chosen[current] && selected)
      setChosen((prior) => ({ ...prior, [current]: selected }));
  }, [chosen, current, selected]);
  const output = sources?.find(([id]) => id === selected);
  const refresh = dialogue.refresh;
  useEffect(() => {
    if (error?.startsWith("dialogue_resource")) refresh();
  }, [error, refresh]);
  return {
    mode: current,
    setMode,
    prompt,
    setPrompt,
    output,
    sources,
    sourceList,
    setSource: (id: string) => setChosen({ ...chosen, [current]: id }),
    smart,
    setSmart,
    isolate,
    setIsolate,
    dialogue,
    needsModel,
    ready: !!output && !needsModel,
    isolationReady,
  };
}

type Settings = ReturnType<typeof useCaptureSettings>;

export function CaptureSettings({
  ticket,
  config,
  readOnly,
  working,
  hasClips,
}: {
  ticket: string;
  config: Settings;
  readOnly: boolean;
  working: boolean;
  hasClips: boolean;
}) {
  const { t } = useLingui();
  const [expanded, setExpanded] = useState(false);
  const {
    mode,
    setMode,
    output,
    smart,
    setSmart,
    isolate,
    setIsolate,
    dialogue,
    needsModel,
    prompt,
    setPrompt,
  } = config;
  const mic = mode === "mic";
  const showSettings = !hasClips || expanded || !config.ready;
  const device = (
    <p
      className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
      title={output?.[1]}
    >
      {mic ? t`麦克风` : t`电脑声音`} · {output?.[1] ?? "—"}
    </p>
  );
  const reading = mic && (
    <div className="grid min-w-0 gap-1">
      <Button
        variant="ghost"
        size="xs"
        className="w-fit"
        aria-expanded={prompt}
        onClick={() => setPrompt(!prompt)}
      >
        {prompt ? <ChevronUpIcon /> : <ChevronDownIcon />}
        <Trans>朗读文案</Trans>
      </Button>
      {prompt && (
        <p className="leading-relaxed">
          <Trans>
            推开窗，清晨的阳光正好落在桌上。我翻开昨天没读完的书，慢慢读了起来。
          </Trans>
        </p>
      )}
    </div>
  );
  if (readOnly)
    return (
      <>
        {device}
        {reading}
      </>
    );
  return (
    <>
      <div className="flex min-w-0 items-center gap-1">
        <ToggleGroup
          aria-label={t`录音来源`}
          size="sm"
          variant="outline"
          spacing={0}
          className="min-w-0 flex-1"
          value={[mode]}
          disabled={working}
          onValueChange={([next]) => {
            if (next !== "mic" && next !== "system") return;
            setMode(next);
            setExpanded(true);
          }}
        >
          <ToggleGroupItem
            value="system"
            className="h-auto min-h-7 min-w-0 flex-1 text-xs whitespace-normal"
          >
            <Trans>电脑声音</Trans>
          </ToggleGroupItem>
          <ToggleGroupItem
            value="mic"
            className="h-auto min-h-7 min-w-0 flex-1 text-xs whitespace-normal"
          >
            <Trans>麦克风</Trans>
          </ToggleGroupItem>
        </ToggleGroup>
        {hasClips && config.ready && (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t`录制设置`}
            title={t`录制设置`}
            aria-expanded={showSettings}
            disabled={working}
            onClick={() => setExpanded(!expanded)}
          >
            <SlidersHorizontalIcon />
          </Button>
        )}
      </div>
      {showSettings ? (
        <>
          <DeviceSource config={config} disabled={working} />
          {output && (
            <>
              <p className="text-xs text-muted-foreground">
                {mic
                  ? t`用手机外放台词，靠近麦克风，保持周围安静。`
                  : t`会录下此设备播放的所有声音。请暂停其他音频。`}
              </p>
              {reading}
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                <FieldLabel className="text-xs has-data-checked:bg-transparent">
                  <Checkbox
                    checked={smart}
                    onCheckedChange={setSmart}
                    disabled={working}
                  />
                  <Trans>智能起止</Trans>
                </FieldLabel>
                <FieldLabel className="text-xs has-data-checked:bg-transparent">
                  <Checkbox
                    checked={isolate}
                    onCheckedChange={setIsolate}
                    disabled={working}
                  />
                  <Trans>提取人声</Trans>
                </FieldLabel>
              </div>
              {needsModel ? (
                <DialoguePlan
                  ticket={ticket}
                  dialogue={dialogue}
                  onOriginal={() => setIsolate(false)}
                />
              ) : (
                <p className="text-xs text-muted-foreground">
                  {smart
                    ? t`开始监听后，检测到说话声自动录制，停顿后结束。`
                    : t`点击后立即录制。播放完一句台词后点停止，最长 60 秒。`}
                </p>
              )}
            </>
          )}
        </>
      ) : (
        device
      )}
    </>
  );
}

function DeviceSource({
  config,
  disabled,
}: {
  config: Settings;
  disabled: boolean;
}) {
  const {
    mode,
    output,
    setSource,
    sources,
    sourceList: { error, refresh },
  } = config;
  const { t } = useLingui();
  const mic = mode === "mic";
  if (!sources?.length) {
    if (!sources && !error)
      return (
        <p role="status">
          <Trans>正在检查录音设备…</Trans>
        </p>
      );
    return (
      <>
        {error && !mic ? (
          <ListenError code={error} />
        ) : (
          <p role="alert" className="text-xs text-destructive">
            {mic
              ? t`没有可用的麦克风，请检查连接。`
              : t`没有可用的输出设备。请检查连接，或切换到麦克风。`}
          </p>
        )}
        <Button
          size="sm"
          variant="outline"
          onClick={refresh}
          disabled={disabled}
        >
          <Trans>重新检查设备</Trans>
        </Button>
      </>
    );
  }
  return (
    <div className="flex min-w-0 items-center gap-1">
      <NativeSelect
        size="sm"
        className="min-w-0 flex-1"
        aria-label={mic ? t`输入设备` : t`电脑输出`}
        title={output?.[1]}
        value={output?.[0] ?? ""}
        onChange={(event) => setSource(event.target.value)}
        disabled={disabled}
      >
        {!output && (
          <NativeSelectOption value="" disabled>
            <Trans>请重新选择设备</Trans>
          </NativeSelectOption>
        )}
        {sources.map(([id, name]) => (
          <NativeSelectOption key={id} value={id}>
            {id === "mic:default" ? t`系统默认麦克风` : name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <Button
        aria-label={t`刷新录音设备`}
        title={t`刷新录音设备`}
        size="icon-xs"
        variant="ghost"
        disabled={disabled}
        onClick={refresh}
      >
        <RefreshCwIcon />
      </Button>
    </div>
  );
}

export function CaptureControls({
  capture,
  working,
  act,
  stopButton,
  reading,
  pending,
  offline,
}: {
  capture: ListenCapture;
  working: boolean;
  act: Control;
  stopButton: Ref<HTMLButtonElement>;
  reading: boolean;
  pending: number;
  offline: boolean;
}) {
  const { t } = useLingui();
  const status = capture.stopping
    ? t`正在停止…`
    : capture.waiting
      ? t`等待对白`
      : t`正在录制`;
  return (
    <>
      <div className="grid gap-1.5">
        <div className="flex flex-wrap justify-between gap-1 font-medium">
          <span role="status">{status}</span>
          <span className="tabular-nums">
            {formatClock(capture.ms / 1000)} /{" "}
            {capture.waiting ? "0:30" : "1:00"}
          </span>
        </div>
        <Progress
          aria-label={t`实时音量`}
          value={Math.round((capture.peak ?? 0) * 100)}
        />
        {pending > 0 && (
          <p className="text-xs text-muted-foreground">
            <Trans>后台处理中 · {pending} 段</Trans>
          </p>
        )}
        {!capture.stopping && (
          <p className="text-xs text-muted-foreground">
            {capture.waiting
              ? reading
                ? t`请自然朗读上方文案。`
                : t`现在播放一句台词。没开始？点手动录制。`
              : t`说完可点停止，保留这段录音。`}
          </p>
        )}
      </div>
      <div className="sticky bottom-0 flex flex-wrap gap-1 bg-background py-1">
        {capture.waiting && (
          <Button
            className="flex-1"
            size="sm"
            disabled={working || offline || capture.stopping}
            onClick={() => act({ kind: "manual", capture: capture.id })}
          >
            <Trans>手动录制</Trans>
          </Button>
        )}
        <Button
          ref={stopButton}
          className="flex-1"
          variant={capture.waiting ? "outline" : "default"}
          size="sm"
          disabled={working || capture.stopping}
          onClick={() =>
            act({ kind: "stop", capture: capture.id, discard: false })
          }
        >
          <SquareIcon />
          <Trans>停止</Trans>
        </Button>
        <Button
          variant="ghost"
          size={capture.waiting ? "icon-sm" : "sm"}
          title={t`放弃本段`}
          aria-label={t`放弃本段`}
          disabled={working || capture.stopping}
          onClick={() =>
            act({ kind: "stop", capture: capture.id, discard: true })
          }
        >
          {capture.waiting ? <XIcon /> : <Trans>放弃本段</Trans>}
        </Button>
      </div>
    </>
  );
}
