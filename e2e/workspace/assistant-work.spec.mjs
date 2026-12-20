import { expect, test } from "@playwright/test";
import { openRightView } from "../chapter-task.mjs";

const project =
  "/project/fixture-project?fixture=desktop&analysis=1&subagentControls=1&sessionWork=1";
for (const english of [false, true]) {
  test(`plan, child artifacts and editable queue (${english ? "en dark narrow" : "zh light"})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: english ? 390 : 1180, height: 760 });
    await page.goto(project + (english ? "&locale=en&theme=dark" : ""));
    await openRightView(page, "assistant");
    const input = page.getByRole("textbox", {
      name: english
        ? "Project question or additional details"
        : "工程问题或补充说明",
    });
    await input.fill("检查章节顺序");
    await input.press("Enter");
    const plan = page.getByRole("button", {
      name: english ? "Processing 18/22" : "处理中 18/22",
    });
    await plan.click();
    const current = page.getByText("核对章节 19", { exact: true });
    await expect(current).toBeInViewport();
    await expect(page.getByRole("dialog")).toHaveCSS("opacity", "1");
    await expect(current.locator("..").locator("..")).toHaveCSS("opacity", "1");
    await page.screenshot({
      path: test.info().outputPath("plan.png"),
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await page
      .getByRole("button", {
        name: english ? "View subagent: 第二章分析" : "查看子任务：第二章分析",
      })
      .click();
    const pane = page.locator("[data-current-subagent-pane]");
    await pane
      .getByRole("button", { name: english ? "Processing 0/1" : "处理中 0/1" })
      .click();
    await expect(page.getByText("确认第二章归属")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(
      pane.getByRole("button", {
        name: english ? "View chapter analysis" : "查看章节分析",
      }),
    ).toBeVisible();
    await pane.locator("[data-subagent-back]").click();

    const later = page.getByRole("button", {
      name: english ? "Queue for later" : "完成后再做",
      exact: true,
    });
    for (const value of ["核对前言", "复查末章"]) {
      await input.fill(value);
      await later.click();
      await expect(input).toHaveValue("");
    }
    await input.fill("草稿留在这里");
    const queued = page.getByRole("button", {
      name: english ? /Queued · 2/ : /待发送 · 2/,
    });
    await queued.click();
    const list = page.getByRole("dialog").getByRole("list");
    const rows = list.getByRole("listitem");
    await rows
      .last()
      .getByRole("button", { name: english ? "Move up" : "上移" })
      .click();
    await expect(rows.first()).toContainText("复查末章");
    await rows
      .first()
      .getByRole("button", {
        name: english ? "Edit queued message" : "编辑待发送消息",
      })
      .click();
    await list.getByRole("textbox").fill("复查末章标题");
    await list
      .getByRole("button", { name: english ? "Save" : "保存", exact: true })
      .click();
    await expect(rows.first()).toContainText("复查末章标题");
    await rows
      .last()
      .getByRole("button", {
        name: english ? "Remove queued message" : "移除待发送消息",
      })
      .click();
    await expect(rows).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(input).toHaveValue("草稿留在这里");
    expect(
      await page.evaluate(
        () =>
          window.fixture.calls.filter((c) => c.command === "agent_control")
            .length,
      ),
    ).toBe(0);
    await page
      .getByRole("button", {
        name: english ? /Switch conversation|Switch session/i : /切换会话/,
      })
      .click();
    await expect(page.getByRole("option").first()).toContainText(
      english ? /running/i : "运行中",
    );
    await page.keyboard.press("Escape");
    await page.evaluate(() => window.fixture.settleActivity());
    await page.evaluate(() => window.fixture.advanceQueued());
    await expect(
      page.getByText("已处理排队消息。", { exact: true }),
    ).toBeVisible();
    await expect(input).toHaveValue("草稿留在这里");
    expect(
      await page.evaluate(
        () =>
          window.fixture.calls.filter((c) => c.command === "agent_start")
            .length,
      ),
    ).toBe(1);
  });
}

for (const approval of [false, true]) {
  test(`switching conversations focuses the pending ${approval ? "approval" : "question"}`, async ({
    page,
  }) => {
    await page.goto(
      `/project/fixture-project?fixture=desktop&analysis=1&agentInterrupt=1${approval ? "&agentApproval=1" : ""}`,
    );
    await openRightView(page, "assistant");
    const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
    await input.fill("需要确认规则");
    await input.press("Enter");
    await expect(page.getByRole("button", { name: approval ? "生成 1 条试听" : "提交回答并继续任务" })).toBeVisible();
    const switcher = page.getByRole("button", { name: /切换会话/ });
    await switcher.click();
    await page.getByRole("button", { name: "新建会话", exact: true }).click();
    await input.fill("另一份草稿");
    await switcher.click();
    await page
      .getByRole("option", { name: approval ? /待审批/ : /待回答/ })
      .click();
    await expect(
      approval
        ? page.getByRole("button", { name: "生成 1 条试听" })
        : page.locator('form[id^="agent-answers-"] textarea'),
    ).toBeFocused();
  });
}

test("a child result opens the published version in its chapter", async ({
  page,
}) => {
  await page.goto(project);
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("检查章节顺序");
  await input.press("Enter");
  await page.getByRole("button", { name: "查看子任务：第二章分析" }).click();
  await page
    .locator("[data-current-subagent-pane]")
    .getByRole("button", { name: "查看章节分析" })
    .click();
  await expect(
    page.getByRole("button", { name: "返回 AI 助手" }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.fixture.calls.some(
          (call) =>
            call.command === "chapter_analysis_segments" &&
            call.args.versionId === "child-version" &&
            Object.keys(call.args.range).sort().join(",") === "end,start",
        ),
      ),
    )
    .toBe(true);
});

test("replaying a running turn with a follow-up preserves the reading position", async ({ page }) => {
  await page.goto(project + "&longAssistantReply=1&deferFollowup=1");
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("核对两章");
  await input.press("Enter");
  const log = page.getByRole("log");
  const paragraph = log.getByText("Reading sample 1", { exact: true });
  await expect(paragraph).toBeAttached();
  await input.fill("请注明两章的物品");
  await page.getByRole("button", { name: "发送补充", exact: true }).click();
  await expect(input).toHaveValue("");
  await log.evaluate(el => { el.scrollTop = 120; });
  await expect.poll(() => log.evaluate(el => el.scrollTop)).toBe(120);
  await paragraph.evaluate(el => {
    const viewport = el.closest('[role="log"]');
    const y = el.getBoundingClientRect().y;
    window.followupDrift = 0;
    window.sampleFollowup = true;
    function sample() {
      window.followupDrift = Math.max(window.followupDrift,
        Math.abs(el.getBoundingClientRect().y - y), Math.abs(viewport.scrollTop - 120));
      if (window.sampleFollowup) requestAnimationFrame(sample);
    }
    sample();
    window.fixture.holdAgentHistory = true;
    window.fixture.resetAgent();
  });
  await page.waitForFunction(() => typeof window.fixture.releaseAgentHistory === "function");
  await page.evaluate(() => window.fixture.releaseAgentHistory());
  await expect.poll(() => page.evaluate(() =>
    window.fixture.calls.filter(c => c.command === "agent_subscribe").length)).toBe(2);
  await expect(log.getByText("请注明两章的物品", { exact: true })).toBeAttached();
  expect(await page.evaluate(async () => {
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    window.sampleFollowup = false;
    return window.followupDrift;
  })).toBeLessThanOrEqual(1);
});
