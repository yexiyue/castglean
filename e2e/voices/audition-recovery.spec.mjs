import assert from "node:assert/strict";
import { test } from "../managed-browser.mjs";

const sampleRate = 24000, samples = sampleRate * 2;
const wav = Buffer.alloc(44 + samples * 2);
wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(sampleRate, 24); wav.writeUInt32LE(sampleRate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(samples * 2, 40);
for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(5000 * Math.sin(2 * Math.PI * 440 * i / sampleRate)), 44 + i * 2);
const wavUrl = `data:audio/wav;base64,${wav.toString("base64")}`;

test("library reference retry keeps the temporary WAV until the player stops", async ({ page }) => {
  await page.goto("/voices?fixture=desktop&library=library&audio=1&auditionMedia=1");
  await page.getByRole("button", { name: "表格视图", exact: true }).click();
  await page.getByRole("searchbox", { name: "搜索音色库" }).waitFor();
  await page.evaluate(async url => {
    const { commands } = await import("/src/lib/bindings.ts");
    const mediaId = "temporary-library-reference";
    const leases = new Set();
    window.reference = { calls: [], deleted: false, reads: 0 };
    commands.voiceReferenceAudio = async () => mediaId;
    commands.voiceAudioLease = async (id, acquire, token) => {
      window.reference.calls.push({ id, acquire, token });
      if (id !== mediaId || window.reference.deleted) throw new Error("unknown audio");
      if (acquire) leases.add(token);
      else if (leases.delete(token) && !leases.size) window.reference.deleted = true;
    };
    commands.voiceAudioWaveform = async () => {
      if (++window.reference.reads === 1) throw new Error("waveform unavailable");
      return { duration: 2, peaks: [[0, 0.5, 0]] };
    };
    window.__TAURI_INTERNALS__.convertFileSrc = () => url;
    const NativeAudio = window.Audio;
    window.Audio = function (...args) {
      window.reference.media = new NativeAudio(...args);
      return window.reference.media;
    };
  }, wavUrl);
  await page.locator("tbody tr").first().locator("td").nth(2).click();
  const inspector = page.locator('[data-slot="voice-inspector"]');
  await inspector.getByRole("button", { name: "播放原始录音" }).click();
  await inspector.getByRole("button", { name: "重试试听" }).click();
  await page.waitForFunction(() => window.reference.media?.currentTime > 0);
  await inspector.getByRole("button", { name: "关闭", exact: true }).click();
  await page.waitForFunction(() => window.reference.deleted);
  const calls = await page.evaluate(() => window.reference.calls);
  assert.deepEqual(calls.map(call => call.acquire), [true, false]);
  assert.equal(calls[0].id, "temporary-library-reference");
  assert.equal(calls[0].token, calls[1].token);
});

