import { expect } from "@playwright/test";
import { test } from "../managed-browser.mjs";
import { capture, clip, missing, mic, openListen, output, serveWav, usbMic } from "../../tests/helpers/listen-window-host.mjs";

test.use({ viewport: { width: 300, height: 380 } });
const button = (page, name) => page.getByRole("button", { name, exact: true });
const check = (page, name) => page.getByRole("checkbox", { name });
const complete = page => button(page, /^(完成采集|Finish recording)$/);
const start = { kind: "start", smart: true, isolate: true, source: output[0], replace: null };
const waiting = { capture, source: output[0] };
const recording = { capture: { ...capture, waiting: false, ms: 5100 }, source: output[0] };
const done = { capture: null };
const stop = { kind: "stop", discard: false, capture: capture.id };

async function take(page, name) {
  await page.evaluate(() => document.fonts.ready);
  const overflow = await page.locator("main").evaluate(root => {
    const nodes = [root, ...root.querySelectorAll("div, header, footer, button, label, textarea, select")];
    return nodes.filter(node => {
      const rect = node.getBoundingClientRect();
      return rect.left < -1 || rect.right > innerWidth + 1 ||
        ((node.matches("main,header,footer,button") || /auto|scroll/.test(getComputedStyle(node).overflowX)) && node.scrollWidth > node.clientWidth + 1);
    }).map(node => node.outerHTML.slice(0, 130));
  });
  expect.soft(overflow).toEqual([]);
  await page.screenshot({ path: test.info().outputPath(`${name}.png`), animations: "disabled" });
}

test("browser /listen explains alternatives without opening a session", async ({ page }) => {
  await page.goto("/listen");
  // The recorder is a dynamic entry, loaded after the document load event.
  await page.locator("main").waitFor({ timeout: 90000 });
  await expect(page.getByRole("heading", { name: "听声克隆" })).toBeVisible();
  await expect(page.getByText(/桌面版.*导入文件.*麦克风/)).toBeVisible();
  await expect(page.getByRole("button")).toHaveCount(0);
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  await take(page, "unavailable");
});

for (const locale of ["zh", "en"]) {
  const en = locale === "en";
  for (const theme of ["light", "dark"]) {
    test(`300px ${locale} ${theme}: keyboard capture, manual takeover and return`, async ({ page }) => {
      const host = await openListen(page, { locale, theme });
      const begin = button(page, en ? "Start listening" : "开始监听");
      const manual = button(page, en ? "Manual recording" : "手动录制");
      const end = button(page, en ? "Stop" : "停止");
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      await expect(begin).toBeEnabled();
      expect(await page.locator("html").evaluate(root => root.classList.contains("dark"))).toBe(theme === "dark");
      await expect(page.getByRole("heading", { name: en ? "Capture audio" : "采集声音" })).toHaveAttribute("data-tauri-drag-region", "");
      await expect(page.getByTitle(output[1])).toBeVisible();
      await expect(check(page, en ? /auto/i : "智能起止")).toBeChecked();
      const isolate = check(page, en ? /isolat/i : "提取人声");
      await expect(isolate).toBeChecked();
      await expect(page.getByRole("progressbar")).toHaveCount(0);
      expect(host.actions).toEqual([]);
      await take(page, "setup");

      host.reply("start", waiting);
      await isolate.focus();
      await page.keyboard.press("Tab");
      await expect(begin).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("status")).toHaveText(en ? /waiting/i : "等待对白");
      await expect(page.getByText("0:02 / 0:30")).toBeVisible();
      await expect(page.getByRole("progressbar", { name: en ? /level/i : "实时音量" })).toHaveAttribute("aria-valuenow", "42");
      await expect(end).toBeFocused();
      await expect(end).toBeInViewport({ ratio: 1 });
      await expect(manual).toBeInViewport({ ratio: 1 });
      await take(page, "waiting");

      host.reply("manual", recording);
      await manual.press("Space");
      await expect(page.getByRole("status")).toHaveText(en ? /recording/i : "正在录制");
      await expect(page.getByText("0:05 / 1:00")).toBeVisible();
      await expect(manual).toHaveCount(0);
      await take(page, "recording");
      host.reply("stop", { ...done, clips: [clip("one", { transcript: "长句".repeat(160) })] });
      await end.click();
      await expect(page.getByRole("listitem")).toHaveCount(1);
      await expect(button(page, en ? /record another/i : "再录一句")).toBeFocused();
      await expect(page.getByRole("textbox")).toHaveCount(0);
      await expect(page.getByRole("checkbox")).toHaveCount(0);
      await expect(page.getByRole("combobox")).toHaveCount(0);
      await expect(button(page, en ? "Original" : "原声")).toBeInViewport();
      await expect(complete(page)).toBeInViewport();
      await expect(button(page, en ? /preview clone/i : "试听克隆")).toHaveCount(0);
      await take(page, "clips");
      host.reply("finish", { owner: "returning" });
      await complete(page).click();
      await expect(page.getByRole("status").filter({ hasText: en ? /studio/i : "请回工作室" })).toBeVisible();
      expect(host.actions).toEqual([start, { kind: "manual", capture: capture.id }, stop, { kind: "finish" }]);
      expect(host.failures).toEqual([]);
    });
  }
}

