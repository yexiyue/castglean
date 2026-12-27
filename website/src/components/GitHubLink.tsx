import { useMotion } from "./motion";
import StarBorder from "./react-bits/StarBorder";

export default function GitHubLink({
  href,
  featured = false,
}: {
  href: string;
  featured?: boolean;
}) {
  const motion = useMotion();
  return (
    <StarBorder
      as="a"
      href={href}
      aria-label="Star on GitHub"
      title="Star on GitHub"
      className="button github"
      animated={motion === "play" || motion === "interactive"}
      hover={featured && motion === "play" ? "lap" : "reveal"}
      sparkle
      clickPulse
      duration={4.6}
      radius={10}
      glow={0.78}
      thickness={1.4}
      trailLength={0.42}
      color="#befff6"
      trailColor="#5cbecd"
      backgroundColor="var(--surface)"
      borderColor="var(--control)"
      textColor="var(--ink)"
    >
      <svg
        viewBox="0 0 24 24"
        width="17"
        height="17"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="m12 2 3.05 6.2 6.85 1-4.95 4.82 1.17 6.8L12 17.6l-6.12 3.22 1.17-6.8L2.1 9.2l6.85-1L12 2Z" />
      </svg>
      <span>
        <span className="github-label">Star on </span>GitHub
      </span>
    </StarBorder>
  );
}
