import { expect, test } from "@playwright/test";

test("browser preview explains system audio requires desktop", async ({
  page,
}) => {
  await page.goto("/voices/clone?entry=setup");
  await expect(page.getByText(/浏览器预览不支持听声克隆/)).toBeVisible();
  await expect(page.getByRole("button", { name: "听声克隆" })).toHaveCount(0);
});

test("ordered handoff preserves the previous draft and replays only the missing receipt", async ({
  page,
}) => {
  const duplicateKeys = [];
  page.on("console", (message) => {
    if (message.type() === "error" && message.text().includes("same key")) {
      duplicateKeys.push(message.text());
    }
  });
  await page.setViewportSize({ width: 790, height: 690 });
  await page.goto(
    "/voices?fixture=desktop&entry=library&designCandidate&referenceRecovery&asrMissing&auditionMedia&theme=dark",
  );
  const clone = page.getByRole("link", { name: "音色克隆", exact: true });
  await expect(clone).toBeVisible();
  await page.evaluate(() => {
    const bridge = window.__TAURI_INTERNALS__;
    const invoke = bridge.invoke.bind(bridge);
    const clips = ["one", "two", "three"].map((id) => {
      const selected = {
        audio: `staged-audio-${id}`,
        file_name: "",
        duration: 4.2,
      };
      return {
        id,
        revision: 1,
        original: selected,
        selected,
        isolated: null,
        selected_isolated: false,
        interrupted: false,
        limited: false,
        stage: "ready",
        error: null,
        transcript: id,
        source_kind: id === "two" ? "mic" : "system",
      };
    });
    const snapshot = {
      ticket: "batch",
      owner: "listen",
      sequence: 1,
      capture: null,
      source: null,
      error: null,
      clips: [],
    };
    let remote = null;
    const version = (id, label) => ({
      id,
      label,
      transcript: id,
      duration: 4.2,
      available: true,
      confirmed: false,
      source: "system",
      bytes: 100,
      parent: null,
      created_at: null,
    });
    const set = {
      revision: 0,
      anchor: "three",
      default_version: "three",
      mappings: [],
      versions: [version("three", "主声")],
    };
    const calls = [];
    window.listenCalls = calls;
    bridge.invoke = async (command, args) => {
      switch (command) {
        case "listen_sources":
          return [["output", "Synthetic"]];
        case "open_listen":
          calls.push([command, args]);
          snapshot.capacity = args.capacity;
          remote = snapshot;
          throw "lost open";
        case "listen_snapshot":
          return structuredClone(remote);
        case "listen_control": {
          calls.push([command, args]);
          if (args.ticket !== "batch") throw "invalid";
          const kind = args.action.kind;
          snapshot.owner = {
            finish: "pending",
            accept: "main",
            release: "closed",
          }[kind];
          snapshot.sequence++;
          if (kind === "finish") throw "lost finish";
          if (kind === "accept") {
            snapshot.clips = clips;
            throw "lost accept";
          }
          if (kind === "release") {
            remote = null;
            throw "lost release";
          }
          return structuredClone(snapshot);
        }
        case "create_voice_reference_candidate":
        case "save_voice_candidate":
          calls.push([command, args]);
          return invoke(command, args);
        case "reference_set":
          return structuredClone(set);
        case "edit_reference_set": {
          calls.push([command, args]);
          if (set.revision === 0) {
            set.versions.push(version("one", args.edit.label));
            set.revision++;
            throw "lost save";
          }
          return structuredClone(set);
        }
        default:
          return invoke(command, args);
      }
    };
  });
  await clone.click();
  await expect(
    page.getByRole("heading", { level: 1, name: "音色克隆", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "导入音频" }).click();
  await page.getByLabel("音色名称").fill("手工名称");
  await page.getByLabel("逐字稿", { exact: true }).fill("原草稿");
  await page.getByRole("button", { name: "听声克隆", exact: true }).click();
  await page.getByRole("button", { name: "停止并接回工作室" }).click();
  await expect(page.getByRole("textbox", { name: "音色名称" })).toHaveValue(
    "手工名称",
  );
  await expect(page.getByRole("textbox", { name: "逐字稿" })).toHaveValue(
    "one",
  );
  await page.getByRole("textbox", { name: "声音描述" }).fill("温和自然");
  const takes = page.getByRole("list", { name: "本次录音" });
  const save = page.getByRole("button", { name: "保存到音色库", exact: true });
  const choose = async (i) =>
    takes.getByRole("button", { name: new RegExp("第 " + i + " 段") }).click();
  const select = async (i) => {
    await choose(i);
    await page.getByRole("checkbox", { name: /我已核对/ }).check();
    await page.getByRole("checkbox", { name: /我有权/ }).check();
    await takes.getByRole("checkbox", { name: "第 " + i + " 段" }).check();
  };
  await expect(save).toBeDisabled();
  await expect(page.getByText(/勾选至少一段/)).toBeVisible();
  await choose(1);
  await expect(page.getByLabel("逐字稿", { exact: true })).toHaveValue(
    "原草稿",
  );
  await choose(3);
  await expect(page.getByLabel("逐字稿", { exact: true })).toHaveValue("two");
  await expect(takes.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await select(2);
  await select(4);
  await page.getByRole("button", { name: "将第 4 段设为默认参考" }).click();
  await expect(takes.getByRole("checkbox", { checked: true })).toHaveCount(2);
  await save.click();
  await page.getByRole("button", { name: "仅保存已选片段" }).click();
  await page.getByRole("button", { name: "重试未保存的录音" }).click();
  await expect(
    page
      .getByRole("region", { name: "手工名称" })
      .getByText("已保存到音色库", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "保存映射" })).toHaveCount(0);
  const calls = await page.evaluate(() => window.listenCalls);
  const args = (name) =>
    calls.filter(([cmd]) => cmd === name).map(([, params]) => params);
  expect(args("listen_control").map((item) => item.action.kind)).toEqual([
    "finish",
    "accept",
    "release",
  ]);
  expect(
    args("create_voice_reference_candidate").map((item) => [
      item.audio,
      item.transcript,
    ]),
  ).toEqual([
    ["staged-audio-three", "three"],
    ["staged-audio-one", "one"],
  ]);
  expect(args("save_voice_candidate")).toHaveLength(1);
  expect(args("edit_reference_set").map(({ edit }) => edit.type)).toEqual([
    "add",
    "add",
  ]);
  expect(args("open_listen")[0].capacity).toBe(7);
  expect(args("edit_reference_set")[0]).toEqual(args("edit_reference_set")[1]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await expect(
    page.getByRole("tab", { name: "音色库", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(page.getByLabel("逐字稿", { exact: true })).toHaveCount(0);
  expect(duplicateKeys).toEqual([]);
});

test("English desktop keeps alternate inputs available when the output is unavailable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 730, height: 620 });
  await page.goto(
    "/voices/design?fixture=desktop&entry=library&locale=en&theme=light",
  );
  await expect(
    page.getByRole("heading", { level: 1, name: "Voice design", exact: true }),
  ).toBeVisible();
  await page
    .locator('[data-slot="page-heading"]')
    .getByRole("link", { name: "Voice center", exact: true })
    .click();
  const clone = page.getByRole("link", { name: "Voice cloning", exact: true });
  await expect(clone).toBeVisible();
  await page.evaluate(() => {
    const bridge = window.__TAURI_INTERNALS__;
    const invoke = bridge.invoke.bind(bridge);
    bridge.invoke = async (command, args) => {
      if (command === "listen_sources") throw "capture_unavailable";
      if (command === "listen_snapshot") return null;
      return invoke(command, args);
    };
  });
  await clone.click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Voice cloning", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Check again", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Listen & Clone", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Import audio" }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Record with microphone" }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("isolating imported audio preserves the source and clears prior review", async ({
  page,
}) => {
  await page.goto(
    "/voices/clone?fixture=desktop&entry=setup&referenceRecovery&designCandidate&dialogueModel&dialogueReady&asrMissing",
  );
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("导入音频").click();
  const text = page.getByRole("textbox", { name: "逐字稿", exact: true });
  await text.fill("原始录音的台词");
  await page.getByRole("checkbox", { name: /我已核对/ }).check();
  await page.getByRole("checkbox", { name: /我有权/ }).check();
  await expect(button("保存到音色库")).toBeEnabled();
  await button("提取人声").click();
  await expect(button("选用原声")).toBeVisible();
  await expect(text).toHaveValue("");
  await expect(button("保存到音色库")).toBeDisabled();
  await button("选用原声").click();
  await expect(button("选用提取人声")).toBeVisible();
  await button("找回上次文字").click();
  await expect(text).toHaveValue("原始录音的台词");
  await expect(button("保存到音色库")).toBeDisabled();
  expect(
    await page.evaluate(() =>
      window.fixture.calls
        .filter((c) => c.command === "isolate_voice_reference")
        .map((c) => c.args.audio),
    ),
  ).toEqual(["staged-audio-1"]);
});

test("another capture appends a microphone take and removing it restores the reviewed single take", async ({
  page,
}) => {
  await page.goto(
    "/voices/clone?fixture=desktop&entry=setup&referenceRecovery&designCandidate&senseVoiceReady",
  );
  const button = (name) => page.getByRole("button", { name, exact: true });
  await expect(button("听声克隆")).toBeEnabled();
  await page.evaluate(() => {
    const bridge = window.__TAURI_INTERNALS__;
    const invoke = bridge.invoke.bind(bridge);
    window.capacities = [];
    bridge.invoke = async (command, args) => {
      if (command === "open_listen") {
        const n = window.capacities.push(args.capacity);
        const id = "take-" + n;
        const selected = {
          audio: "staged-audio-" + id,
          file_name: "",
          duration: 3.6,
        };
        return {
          ticket: id,
          owner: "main",
          sequence: 1,
          capacity: args.capacity,
          capture: null,
          source: null,
          error: null,
          clips: [
            {
              id,
              revision: 1,
              source_kind: n === 1 ? "system" : "mic",
              original: selected,
              selected,
              isolated: null,
              selected_isolated: false,
              interrupted: false,
              limited: false,
              stage: "ready",
              error: null,
              transcript: id,
            },
          ],
        };
      }
      if (command === "listen_control" && args.action.kind === "release")
        return null;
      return invoke(command, args);
    };
  });
  await button("听声克隆").click();
  const text = page.getByRole("textbox", { name: "逐字稿", exact: true });
  await expect(text).toHaveValue("take-1");
  await expect(button("重新识别")).toBeEnabled();
  await expect(button("启用本地自动识别")).toHaveCount(0);
  await text.fill("保留这段修改");
  await page.getByRole("checkbox", { name: /我已核对/ }).check();
  await page.getByRole("checkbox", { name: /我有权/ }).check();
  await button("听声克隆").click();
  await expect(text).toHaveValue("take-2");
  await expect(page.getByText("麦克风", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.capacities)).toEqual([8, 7]);
  await button("移除").click();
  await button("确认移除").click();
  await expect(text).toHaveValue("保留这段修改");
  expect(await page.evaluate(() => window.fixture.calls.filter(
    ({ command }) => ["prepare_model", "transcribe_voice_reference_audio"].includes(command),
  ))).toEqual([]);
  await expect(page.getByRole("list", { name: "本次录音" })).toHaveCount(0);
  await expect(button("保存到音色库")).toBeEnabled();
  await button("保存到音色库").click();
  await expect(
    page
      .locator('[data-slot="voice-inspector"]')
      .getByText("已保存到音色库", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("tab", { name: "音色库", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
});