test("missing model requires consent, can cancel download and explicitly capture original only", async ({ page }) => {
  const host = await openListen(page, { dialogue: missing });
  const begin = button(page, "开始监听");
  await expect(page.getByText(/fixture\/Bandit-v2.*32 MB.*MIT/)).toBeVisible();
  await expect(begin).toHaveCount(0);
  expect(host.calls.some(call => call.cmd === "listen_prepare")).toBe(false);
  await take(page, "missing");
  await button(page, /确认下载.*32 MB/).click();
  const meter = page.getByRole("progressbar", { name: "模型准备进度" });
  await expect(meter).toHaveAttribute("aria-valuetext", "25%");
  await expect(meter).toHaveAttribute("aria-valuenow", "8000000");
  await expect(meter).toHaveAttribute("aria-valuemax", "32000000");
  await expect(page.getByText("8 MB / 32 MB")).toBeVisible();
  await expect(begin).toHaveCount(0);
  await button(page, "取消准备").click();
  await expect(button(page, /确认下载/)).toBeVisible();
  expect(host.calls.filter(call => call.cmd.endsWith("prepare"))).toEqual([
    { cmd: "listen_prepare", ticket: "batch", fingerprint: "plan-1" },
    { cmd: "listen_cancel_prepare", ticket: "batch" },
  ]);
  await button(page, "跳过提取，使用原声").click();
  await expect(check(page, "提取人声")).not.toBeChecked();
  await check(page, "智能起止").click();
  expect(host.actions).toEqual([]);
  host.reply("start", recording);
  await button(page, "手动录制").click();
  await expect(page.getByRole("status")).toHaveText("正在录制");
  host.reply("stop", done);
  await button(page, "放弃本段").click();
  await expect(button(page, "手动录制")).toBeEnabled();
  await expect(page.getByRole("listitem")).toHaveCount(0);
  expect(host.actions).toEqual([{ ...start, smart: false, isolate: false }, { ...stop, discard: true }]);
  expect(host.failures).toEqual([]);
});

