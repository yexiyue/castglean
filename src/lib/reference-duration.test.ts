import { expect, it } from "vitest";
import { supportsReference } from "./reference-duration";

it.each([
  ["moss", "realtime-1.7b", 10],
  ["moss", "nano-candle", 30],
  ["qwen", "1.7b-base", 15],
  ["indextts", "2.5", 15],
  ["voxcpm", "2b-q8_0", 30],
  ["omnivoice", "0.6b", 30],
  ["cosyvoice3", "0.5b", 30],
] as const)("preflights both boundaries for %s/%s", (backend, model, max) => {
  const route = { backend, model };
  expect(supportsReference(route, 1)).toBe(true);
  expect(supportsReference(route, max)).toBe(true);
  for (const value of [null, 0.999, max + 0.001, Infinity, Number.NaN])
    expect(supportsReference(route, value)).toBe(false);
});