test("audition-recovery", async ({ flowBrowser: browser }) => {
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.setDefaultTimeout(12000);
await page.addInitScript(() => { const NativeAudio = window.Audio; window.testAudios = []; window.Audio = function (...args) { const audio = new NativeAudio(...args); window.testAudios.push(audio); return audio; }; });
const route = "/voices/clone?fixture=desktop&entry=setup&inspectors=1&auditionForm=1&voiceAudition=1&auditionMedia=1&windowFixture=1";
async function start() {
  const candidate = page.getByRole("article").filter({ hasText: "山风候选" });
  // Imported reference candidates start expanded. Returning to a retained
  // candidate can also restore a previously collapsed panel.
  const toggle = candidate.getByRole("button", { name: /^(打开|收起)试听配置$/ });
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  const dialog = candidate.getByRole("region", { name: "试听配置" });
  await dialog.getByRole("textbox", { name: "试听文本" }).fill("公开回执测试");
  await dialog.getByRole("button", { name: "生成试听" }).click();
  return { candidate, dialog };
}
try {
  await page.goto(route);
  await page.waitForFunction(() => typeof window.fixture.fireWindowClose === "function");
  await page.evaluate(() => { window.fixture.loseAuditionReply = true; });
  const { candidate, dialog } = await start();
  await candidate.getByRole("button", { name: "收起试听配置" }).click();
  await dialog.waitFor({ state: "hidden" });
  const openPicker = candidate.getByRole("button", { name: "打开试听配置" });
  await page.waitForFunction((element) => element === document.activeElement, await openPicker.elementHandle());
  assert.equal(await candidate.getByRole("button", { name: "移除候选" }).isDisabled(), true);
  await page.getByRole("button", { name: /重试「.*」的原试听请求/ }).waitFor();
  assert.equal(await page.evaluate(() => window.fixture.auditionStarts), 1);
  await page.evaluate(() => window.fixture.fireWindowClose());
  const close = page.getByRole("alertdialog", { name: "关闭 TaleTwill？" });
  await close.getByText("声音配置草稿或任务请求尚未完成，关闭后草稿及原请求身份可能丢失。").waitFor();
  await close.getByRole("button", { name: "继续使用" }).click();
  await page.locator('a[href="/models"]').first().click();
  await page.getByRole("button", { name: /重试「.*」的原试听请求/ }).click();
  await page.getByRole("button", { name: /重试「.*」的原试听请求/ }).waitFor({ state: "hidden" });
  const requests = await page.evaluate(() => window.fixture.calls.filter((call) => call.command === "start_voice_job").map((call) => call.args));
  assert.equal(requests.length, 2); assert.deepEqual(requests[1], requests[0]);
  assert.equal(await page.evaluate(() => window.fixture.auditionStarts), 1);
  await page.locator('a[href="/voices"]').first().click();
  await page.evaluate((url) => { window.__TAURI_INTERNALS__.convertFileSrc = () => url; }, wavUrl);
  await page.getByRole("link", { name: "音色克隆", exact: true }).click();
  const decoded = await page.evaluate(async url => {
    const audioContext = new AudioContext();
    try {
      const buffer = await audioContext.decodeAudioData(await (await fetch(url)).arrayBuffer());
      return { duration: buffer.duration, peak: Math.max(...buffer.getChannelData(0).slice(0, 1000).map(Math.abs)) };
    } finally { await audioContext.close(); }
  }, wavUrl);
  assert.equal(decoded.duration, 2);
  assert.ok(decoded.peak > 0.1, "decoded WAV must contain audible samples");
  const jobCard = page.locator('[data-slot="studio-job"]').first();
  const player = jobCard.locator('[data-slot="voice-inline-player"]');
  await player.getByRole("button", { name: "播放结果", exact: true }).click();
  await page.waitForFunction(() => window.testAudios.some((audio) => !audio.paused && audio.currentTime > 0));
  const geometry = () => player.boundingBox();
  const beforeFailure = await geometry();
  await page.evaluate(() => window.testAudios.find(audio => !audio.paused).dispatchEvent(new Event("error")));
  const retryPreview = player.getByRole("button", { name: "重试试听" });
  await retryPreview.waitFor();
  assert.deepEqual(await geometry(), beforeFailure);
  await retryPreview.click();
  await page.waitForFunction(() => window.testAudios.some(audio => !audio.paused && audio.currentTime > 0));
  assert.deepEqual(await geometry(), beforeFailure);
  await jobCard.getByRole("button", { name: "关闭结果", exact: true }).click();
  await jobCard.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.testAudios.every((audio) => audio.paused && !audio.getAttribute("src"))), true);

  await page.goto(route);
  await page.evaluate(() => { window.fixture.failStudioReadAfterStart = true; });
  const second = await start();
  await second.candidate.getByRole("button", { name: "收起试听配置" }).click(); await second.dialog.waitFor({ state: "hidden" });
  await page.getByText("试听任务已创建，读取任务状态失败。").waitFor();
  await page.evaluate(() => { window.fixture.failStudioRead = false; window.fixture.failStudioReadAfterStart = false; });
  await page.getByRole("button", { name: /重新读取「.*」试听任务/ }).click();
  await page.getByText("试听任务已创建，读取任务状态失败。").waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.fixture.calls.filter((call) => call.command === "start_voice_job").length), 1);
  await page.goto(route);
  await page.evaluate(() => { window.fixture.loseAuditionReply = true; });
  const third = await start();
  await third.candidate.getByRole("button", { name: "收起试听配置" }).click(); await third.dialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: /重试「.*」的原试听请求/ }).waitFor();
  await page.locator('a[href="/models"]').first().click();
  await page.locator('a[href="/voices"]').first().click();
  await page.getByRole("link", { name: "音色克隆", exact: true }).click();
  await page.getByRole("button", { name: "关闭结果", exact: true }).click();
  await page.getByRole("button", { name: /重试「.*」的原试听请求/ }).click();
  await page.getByText("原试听任务已经移除，不会重复创建；可重新读取后停止恢复。").waitFor();
  assert.equal(await page.evaluate(() => window.fixture.auditionStarts), 1);
  await page.getByRole("button", { name: /重新读取并停止恢复「.*」的试听请求/ }).click();
  await page.getByText("原试听任务已经移除，不会重复创建；可重新读取后停止恢复。").waitFor({ state: "hidden" });
  console.log("PASS audition receipt recovery, read-only retry and real browser WAV playback");
} catch (error) { console.error((await page.locator("body").innerText()).slice(0, 2600)); console.error(await page.evaluate(() => window.fixture?.unexpected)); throw error; } finally { await browser.close(); }
});