test("output discovery, denied permission and lost snapshot connection recover without restarting", async ({ page }) => {
  const host = await openListen(page, { sources: [] });
  await expect(page.getByRole("alert")).toContainText("没有可用的输出设备");
  await expect(button(page, "开始监听")).toBeDisabled();
  host.sources = [output, ["usb", "USB Audio"]];
  await button(page, "重新检查设备").click();
  await page.getByRole("combobox", { name: "电脑输出" }).selectOption("usb");
  host.reply("start", "capture_permission");
  await button(page, "开始监听").click();
  await expect(page.getByRole("alert")).toContainText("系统设置");
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  await take(page, "permission");
  host.reply("start", { ...waiting, source: "usb" });
  await button(page, "开始监听").click();
  await expect(page.getByRole("status").filter({ hasText: "等待对白" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  host.offline = true;
  await expect(page.getByRole("alert")).toContainText("连接中断");
  await expect(button(page, "停止")).toBeEnabled();
  host.publish({ ...done, error: "capture_no_speech" });
  host.offline = false;
  await expect(page.getByRole("alert")).toContainText("没有等到对白");
  await expect(button(page, "开始监听")).toBeEnabled();
  expect(host.actions).toEqual(Array(2).fill({ ...start, source: "usb" }));
  expect(host.failures).toEqual([]);
});

test("next take while isolating, interrupted recording, failed retake and stale snapshot after deletion", async ({ page }) => {
  const first = clip("first", { stage: "isolating" });
  const second = clip("second", { interrupted: true, transcript: "第二句" });
  const host = await openListen(page, { clips: [first] });
  const list = page.getByRole("list", { name: "本次录音" });
  const rows = list.getByRole("button");
  await expect(rows.first()).toContainText("提取人声中");
  host.reply("start", waiting);
  await button(page, "再录一句").click();
  await expect(page.getByRole("status").filter({ hasText: "等待对白" })).toBeVisible();
  await expect(page.getByText("后台处理中 · 1 段")).toBeVisible();
  await expect(button(page, "原声")).toHaveCount(0);
  await expect(list).toHaveCount(0);
  const failed = { ...first, stage: "failed", error: "dialogue_inference_failed" };
  host.publish({ ...done, clips: [failed, second] });
  await expect(rows).toHaveText([/第 1 段.*处理失败/, /第 2 段.*录制中断/]);
  await expect(rows.last()).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText(/请回听并核对首尾/)).toBeVisible();
  host.reply("start", "listen_capacity");
  await button(page, "重录本段").click();
  await expect(page.getByRole("alert")).toContainText("暂存空间不足");
  await expect(rows.last()).toHaveAttribute("aria-pressed", "true");
  host.reply("start", waiting);
  await button(page, "重录本段").click();
  await expect(page.getByRole("status")).toHaveText("等待对白");
  host.publish({ ...done, error: "listen_retake_no_speech" });
  await expect(page.getByText(/已保留原录音/)).toBeVisible();
  await expect(rows.last()).toHaveAttribute("aria-pressed", "true");
  await rows.first().click();
  await expect(page.getByText(/未能提取人声/)).toBeVisible();
  host.reply("retry", { error: null, clips: [{ ...first, revision: 2 }, second] });
  await button(page, "提取人声").click();
  await expect(rows.first()).toContainText("提取人声中");
  const prior = host.snapshot;
  await button(page, "删除本段").click();
  await button(page, "取消").click();
  await expect(rows).toHaveCount(2);
  await button(page, "删除本段").click();
  host.reply("delete", { clips: [second] });
  await button(page, "确认").click();
  await expect(rows).toHaveCount(1);
  const latest = host.snapshot;
  // Deliver a stale read after the newer delete acknowledgement. Wait for a
  // subsequent poll so absence is checked after React saw the late snapshot.
  host.snapshot = prior;
  const polls = host.polls;
  await expect.poll(() => host.polls).toBeGreaterThan(polls + 1);
  await expect(rows).toHaveCount(1);
  await expect(rows.last()).toHaveAttribute("aria-pressed", "true");
  host.snapshot = latest;
  expect(host.actions).toEqual([start, { ...start, replace: "second" }, { ...start, replace: "second" },
    { kind: "retry", clip: "first", revision: 1 }, { kind: "delete", clip: "first", revision: 2 }]);
  expect(host.failures).toEqual([]);
});

for (const capacity of [1, 3, 8]) {
  test(`host capacity ${capacity} blocks only new takes and discard needs confirmation`, async ({ page }) => {
    const clips = Array.from({ length: capacity }, (_, i) => clip(String(i)));
    const host = await openListen(page, { clips, capacity });
    await expect(page.getByRole("listitem")).toHaveCount(capacity);
    await expect(page.getByRole("listitem").last()).toBeInViewport();
    await expect(button(page, `已录满 ${capacity} 段`)).toBeDisabled();
    await expect(button(page, "重录本段")).toBeEnabled();
    await expect(button(page, "完成采集")).toBeEnabled();
    await button(page, "放弃本次").click();
    await expect(page.getByRole("alert")).toContainText("放弃本次所有录音");
    await button(page, "取消").click();
    expect(host.actions).toEqual([]);
    await button(page, "放弃本次").click();
    host.reply("discard", { owner: "closed", clips: [] });
    await button(page, "确认").click();
    await expect(page.getByRole("listitem")).toHaveCount(0);
    expect(host.actions).toEqual([{ kind: "discard" }]);
    expect(host.failures).toEqual([]);
  });
}

test("aligned playback in both directions releases the lease before recording", async ({ page }) => {
  const isolated = { audio: "voice", duration: 5, file_name: "dialogue.wav" };
  const first = clip("a", { isolated, selected: isolated, selected_isolated: true });
  await page.route("**/media/*.wav", serveWav);
  const host = await openListen(page, { clips: [first] });
  const original = button(page, "原声");
  const voice = button(page, "人声");
  await original.click();
  await expect(original).toHaveAttribute("aria-pressed", "true");
  const position = page.getByRole("slider", { name: "播放进度" });
  const seconds = async () => Number(await position.getAttribute("aria-valuenow"));
  await page.locator('[data-slot="slider-control"]').click();
  await expect.poll(seconds).toBeGreaterThan(2);
  await original.click();
  await expect(original).toHaveAttribute("aria-pressed", "false");
  await voice.click();
  await expect(voice).toHaveAttribute("aria-pressed", "true");
  await expect.poll(seconds, { timeout: 1000 }).toBeGreaterThan(2);
  await original.click();
  await expect(original).toHaveAttribute("aria-pressed", "true");
  await expect(voice).toHaveAttribute("aria-pressed", "false");
  await expect.poll(seconds, { timeout: 1000 }).toBeGreaterThan(2);
  host.reply("start", waiting);
  await button(page, "再录一句").click();
  await expect(button(page, "停止")).toBeFocused();
  const events = host.calls.filter(c => c.cmd === "listen_lease" || c.action?.kind === "start");
  expect(events).toMatchObject([
    { audio: "a-original", playing: true }, { audio: "a-original", playing: false },
    { audio: "voice", playing: true }, { audio: "voice", playing: false },
    { audio: "a-original", playing: true }, { audio: "a-original", playing: false },
    { action: start },
  ]);
  for (const i of [0, 2, 4]) expect(events[i].lease).toBe(events[i+1].lease);
  expect(host.failures).toEqual([]);
});

test("no computer audio never arms a microphone; phone playback and reading are explicit", async ({ page }) => {
  const host = await openListen(page, { sources: [usbMic, mic] });
  const system = button(page, "电脑声音");
  const microphone = button(page, "麦克风");
  const begin = button(page, "开始监听");
  const prompt = button(page, "朗读文案");
  await expect(system).toHaveAttribute("aria-pressed", "true");
  await expect(microphone).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("alert")).toContainText("切换到麦克风");
  await expect(begin).toBeDisabled();
  await expect(prompt).toHaveCount(0);
  await microphone.click();
  await expect(page.getByRole("combobox", { name: "输入设备" })).toHaveValue(mic[0]);
  await expect(page.getByText(/手机外放/)).toBeVisible();
  await expect(prompt).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByText(/推开窗/)).toHaveCount(0);
  await prompt.press("Space");
  await expect(page.getByText(/推开窗/)).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveCount(0);
  await take(page, "mic-reading");
  expect(host.actions).toEqual([]);
  host.reply("start", { ...waiting, source: mic[0] });
  await begin.click();
  await expect(button(page, "停止")).toBeFocused();
  await expect(page.getByText(/推开窗/)).toBeInViewport();
  await expect(system).toHaveCount(0);
  await expect(page.getByRole("combobox")).toHaveCount(0);
  await expect(page.getByText(/麦克风.*System default/)).toBeVisible();
  await expect(button(page, "手动录制")).toBeInViewport();
  host.reply("manual", { ...recording, source: mic[0] });
  await button(page, "手动录制").click();
  await expect(page.getByText(/推开窗/)).toBeVisible();
  host.reply("stop", { ...done, clips: [clip("mic-1", { source_kind: "mic" })] });
  await button(page, "停止").click();
  await expect(microphone).toHaveAttribute("aria-pressed", "true");
  await expect(button(page, "完成采集")).toBeEnabled();
  expect(host.actions).toEqual([{ ...start, source: mic[0] }, { kind: "manual", capture: capture.id }, stop]);
  expect(host.failures).toEqual([]);
});

