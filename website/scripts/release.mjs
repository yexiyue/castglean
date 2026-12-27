import { writeFile } from "node:fs/promises";

const repo = "yexiyue/taletwill";

export function releaseSnapshot({ tag_name: tag, assets, prerelease, draft }) {
  if (!/^v\d+\.\d+\.\d+$/.test(tag) || prerelease || draft) throw Error("Expected stable release");

  const root = `https://github.com/${repo}/releases/download/${tag}/`;
  const prefix = "TaleTwill_" + tag.slice(1);
  function asset(name) {
    const file = assets.find((a) => a.name === name);
    if (
      !Number.isSafeInteger(file?.size) ||
      file.size <= 0 ||
      file.browser_download_url !== root + name
    )
      throw Error("Missing or invalid " + name);
    return { url: file.browser_download_url, mb: Math.ceil(file.size / 1048576) };
  }

  const linux = prefix + "_amd64.AppImage";
  return {
    tag,
    mac: asset(prefix + "_aarch64.dmg"),
    win: asset(prefix + "_x64-setup.exe"),
    ...(assets.some((a) => a.name === linux) ? { linux: asset(linux) } : {}),
    checksums: asset("SHA256SUMS").url,
  };
}

if (import.meta.main) {
  const response = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers: process.env.GITHUB_TOKEN
      ? { authorization: "Bearer " + process.env.GITHUB_TOKEN }
      : {},
  });
  if (!response.ok) throw Error("Release lookup failed " + response.status);
  const data = releaseSnapshot(await response.json());
  await writeFile(
    new URL("../src/release.json", import.meta.url),
    JSON.stringify(data, null, 2) + "\n",
  );
}