test("switching library recordings during a read keeps only the latest intent and cleans up unclaimed media", async ({ page }) => {
  await page.goto("/voices?fixture=desktop&library=library&manyVoices=1&audio=1&auditionMedia=1");
  const clips = page.getByRole("button", { name: /播放音色「.*」的原始录音/ });
  await clips.nth(2).waitFor();
  await page.evaluate(async (url) => {
    const { commands } = await import("/src/lib/bindings.ts");
    window.pendingRequests = [];
    window.leases = [];
    commands.voiceReferenceAudio = () => new Promise((resolve, reject) => {
      window.pendingRequests.push({ resolve, reject });
    });
    commands.voiceAudioLease = async (id, playing) => window.leases.push({ id, playing });
    window.__TAURI_INTERNALS__.convertFileSrc = () => url;
  }, wavUrl);
  for (const index of [0, 1, 2]) {
    await clips.nth(index).click();
    await page.waitForFunction((i) => window.pendingRequests.length > i, index);
  }
  await page.evaluate(() => {
    window.pendingRequests[0].resolve("late");
    window.pendingRequests[1].reject(new Error("retired"));
  });
  await page.waitForFunction(() => window.leases.length === 1);
  assert.ok(await clips.nth(2).isDisabled());
  await page.evaluate(() => window.pendingRequests[2].resolve("current"));
  await page.waitForFunction(() => window.leases.some(({ playing }) => playing));
  assert.deepEqual(await page.evaluate(() => window.leases.slice(0, 2)), [
    { id: "late", playing: false }, { id: "current", playing: true },
  ]);
  assert.equal(await page.getByText(/无法读取原始录音/).count(), 0);
  await clips.first().click();
  await page.waitForFunction(() => window.pendingRequests.length === 4);
  await page.getByRole("tab", { name: "预置音色" }).click();
  await page.getByRole("searchbox", { name: "搜索预置音色" }).waitFor();
  await page.evaluate(() => window.pendingRequests[3].resolve("unmounted"));
  await page.waitForFunction(() => window.leases.some(({ id }) => id === "unmounted"));
  assert.deepEqual(await page.evaluate(() => window.leases.filter(({ id }) => id === "unmounted")),
    [{ id: "unmounted", playing: false }]);
});