test("device selection survives switching modes; refresh never silently substitutes a missing mic", async ({ page }) => {
  const host = await openListen(page, { sources: [usbMic, output, mic, ["usb", "USB Audio"]] });
  const system = button(page, "电脑声音");
  const microphone = button(page, "麦克风");
  const input = page.getByRole("combobox", { name: "输入设备" });
  const speaker = page.getByRole("combobox", { name: "电脑输出" });
  await expect(speaker).toHaveValue(output[0]);
  await expect(speaker.getByRole("option")).toHaveCount(2);
  await speaker.selectOption("usb");
  await microphone.click();
  await expect(input.getByRole("option")).toHaveCount(2);
  await input.selectOption(usbMic[0]);
  await system.click();
  await expect(speaker).toHaveValue("usb");
  await microphone.click();
  await expect(input).toHaveValue(usbMic[0]);
  host.sources = [output, mic];
  await button(page, "刷新录音设备").click();
  await expect(input).toHaveValue("");
  await expect(button(page, "开始监听")).toBeDisabled();
  await system.click();
  await expect(speaker).toHaveValue("");
  await expect(button(page, "开始监听")).toBeDisabled();
  host.sources = [output, usbMic, mic];
  await microphone.click();
  await button(page, "刷新录音设备").click();
  await expect(input).toHaveValue(usbMic[0]);
  expect(host.actions).toEqual([]);
  host.reply("start", { ...waiting, source: usbMic[0] });
  await button(page, "开始监听").click();
  await expect(button(page, "停止")).toBeFocused();
  expect(host.actions).toEqual([{ ...start, source: usbMic[0] }]);
  expect(host.failures).toEqual([]);
});

