import ParticleRays from "./react-bits/ParticleRays";
import { setBackdropReady, toggleMotion, useMotion } from "./motion";

export default function HeroBackdrop({ en }: { en: boolean }) {
  const motion = useMotion();
  const paused = motion === "paused";
  const ready = paused || motion === "play";
  const label = paused
    ? en
      ? "Resume animation"
      : "继续动画"
    : en
      ? "Pause animation"
      : "暂停动画";
  return (
    <>
      <div className="hero-backdrop" aria-hidden="true">
        <div className="rays-frame" data-live={ready}>
          {motion !== "reduce" && (
            <ParticleRays
              color="#78bfc9"
              particleColor="#cfedef"
              intensity={0.72}
              spread={1.65}
              length={1.05}
              angle={-6}
              rayCount={14}
              particleCount={5400}
              particleSize={0.86}
              speed={0.48}
              sparkle={0.45}
              rippleStrength={0.24}
              intro={false}
              paused={paused}
              onReadyChange={setBackdropReady}
            />
          )}
        </div>
      </div>
      {ready && (
        <button
          type="button"
          className="motion-toggle"
          aria-label={label}
          title={label}
          onClick={toggleMotion}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <path d={paused ? "M4 2.75 13 8l-9 5.25z" : "M4 2.75h2.5v10.5H4zm5.5 0H12v10.5H9.5z"} />
          </svg>
        </button>
      )}
    </>
  );
}
