import { expect, test } from "@playwright/test";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const transcript = (page) =>
  page.getByRole("textbox", { name: "逐字稿", exact: true });
const requests = (page, command) =>
  page.evaluate(
    (name) =>
      window.fixture.calls
        .filter((call) => call.command === name)
        .map((call) => call.args),
    command,
  );

async function prepareReference(page) {
  await page.goto(
    "/voices/clone?fixture=desktop&referenceRecovery&designCandidate&unattributedCandidate&asrMissing",
  );
  await expect(
    page.getByRole("heading", { name: "音色克隆", level: 1, exact: true }),
  ).toBeVisible();
  await button(page, "导入音频").click();
  await page.getByLabel("音色名称").fill("公开录音");
  await page.getByLabel("声音描述").fill("温和沉稳的女声");
  await transcript(page).fill("公开参考文本");
  await page
    .getByRole("checkbox", { name: "我已核对逐字稿与录音一致" })
    .check();
  await page
    .getByRole("checkbox", { name: "我有权使用这段录音克隆声音" })
    .check();
  await expect(button(page, "保存到音色库")).toBeEnabled();
}

async function expectLibrary(page) {
  await expect(page).toHaveURL(/\/voices\/?(?:[?#]|$)/);
  await expect(
    page.getByRole("tab", { name: "音色库", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
}

async function expectRecoveredVoice(page) {
  const inspector = page.getByRole("region", { name: "公开录音", exact: true });
  await expect(
    inspector.getByText("已保存到音色库", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("已保存到音色库", { exact: true })).toHaveCount(
    1,
  );
  await expect(button(page, "查看音色「公开录音」")).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(button(inspector, "导入新书")).toBeVisible();
  await expect(button(inspector, "去书中确认")).toBeVisible();
}

async function returnToCenter(page) {
  await page
    .locator('[data-slot="page-heading"]')
    .getByRole("link", { name: "音色中心", exact: true })
    .click();
}

async function openDesign(page) {
  await page.getByRole("link", { name: "文字设计", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "文字设计", level: 1, exact: true }),
  ).toBeVisible();
}

async function expectNoCloneCandidates(page) {
  await expect(page.getByRole("article", { name: "独立候选" })).toBeVisible();
  await expect(page.getByRole("article", { name: "公开录音" })).toHaveCount(0);
}

for (const lost of ["create", "save"]) {
  test(`lost ${lost} receipt survives navigation and replays only the missing step`, async ({
    page,
  }) => {
    await prepareReference(page);
    await page.evaluate((step) => {
      if (step === "create") window.fixture.loseReferenceReply = true;
      else window.fixture.loseCandidateSave = true;
    }, lost);
    await button(page, "保存到音色库").click();
    const retry = button(page, "重试未保存的录音");
    await expect(retry).toBeVisible();
    await returnToCenter(page);
    await openDesign(page);
    await expectNoCloneCandidates(page);
    await returnToCenter(page);
    await page.getByRole("link", { name: "音色克隆", exact: true }).click();
    await expect(page.getByText("公开录音", { exact: true })).toBeVisible();
    await expect(page.getByText("公开参考文本", { exact: true })).toBeVisible();
    await retry.click();
    await expectLibrary(page);
    await expectRecoveredVoice(page);
    const create = await requests(page, "create_voice_reference_candidate");
    const save = await requests(page, "save_voice_candidate");
    expect(create).toHaveLength(lost === "create" ? 2 : 1);
    expect(save).toHaveLength(lost === "save" ? 2 : 1);
    expect(create[0].key).toBeTruthy();
    expect(create[0]).toMatchObject({
      audio: "staged-audio-1",
      name: "公开录音",
      description: "温和沉稳的女声",
      transcript: "公开参考文本",
    });
    const replayed = lost === "create" ? create : save;
    expect(replayed[1]).toEqual(replayed[0]);
    expect(await requests(page, "pick_voice_reference_audio")).toHaveLength(1);
    expect(await page.evaluate(() => window.fixture.referenceSelections)).toBe(
      2,
    );
  });
}

test("retrying a failed library read opens the saved clone without saving again", async ({
  page,
}) => {
  await prepareReference(page);
  await page.evaluate(() => {
    window.fixture.failVoiceRead = true;
  });
  await button(page, "保存到音色库").click();
  await expectLibrary(page);
  await expect(page.getByText("无法读取音色库", { exact: true })).toBeVisible();
  await expect(page.getByText("已保存到音色库", { exact: true })).toHaveCount(
    0,
  );
  const reads = await requests(page, "list_library_voices");
  await page.evaluate(() => {
    window.fixture.failVoiceRead = false;
  });
  await button(page, "重试").click();
  await expectRecoveredVoice(page);
  await expect(page.getByText("无法读取音色库", { exact: true })).toHaveCount(
    0,
  );
  expect((await requests(page, "list_library_voices")).length).toBeGreaterThan(
    reads.length,
  );
  expect(await requests(page, "create_voice_reference_candidate")).toHaveLength(
    1,
  );
  expect(await requests(page, "save_voice_candidate")).toHaveLength(1);
});

test("a studio refresh failure after saving only retries the read", async ({
  page,
}) => {
  await prepareReference(page);
  await page.evaluate(() => {
    window.fixture.failStudioReadAfterReference = true;
  });
  await button(page, "保存到音色库").click();
  await expectLibrary(page);
  await expectRecoveredVoice(page);
  await openDesign(page);
  const retry = button(page, "重试读取");
  await expect(retry).toBeVisible();
  const before = await requests(page, "voice_studio_snapshot");
  await page.evaluate(() => {
    window.fixture.failStudioRead = false;
  });
  await retry.click();
  await expect(retry).toBeHidden();
  await expectNoCloneCandidates(page);
  await expect
    .poll(async () => (await requests(page, "voice_studio_snapshot")).length)
    .toBeGreaterThan(before.length);
  expect(await requests(page, "create_voice_reference_candidate")).toHaveLength(
    1,
  );
  expect(await requests(page, "save_voice_candidate")).toHaveLength(1);
});

test("cancelling the file picker leaves the reviewed draft intact", async ({
  page,
}) => {
  await prepareReference(page);
  await page.evaluate(() => {
    window.fixture.cancelReference = true;
  });
  await button(page, "导入音频").click();
  await page.waitForFunction(() => window.fixture.referenceSelections === 2);
  await expect(button(page, "导入音频")).toBeEnabled();
  await expect(transcript(page)).toHaveValue("公开参考文本");
  await expect(button(page, "保存到音色库")).toBeEnabled();
  expect(await requests(page, "discard_voice_reference_audio")).toHaveLength(0);
});