test("cancel background work, retry isolation, then close during a new recording", async ({ page }) => {
  const first = clip("one", { stage: "queued" });
  const host = await openListen(page, { clips: [first] });
  const row = page.getByRole("listitem");
  await expect(row).toContainText("排队中");
  await expect(button(page, "原声")).toBeEnabled();
  await expect(button(page, "人声")).toHaveCount(0);
  host.reply("cancel", { clips: [{ ...first, revision: 2, stage: "cancelled" }] });
  await button(page, "取消处理").click();
  await expect(row).toContainText("已取消");
  await expect(page.getByRole("alert")).toHaveCount(0);
  host.reply("retry", { clips: [{ ...first, revision: 3, stage: "isolating" }] });
  await button(page, "提取人声").click();
  await expect(row).toContainText("提取人声中");
  const isolated = { audio: "isolated", duration: 5, file_name: "dialogue.wav" };
  host.publish({ clips: [{ ...first, revision: 4, isolated, selected: isolated,
    selected_isolated: true, stage: "transcribing" }] });
  await expect(row).toContainText("转写中");
  await expect(button(page, "人声")).toBeEnabled();
  await expect(page.getByRole("textbox")).toHaveCount(0);
  host.reply("start", waiting);
  await button(page, "再录一句").click();
  await expect(button(page, "停止")).toBeFocused();
  host.publish(recording);
  await expect(page.getByRole("status")).toHaveText("正在录制");
  host.reply("finish", { ...done, owner: "returning" });
  await button(page, "结束采集并返回工作室").click();
  await expect(page.getByRole("status")).toContainText("请回工作室");
  expect(host.actions).toEqual([
    { kind: "cancel", clip: "one", revision: 1 },
    { kind: "retry", clip: "one", revision: 2 }, start, { kind: "finish" },
  ]);
  expect(host.calls.some(c => c.cmd === "listen_lease")).toBe(false);
  expect(host.failures).toEqual([]);
});

