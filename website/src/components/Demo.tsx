import { useEffect, useRef, useState } from "react";
import { track } from "../stats";
import peaks from "../waveforms.json";

const lines = [
  [
    0,
    "雨停的时候，巷子里只剩下一盏灯。",
    "When the rain stopped, just one light was still on in the alley.",
  ],
  [1, "「你怎么还没走？」", "“You’re still here?”"],
  [2, "「我在等一个人。」", "“I’m waiting for someone.”"],
  [0, "她抬起头，笑了笑。", "She looked up and smiled."],
  [1, "「那个人，是我吗？」", "“Is it me?”"],
] as const;
const recordings = { cast: [0, 1, 2, 3, 4], solo: [0, 5, 6, 3, 7] };
type Mode = keyof typeof recordings;

function Waveform({ clip }: { clip: number }) {
  const samples = peaks[clip];
  const shape = samples
    .map((height, i) => `M${i * 4 + 2} ${21 - height}v${height * 2 + 1}`)
    .join("");
  return (
    <svg aria-hidden="true" viewBox={`0 0 ${samples.length * 4} 42`} preserveAspectRatio="none">
      <path d={shape} stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export default function Demo({ en }: { en: boolean }) {
  const [mode, setMode] = useState<Mode>("cast");
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const uninterrupted = useRef(false);
  const started = useRef(false);
  const failureReported = useRef(false);
  const player = useRef<HTMLAudioElement>(null);
  const meter = useRef<HTMLDivElement>(null);
  const names = en ? ["Narrator", "Lin", "Zhou"] : ["旁白", "阿林", "小舟"];
  const labels = { solo: en ? "One narrator" : "单人朗读", cast: en ? "Full cast" : "多角色" };
  const action = playing
    ? en
      ? "Pause"
      : "暂停"
    : failed
      ? en
        ? "Retry"
        : "重试"
      : en
        ? "Play excerpt"
        : "播放片段";

  useEffect(() => setReady(true), []);
  useEffect(() => {
    if (!playing) return;
    const audio = player.current!;
    const track = meter.current!;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let visible = false;
    let frame = 0;
    function update() {
      if (audio.duration)
        track.style.setProperty("--played", String(audio.currentTime / audio.duration));
      frame = requestAnimationFrame(update);
    }
    function sync() {
      cancelAnimationFrame(frame);
      if (visible && !reduced.matches) update();
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      sync();
    });
    observer.observe(track);
    reduced.addEventListener("change", sync);
    return () => {
      observer.disconnect();
      reduced.removeEventListener("change", sync);
      cancelAnimationFrame(frame);
    };
  }, [playing]);

  function playbackFailed() {
    if (failureReported.current) return;
    failureReported.current = true;
    track("demo_failed", { mode });
    // WebKit and Firefox can leave paused=false after a failed media request.
    player.current?.pause();
    setFailed(true);
    setPlaying(false);
    uninterrupted.current = false;
  }

  function play(i: number, next = mode, restart = true) {
    const audio = player.current!;
    if (restart || !audio.getAttribute("src") || audio.error) {
      meter.current?.style.removeProperty("--played");
      audio.src = `${import.meta.env.BASE_URL}demo/${recordings[next][i]}.mp3`;
    }
    failureReported.current = false;
    setFailed(false);
    setIndex(i);
    const source = audio.src;
    audio.play().catch((e) => {
      if (e.name !== "AbortError" && audio.src === source) playbackFailed();
    });
  }

  function requestPlay(i: number, entry: "play" | "retry" | "line") {
    track("demo_play_requested", { mode, entry });
    // Only an explicit start from the beginning can count as a full listen.
    // A pause, mode change or automatic next line keeps the same play session.
    if (entry !== "play" || !started.current) uninterrupted.current = i === 0;
    play(i, mode, entry !== "play");
  }

  function changeMode(next: Mode) {
    if (mode === next) return;
    const audio = player.current!;
    uninterrupted.current = false;
    setMode(next);
    setFailed(false);
    track("demo_mode_changed", { mode: next });
    if (!audio.paused) play(index, next);
    else {
      audio.removeAttribute("src");
      audio.load();
      meter.current?.style.removeProperty("--played");
    }
  }

  return (
    <section id="listen" className="demo wrap" aria-labelledby="listen-title">
      <img
        className="cover"
        src={import.meta.env.BASE_URL + "demo/alley.svg"}
        width="512"
        height="512"
        loading="lazy"
        alt=""
      />
      <div className="audition">
        <div className="demo-title">
          <h2 id="listen-title">{en ? "The Last Light" : "巷口的灯"}</h2>
          <p>
            {en
              ? "A scene in Mandarin. Switch modes to hear the same line read two ways."
              : "播放时切换读法，听听同一句台词由谁来读。"}
          </p>
        </div>
        <div className="modes" role="group" aria-label={en ? "Narration" : "朗读方式"}>
          {(["solo", "cast"] as const).map((m) => (
            <button
              key={m}
              disabled={!ready}
              aria-pressed={mode === m}
              onClick={() => changeMode(m)}
            >
              {labels[m]}
            </button>
          ))}
        </div>
        <div className="controls">
          <button
            disabled={!ready}
            className="primary"
            aria-label={action}
            title={action}
            onClick={() =>
              player.current!.paused
                ? requestPlay(index, failed ? "retry" : "play")
                : player.current!.pause()
            }
          >
            <svg width="24" height="24" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
              <path
                d={playing ? "M4 2.75h2.5v10.5H4zm5.5 0H12v10.5H9.5z" : "M4 2.75 13 8l-9 5.25z"}
              />
            </svg>
          </button>
          <div ref={meter} className="meter" aria-hidden="true">
            {recordings[mode].map((clip, i) => (
              <div
                key={clip}
                className={i < index ? "past" : i === index ? "now" : ""}
                style={{ flex: peaks[clip].length }}
              >
                <Waveform clip={clip} />
              </div>
            ))}
          </div>
          <span className="position" aria-live="polite">
            {index + 1} / {lines.length}
          </span>
        </div>
        {failed && (
          <p className="error" role="alert">
            {en ? "Couldn’t load the audio. Press play to retry." : "音频加载失败，请点播放重试。"}
          </p>
        )}
        <noscript>
          <p>
            {en
              ? "Enable JavaScript for the interactive player, or play the first line below."
              : "开启 JavaScript 即可切换角色。也可直接播放第一句。"}
          </p>
          <audio controls preload="none" src={import.meta.env.BASE_URL + "demo/0.mp3"} />
        </noscript>
        <div className="lines">
          {lines.map(([role, line, translation], i) => (
            <button
              key={i}
              disabled={!ready}
              aria-current={index === i}
              onClick={() => requestPlay(i, "line")}
            >
              <span className="speaker">{names[mode === "cast" ? role : 0]}</span>
              <span className="speech">
                <span lang="zh-CN">{line}</span>
                {en && <span className="translation">{translation}</span>}
              </span>
              <svg
                width="18"
                height="18"
                viewBox="0 0 16 16"
                fill="currentColor"
                aria-hidden="true"
              >
                <path d="M4 2.75 13 8l-9 5.25z" />
              </svg>
            </button>
          ))}
        </div>
      </div>
      <audio
        ref={player}
        preload="none"
        onPlaying={() => {
          setPlaying(true);
          if (!started.current) {
            started.current = true;
            track("demo_started", { mode });
          }
        }}
        onPause={() => setPlaying(false)}
        onError={() => {
          if (player.current?.getAttribute("src")) playbackFailed();
        }}
        onEnded={() => {
          if (index < lines.length - 1) play(index + 1);
          else {
            setPlaying(false);
            setIndex(0);
            player.current!.removeAttribute("src");
            meter.current?.style.removeProperty("--played");
            if (uninterrupted.current) track("demo_completed", { mode });
            started.current = false;
            uninterrupted.current = false;
          }
        }}
      />
    </section>
  );
}
