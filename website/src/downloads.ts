import snapshot from "./release.json";

const release: typeof snapshot & { linux?: typeof snapshot.win } = snapshot;
const packages = {
  mac: { system: "macOS", chip: "Apple Silicon", format: "DMG" },
  win: { system: "Windows", chip: "x64", format: "EXE" },
  linux: { system: "Linux", chip: "x86_64", format: "AppImage" },
};
export type Platform = keyof typeof packages;
export const platforms = (Object.keys(packages) as Platform[]).filter((key) => release[key]);

export function installer(key: Platform) {
  const asset = release[key];
  if (!asset) throw new Error("Missing release asset for " + key);
  return { ...packages[key], ...asset };
}