test("125% English text at 300px: long clip remains playable after failed handoff", async ({ page }) => {
  const long = { file_name: "limit.wav", duration: 60, audio: "limit" };
  const host = await openListen(page, { locale: "en", theme: "dark", clips: [
    clip("limit", { original: long, selected: long, limited: true, transcript: "Unbroken".repeat(200) }),
  ] });
  await page.addStyleTag({ content: "html { font-size: 125% !important }" });
  await expect(page.getByText(/60.second/i)).toBeVisible();
  await expect(button(page, "Original")).toBeEnabled();
  await expect(complete(page)).toBeInViewport();
  await take(page, "long-recording");
  host.reply("finish", "listen_busy");
  await complete(page).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(button(page, "Original")).toBeEnabled();
  await expect(page.getByRole("listitem")).toHaveCount(1);
  host.reply("finish", { owner: "pending" });
  await complete(page).click();
  await expect(page.getByRole("status").filter({ hasText: /studio/i })).toBeVisible();
  expect(host.actions).toEqual([{ kind: "finish" }, { kind: "finish" }]);
  expect(host.failures).toEqual([]);
});

test("retake at capacity targets the selected clip and deleting it frees exactly one slot", async ({ page }) => {
  const first = clip("one");
  const second = clip("two");
  const host = await openListen(page, { clips: [first, second], capacity: 2 });
  const rows = page.getByRole("listitem").getByRole("button");
  await rows.first().click();
  await expect(button(page, "已录满 2 段")).toBeDisabled();
  host.reply("start", waiting);
  await button(page, "重录本段").click();
  await expect(button(page, "停止")).toBeFocused();
  host.reply("stop", { ...done, clips: [clip("replacement"), second] });
  await button(page, "停止").click();
  await expect(rows.first()).toHaveAttribute("aria-pressed", "true");
  await expect(button(page, "完成采集")).toBeFocused();
  await button(page, "删除本段").click();
  host.reply("delete", { clips: [second] });
  await button(page, "确认").click();
  await expect(rows).toHaveCount(1);
  await expect(button(page, "再录一句")).toBeEnabled();
  expect(host.actions).toEqual([{ ...start, replace: first.id }, stop,
    { kind: "delete", clip: "replacement", revision: 1 }]);
  expect(host.failures).toEqual([]);
});

