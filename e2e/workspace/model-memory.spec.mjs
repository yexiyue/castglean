import { expect, test } from "@playwright/test";
import { openRightView } from "../chapter-task.mjs";

const url = "/project/fixture-project?fixture=desktop&analysis=1&modelMemory";
const model = page => page.getByRole("combobox", { name: "下次请求使用的模型" });
const effort = page => page.getByRole("button", { name: "思考强度" });
const switcher = page => page.getByRole("button", { name: /^切换会话：/ });
async function choose(page) {
  await model(page).click();
  await page.getByRole("option", { name: "第二模型", exact: true }).click();
  await effort(page).click();
  await page.getByRole("menuitemradio", { name: "高", exact: true }).click();
  await expect(effort(page)).toHaveAttribute("title", /· 高/);
}
test("a draft restores unsent choices and seeds only the model for a new conversation", async ({page}) => {
  await page.goto(url+"&no-default&holdSessionList");
  await openRightView(page,"assistant");
  await choose(page);
  await page.evaluate(() => window.fixture.releaseSessionList());
  await page.goto(url+"&no-default");
  await openRightView(page,"assistant");
  await expect(model(page)).toContainText("第二模型");
  await expect(effort(page)).toHaveAttribute("title", /· 高/);
  await switcher(page).click();
  await page.getByRole("button", {name:"新建会话",exact:true}).click();
  await expect(effort(page)).toHaveAttribute("title", /默认思考/);
  await expect(model(page)).toContainText("第二模型");
  expect(await page.evaluate(() => window.fixture.calls.some(c=>c.command==="agent_session_create"))).toBe(false);
});
test("older conversation restores overrides and requires consent after revision changes", async ({page}) => {
  await page.goto(url+"&existing&theme=dark");
  await openRightView(page,"assistant");
  await switcher(page).click();
  await page.getByRole("option", { name: "较早创建", exact: true }).click();
  await choose(page);
  await page.reload();
  await openRightView(page,"assistant");
  await expect(switcher(page)).toContainText("较早创建");
  await expect(model(page)).toContainText("第二模型");
  await expect(effort(page)).toHaveAttribute("title", /· 高/);
  await page.goto(url+"&existing&revised");
  await openRightView(page,"assistant");
  await page.getByRole("button", {name:"确认使用"}).click();
  await expect(effort(page)).toHaveAttribute("title", /· 高/);
  await page.goto(url+"&existing&removed");
  await openRightView(page,"assistant");
  await expect(page.getByText("本会话原来的模型已不可用，请重新选择。")).toBeVisible();
});
test("a failed preference write can be retried without sending", async ({page}) => {
  await page.setViewportSize({width: 380, height:720});
  await page.goto(url+"&no-default&failPreference&locale=en&theme=dark");
  await openRightView(page,"assistant");
  await page.getByRole("combobox",{name:"Model for the next request"}).click();
  await page.getByRole("option",{name:"第二模型",exact:true}).click();
  const alert = page.getByRole("alert").filter({hasText:"Could not save conversation preferences."});
  await alert.getByRole("button",{name:"Retry"}).click();
  await expect(alert).toBeHidden();
  await expect.poll(()=>page.evaluate(()=>JSON.parse(sessionStorage.modelMemory).defaultModel.modelId)).toBe("second");
  expect(await page.evaluate(()=>window.fixture.calls.some(c=>c.command==="agent_start"))).toBe(false);
});
test("a delayed history refresh cannot replace a newer model choice", async ({page}) => {
  await page.goto(url+"&subagentControls=1");
  await openRightView(page,"assistant");
  const input = page.getByRole("textbox",{name:"工程问题或补充说明"});
  await input.fill("检查目录");
  await input.press("Enter");
  await page.waitForFunction(()=>typeof window.fixture.resetAgent==="function");
  const subscriptions = () => page.evaluate(()=>window.fixture.calls.filter(c=>c.command==="agent_subscribe").length);
  const before = await subscriptions();
  await page.evaluate(()=>{
    window.fixture.holdAgentHistory = true;
    window.fixture.resetAgent();
  });
  await page.waitForFunction(()=>typeof window.fixture.releaseAgentHistory==="function");
  await choose(page);
  await page.evaluate(()=>window.fixture.releaseAgentHistory());
  await expect.poll(subscriptions).toBeGreaterThan(before);
  await expect(model(page)).toContainText("第二模型");
  await expect(effort(page)).toHaveAttribute("title", /· 高/);
});
test("a failed default write retains the session selection and offers retry", async ({page}) => {
  await page.goto(url+"&no-default&failDefault");
  await openRightView(page,"assistant");
  await model(page).click();
  await page.getByRole("option",{name:"第二模型",exact:true}).click();
  const alert = page.getByRole("alert").filter({hasText:"会话选择已保存，未能设置默认模型。"});
  await expect(alert).toBeVisible();
  await expect(model(page)).toContainText("第二模型");
  await alert.getByRole("button",{name:"重试"}).click();
  await expect(alert).toBeHidden();
  await expect.poll(()=>page.evaluate(()=>JSON.parse(sessionStorage.modelMemory).defaultModel.modelId)).toBe("second");
});
