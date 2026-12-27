import { useRef, useState } from "react";
import { track } from "../stats";
const lines = [
  [0, "雨停的时候，巷子里只剩下一盏灯。"],
  [1, "「你怎么还没走？」"],
  [2, "「我在等一个人。」"],
  [0, "她抬起头，笑了笑。"],
  [1, "「那个人，是我吗？」"],
] as const;
export default function Demo({ en }: { en: boolean }) {
  const [cast, setCast] = useState(true),
    [index, setIndex] = useState(0),
    [playing, setPlaying] = useState(false),
    [failed, setFailed] = useState(false);
  const uninterrupted = useRef(false),
    started = useRef(false);
  const player = useRef<HTMLAudioElement>(null);
  const names = en ? ["Narrator", "Lin", "Zhou"] : ["旁白", "阿林", "小舟"];
  const labels = en ? ["Solo", "Full cast"] : ["单人朗读", "多角色演绎"];
  const url = (i: number, c: boolean) =>
    import.meta.env.BASE_URL + "demo/" + (c ? i : [0, 5, 6, 3, 7][i]) + ".mp3";
  const mode = cast ? "cast" : "solo";
  function play(i: number, c = cast, restart = true) {
    const audio = player.current!;
    if (i === 0 && (restart || !audio.getAttribute("src"))) {
      uninterrupted.current = true;
      started.current = false;
    }
    setFailed(false);
    setIndex(i);
    if (restart || !audio.getAttribute("src")) audio.src = url(i, c);
    audio.play().catch((e) => {
      if (e.name !== "AbortError") {
        setFailed(true);
        setPlaying(false);
      }
    });
  }
  return (
    <section id="listen" className="demo">
      <div className="modes">
        {labels.map((l, i) => (
          <button
            key={l}
            aria-pressed={cast === !!i}
            onClick={() => {
              if (cast === !!i) return;
              uninterrupted.current = false;
              setCast(!!i);
              track("demo_mode_changed", { mode: i ? "cast" : "solo" });
              if (!player.current!.paused) play(index, !!i);
              else player.current!.removeAttribute("src");
            }}
          >
            {l}
          </button>
        ))}
      </div>
      <div className="lines" lang="zh-CN">
        {lines.map(([role, line], i) => (
          <button
            key={i}
            aria-current={index === i}
            onClick={() => {
              uninterrupted.current = false;
              play(i);
            }}
          >
            <span>{names[cast ? role : 0]}</span>
            {line}
          </button>
        ))}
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
        onEnded={() => {
          if (index < 4) play(index + 1);
          else {
            setIndex(0);
            player.current!.removeAttribute("src");
            if (uninterrupted.current) track("demo_completed", { mode });
            started.current = false;
            uninterrupted.current = false;
          }
        }}
      />
      <div className="controls">
        <button
          className="primary"
          onClick={() =>
            !player.current!.paused ? player.current!.pause() : play(index, cast, false)
          }
        >
          {playing ? (en ? "Ⅱ Pause" : "Ⅱ 暂停") : en ? "▶ Listen" : "▶ 播放试听"}
        </button>
        <small aria-live="polite">
          {failed
            ? en
              ? "Playback failed. Retry."
              : "播放失败，请重试"
            : (en ? "Mandarin · AI voices" : "原创片段 · AI 合成") + "　" + (index + 1) + " / 5"}
        </small>
      </div>
    </section>
  );
}
