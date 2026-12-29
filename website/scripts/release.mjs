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

// Resolve the channel at build time. A published page must never silently
// switch to a different release when a new version becomes latest.
const cdn = "https://cdn.crabnebula.app";
export async function publishedSnapshot(release, request = fetch) {
  const snapshot = releaseSnapshot(release);
  // Until the first cloud-enabled release, the public archive is the only source.
  if (!release.assets.some((asset) => asset.name === "updater.json")) return snapshot;
  if (!snapshot.linux) throw Error("Missing Linux cloud installer");

  await Promise.all(
    ["mac", "win", "linux"].map(async (os) => {
      const entry = snapshot[os];
      const file = release.assets.find((a) => a.browser_download_url === entry.url);
      if (!/^sha256:[0-9a-f]{64}$/.test(file.digest)) throw Error("Missing GitHub digest");
      const url = `${cdn}/download/${repo}/latest/${file.name}?channel=stable`;
      const response = await request(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(30000),
      });
      const location = new URL(response.headers.get("location") ?? "/", cdn);
      if (
        response.status !== 302 ||
        location.origin !== cdn ||
        location.username ||
        location.password ||
        !/^\/asset\/[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(location.pathname)
      )
        throw Error(`Unexpected stable download for ${file.name}`);
      entry.url = cdn + location.pathname;
    }),
  );
  return snapshot;
}

if (import.meta.main) {
  const response = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers: process.env.GITHUB_TOKEN
      ? { authorization: "Bearer " + process.env.GITHUB_TOKEN }
      : {},
  });
  if (!response.ok) throw Error("Release lookup failed " + response.status);
  const data = await publishedSnapshot(await response.json());
  await writeFile(
    new URL("../src/release.json", import.meta.url),
    JSON.stringify(data, null, 2) + "\n",
  );
}
