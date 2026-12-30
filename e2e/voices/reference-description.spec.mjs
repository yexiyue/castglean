import { expect, test } from "@playwright/test";

async function openClone(page, flags = "") {
  await page.goto(`/voices/clone?fixture=desktop&asrMissing${flags}`);
  await expect(
    page.getByRole("heading", { name: "音色克隆", level: 1, exact: true }),
  ).toBeVisible();
  const description = page.getByRole("textbox", { name: "声音描述" });
  const pick = page.getByRole("button", { name: "导入音频", exact: true });
  await expect(pick).toBeVisible();
  await expect(description).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /麦克风录音|用麦克风录制/ }),
  ).toHaveCount(0);
  await pick.click();
  await expect(description).toHaveValue(/青年女声/);
  return { description, pick };
}

function requests(page) {
  return page.evaluate(() =>
    window.fixture.calls
      .filter(({ command }) => command === "describe_voice_reference_audio")
      .map(({ args: { audio, onlineTarget, transcript, traits } }) => ({
        audio,
        onlineTarget,
        transcript,
        traits,
      })),
  );
}

test("reference-description-assist", async ({ page }) => {
  const { description, pick } = await openClone(page);
  const options = page.getByRole("button", { name: "声音特征与描述选项" });
  await options.click();
  await expect(page.getByText("听感估计")).toBeVisible();
  const trait = page.getByRole("button", { name: "温暖柔和" });
  await trait.click();
  await expect(description).toHaveValue(/青年女声.*温暖柔和/);
  await expect(trait).toBeDisabled();
  await expect(description).toBeFocused();

  // A deliberate edit matching the original default is still a manual edit.
  await description.fill("我的声音");
  await pick.click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.fixture.calls.some(
          ({ command, args }) =>
            command === "analyze_voice_reference_audio" &&
            args.audio === "staged-audio-2",
        ),
      ),
    )
    .toBe(true);
  const regenerate = page.getByRole("button", { name: "自动生成描述" });
  await expect(regenerate).toBeEnabled();
  await expect(description).toHaveValue("我的声音");
  expect(await requests(page)).toHaveLength(1);

  await regenerate.click();
  await expect(description).toHaveValue(/青年女声/);
  expect((await requests(page)).at(-1)).toEqual({
    audio: "staged-audio-2",
    onlineTarget: null,
    transcript: null,
    traits: [],
  });
});

test("online description needs consent and an explicit click for this audio", async ({
  page,
}) => {
  const { description, pick } = await openClone(page, "&voiceLlm&llmFixture");
  const snippet = "甲".repeat(119) + "🌳";
  await page
    .getByRole("textbox", { name: "逐字稿" })
    .fill(snippet + "不会发送");
  const options = page.getByRole("button", { name: "声音特征与描述选项" });
  await options.click();
  await page.getByRole("button", { name: "温暖柔和" }).click();
  const consent = page.getByRole("checkbox", { name: /允许点击 AI 生成描述/ });
  await expect(consent).not.toBeChecked();
  await consent.check();
  expect(await requests(page)).toEqual([
    {
      audio: "staged-audio-1",
      onlineTarget: null,
      transcript: null,
      traits: [],
    },
  ]);
  await page.getByRole("button", { name: "AI 生成描述" }).click();
  await expect(description).not.toHaveValue(/温暖柔和/);
  expect((await requests(page)).at(-1)).toEqual({
    audio: "staged-audio-1",
    onlineTarget: { model: { connectionId: "connection-1", modelId: "model-1" }, revision: 1 },
    transcript: snippet,
    traits: ["温暖柔和"],
  });

  await description.fill("手写的声音描述");
  await pick.click();
  await expect(
    page.getByRole("button", { name: "自动生成描述" }),
  ).toBeEnabled();
  await options.click();
  await expect(consent).not.toBeChecked();
  await expect(description).toHaveValue("手写的声音描述");
  expect(await requests(page)).toHaveLength(2);
});

test("a late description cannot replace an edit even if the user typed the same text again", async ({
  page,
}) => {
  const { description } = await openClone(page);
  await description.fill("手写描述");
  await page.evaluate(() => {
    const bridge = window.__TAURI_INTERNALS__;
    const invoke = bridge.invoke.bind(bridge);
    bridge.invoke = async (command, ...args) => {
      const result = await invoke(command, ...args);
      if (command === "describe_voice_reference_audio") {
        await new Promise((resolve) => {
          window.fixture.finishDescription = resolve;
        });
      }
      return result;
    };
  });
  await page.getByRole("button", { name: "自动生成描述" }).click();
  await page.waitForFunction(() => !!window.fixture.finishDescription);
  await description.clear();
  await expect(description).toHaveAttribute("aria-invalid", "true");
  await description.fill("手写描述");
  await page.evaluate(() => window.fixture.finishDescription());
  await expect(description).toHaveValue("手写描述");
});