test("recording settings retain the output and manual mode across takes", async ({ page }) => {
  const host = await openListen(page, { clips: [clip("one"), clip("two")] });
  const settings = button(page, "录制设置");
  await expect(settings).toHaveAttribute("aria-expanded", "false");
  await expect(button(page, "再录一句")).toBeInViewport();
  await expect(button(page, "完成采集")).toBeInViewport();
  await take(page, "two-clips");
  await settings.click();
  await expect(check(page, "智能起止")).toBeChecked();
  host.sources = [["usb", "USB Audio"], mic];
  await button(page, "刷新录音设备").click();
  const selector = page.getByRole("combobox", { name: "电脑输出" });
  await expect(selector).toHaveValue("");
  await expect(button(page, "再录一句")).toBeDisabled();
  await expect(button(page, "重录本段")).toBeDisabled();
  await selector.selectOption("usb");
  await check(page, "智能起止").click();
  await settings.click();
  expect(host.actions).toEqual([]);
  host.reply("start", { ...recording, source: "usb" });
  await button(page, "再录一句").click();
  await expect(page.getByRole("status")).toHaveText("正在录制");
  await expect(page.getByText(/电脑声音.*USB Audio/)).toBeVisible();
  expect(host.actions).toEqual([{ ...start, smart: false, source: "usb" }]);
  expect(host.failures).toEqual([]);
});

test("switching clips abandons delayed playback and a failed WAV remains retryable", async ({ page }) => {
  const delayed = Promise.withResolvers();
  await page.route("**/media/second-original.wav", async route => {
    await delayed.promise;
    await serveWav(route);
  });
  await page.route("**/media/first-original.wav", serveWav);
  const host = await openListen(page, { clips: [clip("first"), clip("second")] });
  const play = button(page, "原声");
  const requested = page.waitForRequest("**/media/second-original.wav", { timeout: 10000 });
  try {
    await play.click();
    await requested;
    await expect(play).toHaveAttribute("aria-pressed", "false");
    await page.getByRole("listitem").first().getByRole("button").click();
    await expect.poll(() => host.calls.filter(c => c.cmd === "listen_lease")).toMatchObject([
      { audio: "second-original", playing: true }, { audio: "second-original", playing: false },
    ]);
  } finally {
    delayed.resolve();
  }
  await page.route("**/media/first-original.wav", r => r.fulfill({ status: 404 }), { times: 1 });
  await play.click();
  await expect(page.getByText("播放失败，请重试。")).toBeVisible();
  await play.click();
  await expect(play).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await button(page, "删除本段").click();
  host.reply("delete", { clips: [clip("second")] });
  await button(page, "确认").click();
  await expect(page.getByRole("listitem")).toHaveCount(1);
  await expect(play).toHaveAttribute("aria-pressed", "false");
  const calls = host.calls.filter(c => (c.audio === "first-original" && c.cmd === "listen_lease") || c.action);
  expect(calls).toMatchObject([{ playing: true }, { playing: false }, { action: { kind: "delete", clip: "first" } }]);
  expect(host.failures).toEqual([]);
});

test("permission errors follow the requested source without activating another device", async ({ page }) => {
  const host = await openListen(page);
  const begin = button(page, "开始监听");
  host.reply("start", "capture_permission");
  await begin.click();
  await expect(page.getByRole("alert")).toContainText("系统音频");
  await button(page, "麦克风").click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(host.actions).toEqual([start]);
  host.reply("start", "capture_permission");
  await begin.click();
  await expect(page.getByRole("alert")).toContainText("使用麦克风");
  await page.getByRole("combobox", { name: "输入设备" }).selectOption(usbMic[0]);
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(host.actions).toEqual([start, { ...start, source: mic[0] }]);
  expect(host.failures).toEqual([]);
});

test("the floating recorder retains paused progress and waits for confirmation", async ({ page }) => {
  const host = await openListen(page, { dialogue: { Paused: {
    downloaded_bytes: 8000000, total_bytes: 32000000, current_file: null,
  } } });
  await expect(page.getByRole("progressbar", { name: "模型准备进度" })).toHaveAttribute("aria-valuetext", "25%");
  await expect(button(page, "继续准备")).toBeVisible();
  await expect(button(page, /确认下载/)).toHaveCount(0);
  expect(host.calls.some(call => call.cmd === "listen_prepare")).toBe(false);
});
