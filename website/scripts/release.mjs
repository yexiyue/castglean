import { writeFile } from "node:fs/promises";
const repo = "yexiyue/taletwill";
const response = await fetch("https://api.github.com/repos/" + repo + "/releases/latest", {
  headers: process.env.GITHUB_TOKEN ? { authorization: "Bearer " + process.env.GITHUB_TOKEN } : {},
});
if (!response.ok) throw Error("Release lookup failed " + response.status);
const { tag_name: tag, assets, prerelease, draft } = await response.json();
if (!/^v\d+\.\d+\.\d+$/.test(tag) || prerelease || draft) throw Error("Expected stable release");
const root = "https://github.com/" + repo + "/releases/download/" + tag + "/";
function asset(name) {
  const a = assets.find((a) => a.name === name);
  if (!a?.size || a.browser_download_url !== root + name) throw Error("Missing or invalid " + name);
  return { url: a.browser_download_url, mb: Math.ceil(a.size / 1048576) };
}
const brand = assets.some((a) => a.name.startsWith("TaleTwill_")) ? "TaleTwill" : "CastGlean";
const prefix = brand + "_" + tag.slice(1);
const data = {
  tag,
  brand,
  mac: asset(prefix + "_aarch64.dmg"),
  win: asset(prefix + "_x64-setup.exe"),
  checksums: asset("SHA256SUMS").url,
};
await writeFile(
  new URL("../src/release.json", import.meta.url),
  JSON.stringify(data, null, 2) + "\n",
);
