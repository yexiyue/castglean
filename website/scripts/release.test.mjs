import assert from "node:assert/strict";
import test from "node:test";
import { releaseSnapshot } from "./release.mjs";

const tag = "v9.8.7";
const root = "https://github.com/yexiyue/taletwill/releases/download/" + tag + "/";
const file = (name, size = 1) => ({ name, size, browser_download_url: root + name });
const mac = file("TaleTwill_9.8.7_aarch64.dmg", 4194305);
const win = file("TaleTwill_9.8.7_x64-setup.exe", 3145728);
const sums = file("SHA256SUMS");
const stable = { tag_name: tag, assets: [mac, win, sums], draft: false, prerelease: false };

test("a new stable release drives both installers and checksums", () => {
  assert.deepEqual(releaseSnapshot(stable), {
    tag,
    mac: { url: root + mac.name, mb: 5 },
    win: { url: root + win.name, mb: 3 },
    checksums: root + sums.name,
  });
});

test("older package names never fill a missing TaleTwill download", () => {
  const legacy = file("CastGlean_9.8.7_x64-setup.exe");
  assert.equal(
    releaseSnapshot({ ...stable, assets: [legacy, ...stable.assets] }).win.url,
    root + win.name,
  );
  for (const assets of [
    [file("CastGlean_9.8.7_aarch64.dmg"), legacy, sums],
    [mac, legacy, sums],
  ])
    assert.throws(() => releaseSnapshot({ ...stable, assets }), /Missing or invalid TaleTwill_/);
});

test("reject unpublished versions, missing checksums, empty packages and mismatched URLs", () => {
  for (const change of [
    { draft: true },
    { prerelease: true },
    { tag_name: tag + "-rc.1" },
    { assets: [mac, win] },
    { assets: [mac, { ...win, size: 0 }, sums] },
    { assets: [mac, { ...win, browser_download_url: root + mac.name }, sums] },
  ])
    assert.throws(
      () => releaseSnapshot({ ...stable, ...change }),
      /Expected stable|Missing or invalid/,
    );
});

test("Linux is offered only for the current, validated AppImage", () => {
  const linux = file("TaleTwill_9.8.7_amd64.AppImage", 6291457);
  const withLinux = (item) => releaseSnapshot({ ...stable, assets: [...stable.assets, item] });
  assert.deepEqual(withLinux(linux).linux, { url: root + linux.name, mb: 7 });
  assert.equal(withLinux(file("TaleTwill_9.8.6_amd64.AppImage")).linux, undefined);
  assert.equal(withLinux(file("CastGlean_9.8.7_amd64.AppImage")).linux, undefined);
  assert.throws(() => withLinux({ ...linux, size: 0 }), /Missing or invalid/);
  assert.throws(
    () => withLinux({ ...linux, browser_download_url: root + mac.name }),
    /Missing or invalid/,
  );
});
