import { useRef } from "react";
import { useEffectsEnabled } from "./motion";
import LaserFlow from "./react-bits/LaserFlow";

export default function StudioShot({ src, alt }: { src: string; alt: string }) {
  const surface = useRef<HTMLDivElement>(null);
  const animated = useEffectsEnabled();
  return (
    <div className="studio-shot" ref={surface}>
      <img src={src} width={1980} height={1146} loading="lazy" decoding="async" alt={alt} />
      {animated && (
        <div className="studio-light" aria-hidden="true">
          <LaserFlow
            surfaceRef={surface}
            color="#58d5d0"
            beamPosition={0.5}
            intensity={1.1}
            beamWidth={1.15}
            flare={1.2}
            spread={1.65}
            fog={0.16}
            dust={0.65}
            streaks={0.6}
            dots={0.6}
            speed={0.75}
            pulse={0.65}
            dpr={1}
          />
        </div>
      )}
    </div>
  );
}
