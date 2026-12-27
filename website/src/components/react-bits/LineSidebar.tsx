/* Adapted from https://reactbits.dev/r/LineSidebar-TS-CSS.json
 * © 2026 David Haz · MIT + Commons Clause · see public/react-bits-license.txt */

import { useRef, useState, useCallback, useEffect } from "react";
import "./LineSidebar.css";

type Step = { id: string; label: string };

export default function LineSidebar({ items, label }: { items: Step[]; label: string }) {
  const listRef = useRef<HTMLUListElement>(null);
  const itemRefs = useRef<(HTMLLIElement | null)[]>([]);
  const targetsRef = useRef<number[]>([]);
  const currentRef = useRef<number[]>([]);
  const rafRef = useRef<number | null>(null);
  const lastRef = useRef(0);
  const activeRef = useRef(0);
  const reduced = useRef(false);
  const [activeIndex, setActiveIndex] = useState(0);

  // Use native anchors so links can be copied, opened directly, or used without scripts.
  useEffect(() => {
    const steps = items.map(({ id }) => document.getElementById(id));
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    function update() {
      reduced.current = preference.matches;
      const readingLine = Math.min(window.innerHeight * 0.32, 280);
      const atBottom =
        window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
      const target = steps.findIndex(
        (el) => el?.matches(":target") && el.getBoundingClientRect().top >= 0,
      );
      let current = 0;
      steps.forEach((el, i) => {
        if (el && el.getBoundingClientRect().top <= readingLine) current = i;
      });
      // The last few anchors may all scroll to the same position.
      if (atBottom) current = target >= 0 ? target : steps.length - 1;
      setActiveIndex(current);
    }
    update();
    const events = new AbortController();
    const options = { passive: true, signal: events.signal };
    window.addEventListener("scroll", update, options);
    window.addEventListener("hashchange", update, options);
    window.addEventListener("resize", update, options);
    preference.addEventListener("change", update, options);
    return () => events.abort();
  }, [items]);

  // Single rAF loop that eases every item's --effect toward its target using
  // frame-rate independent exponential smoothing, so color, shift and scale
  // all move together without staggering CSS transitions.
  const runFrame = useCallback((now: number) => {
    const dt = Math.min((now - lastRef.current) / 1000, 0.05);
    lastRef.current = now;
    const k = reduced.current ? 1 : 1 - Math.exp(-dt / 0.085);

    let moving = false;
    const items = itemRefs.current;
    for (let i = 0; i < items.length; i++) {
      const el = items[i];
      if (!el) continue;
      const target = Math.max(targetsRef.current[i] || 0, activeRef.current === i ? 1 : 0);
      const cur = currentRef.current[i] || 0;
      const next = cur + (target - cur) * k;
      const settled = Math.abs(target - next) < 0.0015;
      const value = settled ? target : next;
      currentRef.current[i] = value;
      el.style.setProperty("--effect", value.toFixed(4));
      if (!settled) moving = true;
    }

    rafRef.current = moving ? requestAnimationFrame(runFrame) : null;
  }, []);

  const startLoop = useCallback(() => {
    if (rafRef.current != null) return;
    lastRef.current = performance.now();
    rafRef.current = requestAnimationFrame(runFrame);
  }, [runFrame]);

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLUListElement>) => {
      const list = listRef.current;
      if (!list) return;
      const rect = list.getBoundingClientRect();
      const pointerY = e.clientY - rect.top;
      if (e.pointerType === "touch") return;
      const items = itemRefs.current;
      for (let i = 0; i < items.length; i++) {
        const el = items[i];
        if (!el) continue;
        const distance = Math.abs(pointerY - el.offsetTop - el.offsetHeight / 2);
        const p = Math.max(0, 1 - distance / 84);
        targetsRef.current[i] = p * p * (3 - 2 * p);
      }
      startLoop();
    },
    [startLoop],
  );

  const handlePointerLeave = useCallback(() => {
    targetsRef.current = targetsRef.current.map(() => 0);
    startLoop();
  }, [startLoop]);

  useEffect(() => {
    activeRef.current = activeIndex;
    startLoop();
  }, [activeIndex, startLoop]);

  useEffect(
    () => () => {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    },
    [],
  );

  return (
    <nav className="line-sidebar" aria-label={label}>
      <ul
        ref={listRef}
        className="line-sidebar__list"
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
      >
        {items.map(({ id, label }, index) => (
          <li
            key={id}
            ref={(el) => {
              itemRefs.current[index] = el;
            }}
            className="line-sidebar__item"
          >
            <a href={`#${id}`} aria-current={activeIndex === index ? "location" : undefined}>
              <span className="line-sidebar__marker" aria-hidden="true" />
              <span className="line-sidebar__label">{label}</span>
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
