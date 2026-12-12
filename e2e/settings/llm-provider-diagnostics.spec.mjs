import { expect } from "@playwright/test";
import { test } from "../managed-browser.mjs";

const settings = "/settings?fixture=desktop&llmFixture=1&section=models&locale=zh";

test("connection first read uses the card region for loading and retry", async ({ flowBrowser }) => {
  const page = await flowBrowser.newPage({ viewport: { width: 720, height: 680 } });
  await page.goto(settings + "&holdLlmSnapshot=1");
  const results = page.locator('[data-slot="list-results"]');
  await expect(results.locator("ul > li")).toHaveCount(3);
  await expect(results).toHaveAttribute("aria-busy", "true");
  const add = page.getByRole("button", { name: "添加连接", exact: true });
  await expect(add).toBeDisabled();
  const loadingTop = (await results.boundingBox()).y;
  const finish = (failed) => page.waitForFunction((failed) => {
    const complete = window.fixture.finishLlmRead;
    if (!complete) return false;
    window.fixture.finishLlmRead = null;
    complete(failed);
    return true;
  }, failed);
  await finish(true);
  const failure = results.getByRole("alert");
  await expect(failure).toBeVisible();
  await failure.getByRole("button", { name: "重新读取" }).click();
  await expect(results).toHaveAttribute("aria-busy", "true");
  await finish(false);
  await expect(add).toBeEnabled();
  expect((await results.boundingBox()).y).toBe(loadingTop);
  await expect(results.getByRole("alert")).toHaveCount(0);
});

test("cloud and local presets automatically join returned models to the draft", async ({
  flowBrowser,
}) => {
  const page = await flowBrowser.newPage({ viewport: { width: 720, height: 680 } });
  await page.goto(settings);
  const add = page.getByRole("button", { name: "添加连接", exact: true });
  const search = page.getByRole("searchbox", { name: "搜索供应商" });
  const fetch = page.getByRole("button", { name: "获取模型列表" });
  const key = page.getByLabel("API 密钥", { exact: true });
  const catalog = page.getByRole("dialog", { name: "选择模型" });

  await add.press("Enter");
  await expect(search).toBeFocused();
  await search.fill("unmatched.example");
  await expect(page.getByText("没有匹配的供应商。")).toBeVisible();
  await expect(page.getByRole("radio", { name: "自定义连接" })).toBeVisible();
  await search.fill("深度求索");
  const deepseek = page.getByRole("radio", { name: "DeepSeek" });
  await deepseek.press("Space");
  await expect(deepseek).toBeChecked();
  await expect(deepseek).toBeFocused();
  await expect(search).toBeVisible();
  await deepseek.press("Tab");
  await expect(page.getByRole("link", { name: "获取密钥" })).toBeFocused();
  await expect(page.getByLabel("服务地址")).toBeHidden();
  await expect(page.getByRole("link", { name: "获取密钥" })).toHaveAttribute(
    "href",
    "https://platform.deepseek.com/api_keys",
  );
  await fetch.click();
  await expect(page.getByText("请输入此服务的 API 密钥。")).toBeVisible();
  await key.fill("fixture-provider-key");
  await key.press("Tab");
  await expect(page.getByRole("button", { name: "高级设置" })).toBeFocused();
  await expect(page.getByText("已自动加入 2 个模型")).toBeVisible();
  await expect(catalog).toBeHidden();
  await expect(page.getByRole("button", { name: "模型参数 Remote model" })).toBeVisible();
  await expect(page.getByRole("button", { name: "模型参数 Existing model" })).toBeVisible();
  expect(await page.evaluate(() => window.fixture.calls.find(
    (entry) => entry.command === "llm_list_remote_models",
  ).args)).toMatchObject({
    endpoint: "https://api.deepseek.com",
    protocol: "openai",
    connectionId: null,
    credential: "fixture-provider-key",
  });

  await search.fill("coding.dashscope.aliyuncs.com");
  await page.getByRole("radio", { name: /^百炼 Coding Plan/ }).click();
  await expect(key).toHaveValue("");
  await key.fill("fixture-coding-key");
  await page.evaluate(() => { window.fixture.emptyLlmList = true; });
  await fetch.click();
  await expect(page.getByText("预设候选来自厂商文档，实际可用性取决于套餐和账号。")).toBeVisible();
  await catalog.getByRole("checkbox", { name: "qwen3.7-plus" }).check();
  await catalog.getByRole("button", { name: "加入所选模型" }).click();
  await expect(page.getByRole("button", { name: "模型参数 qwen3.7-plus" })).toBeVisible();
  expect(await page.evaluate(() => window.fixture.calls.filter(
    (entry) => entry.command === "llm_list_remote_models",
  ).at(-1).args.endpoint)).toBe("https://coding.dashscope.aliyuncs.com/v1");

  await search.fill("深度求索");
  await deepseek.click();
  await expect(key).toHaveValue("fixture-provider-key");
  await expect(page.getByRole("button", { name: "模型参数 Remote model" })).toBeVisible();
  await expect(page.getByRole("button", { name: "模型参数 qwen3.7-plus" })).toBeHidden();

  await search.fill("127.0.0.1");
  await page.evaluate(() => { window.fixture.emptyLlmList = false; });
  await page.getByRole("radio", { name: "本机 Magpie" }).click();
  await expect(key).not.toHaveAttribute("required");
  await expect(page.getByText("已自动加入 2 个模型")).toBeVisible();
  await expect(page.getByRole("radio", { name: "本机 Magpie" })).toBeChecked();
  const remoteRow = page.getByRole("button", { name: "模型参数 Remote model" });
  await remoteRow.click();
  await page.getByRole("button", { name: "移除模型 Remote model" }).click();
  await page.getByRole("button", { name: "选择模型" }).click();
  await catalog.getByRole("button", { name: "刷新列表" }).click();
  await expect(catalog.getByRole("checkbox", { name: /^Remote model/ })).not.toBeChecked();
  await catalog.getByRole("button", { name: "取消" }).click();
  await expect(catalog).toBeHidden();
  await expect(remoteRow).toHaveCount(0);
  await page.getByRole("button", { name: "保存连接" }).click();
  await expect(page.getByRole("heading", { name: "本机 Magpie" })).toBeFocused();
  await expect(page.getByText("http://127.0.0.1:3425/v1", { exact: false })).toBeVisible();
  expect(await page.evaluate(() => window.fixture.calls.filter(
    (entry) => entry.command === "llm_list_remote_models",
  ).at(-1).args)).toMatchObject({ endpoint: "http://127.0.0.1:3425/v1", credential: "" });
  const writes = await page.evaluate(() => window.fixture.calls.filter(
    (entry) => entry.command === "llm_update_connection",
  ));
  expect(writes).toHaveLength(1);
  expect(writes[0].args.change).toMatchObject({
    name: "本机 Magpie",
    expectedRevision: null,
    models: [{ modelId: "example-model" }],
    credential: { kind: "keep" },
  });

  await page.getByRole("button", { name: "返回连接列表" }).click();
  const local = page.getByRole("button", { name: /^本地服务/ });
  const magpie = page.getByRole("button", { name: /^本机 Magpie/ });
  await expect(magpie).toBeFocused();
  await expect(magpie).toContainText("1 个模型");
  const narrowLocal = await local.boundingBox();
  const narrowMagpie = await magpie.boundingBox();
  expect(narrowMagpie.x).toBe(narrowLocal.x);
  expect(narrowMagpie.y).toBeGreaterThan(narrowLocal.y);

  await page.setViewportSize({ width: 1360, height: 900 });
  const wideLocal = await local.boundingBox();
  const wideMagpie = await magpie.boundingBox();
  expect(wideMagpie.y).toBe(wideLocal.y);
  expect(wideMagpie.x).toBeGreaterThan(wideLocal.x + wideLocal.width);
  const addBounds = await add.boundingBox();
  expect(wideMagpie.x + wideMagpie.width).toBeCloseTo(addBounds.x + addBounds.width, 0);
});

test("a changed key replaces automatic models while keeping edited models", async ({ flowBrowser }) => {
  const page = await flowBrowser.newPage();
  await page.goto(settings);
  await page.getByRole("button", { name: "添加连接", exact: true }).click();
  await page.getByRole("radio", { name: "DeepSeek", exact: true }).click();
  const key = page.getByLabel("API 密钥", { exact: true });
  const remote = page.getByRole("button", { name: "模型参数 Remote model" });
  const existing = page.getByRole("button", { name: "模型参数 Existing model" });
  await key.fill("fixture-key-a");
  await key.press("Tab");
  await expect(remote).toBeVisible();
  await remote.click();
  await page.getByLabel("上下文窗口（tokens，可选）").fill("65536");
  await page.evaluate(() => { window.fixture.emptyLlmList = true; });
  await key.fill("fixture-key-b");
  await expect(existing).toHaveCount(0);
  await expect(remote).toBeVisible();
  await key.press("Tab");
  await expect(page.getByText("服务未返回模型，可手动添加。")).toBeVisible();
  await page.evaluate(() => { window.fixture.emptyLlmList = false; });
  await page.getByRole("button", { name: "获取模型列表" }).click();
  await expect(existing).toBeVisible();
  await expect(page.getByLabel("上下文窗口（tokens，可选）")).toHaveValue("65536");
});

test("provider tags discard late discovery and clear drafts on return to the list", async ({
  flowBrowser,
}) => {
  const page = await flowBrowser.newPage({ viewport: { width: 720, height: 680 } });
  await page.goto(`${settings}&theme=dark`);
  const add = page.getByRole("button", { name: "添加连接", exact: true });
  const magpie = page.getByRole("radio", { name: "本机 Magpie" });
  const custom = page.getByRole("radio", { name: "自定义连接" });
  const name = page.getByLabel("连接名称", { exact: true });
  const key = page.getByLabel("API 密钥", { exact: true });
  const model = page.getByRole("button", { name: "模型参数 Remote model" });
  const writes = () => page.evaluate(() => window.fixture.llmWrites);
  await add.click();
  await page.evaluate(() => { window.fixture.delayLlmList = true; });
  await magpie.click();
  await page.waitForFunction(() => typeof window.fixture.releaseLlmList === "function");
  await magpie.press("ArrowRight");
  await expect(custom).toBeChecked();
  await expect(custom).toBeFocused();
  await name.fill("My gateway");
  await key.fill("fixture-custom-key");
  await page.evaluate(() => {
    window.fixture.delayLlmList = false;
    window.fixture.releaseLlmList();
  });
  await magpie.click();
  await expect(key).toHaveValue("");
  await expect(model).toBeVisible();
  await custom.click();
  await expect(name).toHaveValue("My gateway");
  await expect(key).toHaveValue("fixture-custom-key");
  await expect(model).toHaveCount(0);
  expect(await writes()).toBe(0);

  await page.getByRole("button", { name: "返回连接列表" }).click();
  await expect(add).toBeFocused();
  await add.click();
  await custom.click();
  await expect(name).toHaveValue("");
  await expect(key).toHaveValue("");
  expect(await writes()).toBe(0);
});

test("one diagnostic control reports ordered progress, failure and cancellation", async ({
  flowBrowser,
}) => {
  const page = await flowBrowser.newPage({ viewport: { width: 720, height: 680 } });
  await page.goto(`${settings}&theme=dark`);
  const connection = page.getByRole("button", { name: /^本地服务/ });
  const diagnose = page.getByRole("button", { name: "测试模型 示例模型" });
  const step = page.locator('[aria-current="step"]');
  const kinds = () => page.evaluate(() => window.fixture.calls
    .filter((entry) => entry.command === "llm_probe")
    .map((entry) => entry.args.kind));
  const ready = () => page.waitForFunction(
    () => typeof window.fixture.releaseLlmProbe === "function",
  );
  const release = async (error = null) => {
    await ready();
    await page.evaluate((failure) => window.fixture.releaseLlmProbe(failure), error);
  };

  await expect(connection).toBeVisible();
  await expect(diagnose).toHaveCount(0);
  await connection.press("Enter");
  await expect(page.getByRole("heading", { name: "本地服务" })).toBeFocused();
  await expect(diagnose).toHaveCount(0);
  const modelRow = page.getByRole("button", { name: "查看模型 示例模型" });
  await modelRow.press("Enter");
  await page.getByRole("button", { name: "将 示例模型 设为默认模型" }).click();
  await expect(page.getByText("默认", { exact: true })).toBeVisible();
  await expect(diagnose).toHaveCount(1);
  await page.evaluate(() => { window.fixture.delayLlmProbe = true; });
  await diagnose.click();
  await expect(step).toContainText("连接");
  await expect(diagnose).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^停止测试 示例模型/ })).toHaveText(/1\/3/);
  await release();
  await expect(step).toContainText("工具调用");
  await release();
  await expect(step).toContainText("结构化输出");
  await release();
  await expect(page.getByRole("status").filter({ hasText: "全部通过" })).toBeAttached();
  expect(await kinds()).toEqual(["connection", "tools", "structured"]);

  await diagnose.click();
  await release();
  await expect(step).toContainText("工具调用");
  await release("capability_unavailable");
  await expect(page.locator("p").getByText("测试未通过", { exact: true })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "结构化输出" }).last()).toContainText("本次未运行");
  await expect(page.getByText(/历史记录 · 通过/)).toBeVisible();
  expect(await kinds()).toEqual(["connection", "tools", "structured", "connection", "tools"]);

  await diagnose.click();
  await ready();
  await page.getByRole("button", { name: /^停止测试 示例模型/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "已停止" })).toBeAttached();
  expect((await kinds()).slice(5)).toEqual(["connection"]);
  const requests = await page.evaluate(() => window.fixture.calls
    .filter((entry) => ["llm_probe", "llm_cancel_probe"].includes(entry.command))
    .slice(-2));
  expect(requests[0].args.requestId).toBe(requests[1].args.requestId);
  await page.getByRole("button", { name: "编辑连接" }).click();
  await page.getByLabel("服务地址").fill("http://localhost:4321/v1");
  await page.getByRole("button", { name: "保存连接" }).click();
  await modelRow.click();
  await expect(page.getByRole("list", { name: "诊断记录" }).getByText("已过期", { exact: true })).toHaveCount(3);

  await page.getByRole("button", { name: "返回连接列表" }).click();
  await expect(connection).toBeFocused();
  await expect(connection.getByText("默认", { exact: true })).toBeVisible();
  await expect(connection.getByText("示例模型", { exact: true })).toBeVisible();
  await expect(diagnose).toHaveCount(0);
  await connection.click();
  await page.getByRole("button", { name: "删除", exact: true }).click();
  await page.getByRole("button", { name: "删除连接" }).click();
  await expect(page.getByText("已删除连接「本地服务」")).toBeVisible();
  await expect(connection).toHaveCount(0);
  await expect(page.getByRole("button", { name: "添加连接" })).toBeFocused();
});

test("connection deletion is confirmed in a dialog, retries after a busy host and reports completion", async ({
  flowBrowser,
}) => {
  const page = await flowBrowser.newPage({ viewport: { width: 720, height: 680 } });
  await page.goto(`${settings.replace("locale=zh", "locale=en")}&theme=dark`);
  const back = page.getByRole("button", { name: "Back to connections" });
  const connection = page.getByRole("button", { name: /^本地服务/ });
  const remove = page.getByRole("button", { name: "Delete", exact: true });
  const confirmation = page.getByRole("alertdialog", { name: "Delete connection “本地服务”?" });
  const confirm = confirmation.getByRole("button", { name: "Delete connection" });

  await connection.click();
  await remove.press("Enter");
  await expect(confirmation.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(confirmation).toBeHidden();
  await expect(remove).toBeFocused();
  await back.click();
  await expect(connection).toBeVisible();

  await connection.click();
  await page.evaluate(() => { window.fixture.failLlmDelete = true; });
  await remove.click();
  await confirm.click();
  await expect(confirmation.getByRole("alert")).toHaveText(
    "Connection in use. Wait for the task to finish, then try again.",
  );
  await expect(confirm).toBeEnabled();

  // 删除进行中：两个按钮禁用，Escape 不关闭弹窗；宿主回执后才收尾。
  await page.evaluate(() => { window.fixture.failLlmDelete = false; window.fixture.holdLlmDelete = true; });
  await confirm.click();
  await expect(confirm).toBeDisabled();
  await expect(confirmation.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(confirmation).toBeVisible();
  await page.evaluate(() => { window.fixture.holdLlmDelete = false; window.fixture.releaseLlmDelete(); });
  await expect(confirmation).toBeHidden();
  await expect(connection).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add connection" })).toBeFocused();
  const notice = page.getByText("Deleted connection “本地服务”");
  await expect(notice).toBeVisible();
  // Base UI 在提示未展开、关闭键未聚焦时对辅助技术隐藏该键；悬停展开后可点。
  await notice.hover();
  await page.getByRole("button", { name: "Dismiss notice" }).click();
  await expect(notice).toBeHidden();
});

test("credential cleanup reports completion once the reminder leaves the page", async ({
  flowBrowser,
}) => {
  const page = await flowBrowser.newPage({ viewport: { width: 720, height: 680 } });
  await page.goto(`${settings}&llmCleanupRequired=1`);
  const cleanup = page.getByRole("button", { name: "清理旧密钥" });
  const reminder = page.getByText("部分旧密钥尚未清理，请解锁系统凭据库后重试。");
  await expect(reminder).toBeVisible();
  // 失败时提醒留在原处并由页面说明原因，不出成功提示。
  await page.evaluate(() => { window.fixture.failLlmCleanup = true; });
  await cleanup.click();
  await expect(page.getByRole("alert")).toHaveText("系统凭据不可用，请解锁或重新配置密钥后重试。");
  await expect(reminder).toBeVisible();
  await expect(page.getByText("已清理旧密钥")).toHaveCount(0);
  await page.evaluate(() => { window.fixture.failLlmCleanup = false; });
  await cleanup.click();
  await expect(reminder).toHaveCount(0);
  await expect(page.getByRole("region", { name: "通知" })).toContainText("已清理旧密钥");
});

test("catalog retains selections across search and refresh errors and opens model parameters directly", async ({
  flowBrowser,
}) => {
  const page = await flowBrowser.newPage({ viewport: { width: 720, height: 680 } });
  await page.goto(`${settings}&llmCatalog=1`);
  await page.getByRole("button", { name: /^本地服务/ }).click();
  await page.getByRole("button", { name: "编辑连接" }).click();
  await page.getByRole("button", { name: "获取模型列表" }).click();
  const catalog = page.getByRole("dialog", { name: "选择模型" });
  const search = catalog.getByRole("searchbox", { name: "搜索模型" });
  const catalogButton = page.getByRole("button", { name: "选择模型", exact: true });
  const append = catalog.getByRole("button", { name: "加入所选模型" });
  await expect(search).toBeFocused();
  await expect(append).toBeInViewport();
  expect(await catalog.getByRole("group", { name: "可选模型" }).evaluate(
    (element) => element.scrollHeight > element.clientHeight,
  )).toBe(true);
  await expect(catalog.getByRole("checkbox", { name: /^Existing model/ })).toBeDisabled();
  await search.fill("unmatched-model");
  const empty = catalog.locator('[data-app-state="search"]');
  await expect(empty).toBeVisible();
  await empty.getByRole("button", { name: "清除筛选" }).click();
  await expect(search).toHaveValue("");
  await search.fill("remote-model");
  await catalog.getByRole("checkbox", { name: /^Remote model/ }).press("Space");
  await search.fill("sample/extra");
  await catalog.getByRole("checkbox", { name: /^Extra model/ }).check();
  await expect(catalog.getByText("已选 2 个")).toBeVisible();
  await search.fill("");
  await catalog.getByRole("checkbox", { name: "仅看已选" }).check();
  await expect(catalog.getByRole("checkbox", { name: /^Existing model/ })).toHaveCount(0);
  await expect(catalog.getByRole("checkbox", { name: /^Remote model/ })).toBeChecked();
  await page.evaluate(() => { window.fixture.failLlmList = true; });
  await catalog.getByRole("button", { name: "刷新列表" }).click();
  await expect(catalog.getByText("无法连接服务，请检查网络和地址。")).toBeVisible();
  await expect(catalog.getByText("已选 2 个")).toBeVisible();
  await append.click();
  await expect(catalog).toBeHidden();
  await expect(catalogButton).toBeFocused();

  const calls = (name) => page.evaluate(
    (command) => window.fixture.calls.filter((entry) => entry.command === command),
    name,
  );
  expect(await calls("llm_update_connection")).toHaveLength(0);
  await expect(page.getByRole("button", { name: "模型参数 Remote model" })).toBeVisible();
  await expect(page.getByRole("button", { name: "模型参数 Extra model" })).toBeVisible();
  await catalogButton.click();
  await expect(catalog.getByRole("checkbox", { name: /^Extra model/ })).toBeDisabled();
  expect(await calls("llm_list_remote_models")).toHaveLength(2);
  await catalog.getByRole("button", { name: "取消" }).click();
  await expect(catalog).toBeHidden();
  await page.getByRole("button", { name: "保存连接" }).click();

  const detailSearch = page.getByRole("searchbox", { name: "搜索模型" });
  await detailSearch.fill("sample/extra-model");
  const extraRow = page.getByRole("button", { name: "查看模型 Extra model" });
  await expect(extraRow).toBeVisible();
  await expect(page.getByRole("button", { name: "查看模型 Remote model" })).toHaveCount(0);
  await extraRow.press("Enter");
  await page.getByRole("button", { name: "配置参数" }).click();
  await expect(page.getByRole("button", { name: "模型参数 Extra model" })).toBeFocused();
  await expect(page.getByLabel("服务地址")).toBeHidden();
  const windowSize = page.getByLabel("上下文窗口（tokens，可选）");
  await expect(windowSize).toHaveValue("131072");
  await windowSize.fill("120000");
  await page.getByRole("button", { name: "保存连接" }).click();
  await expect(extraRow).toBeFocused();
  await expect(extraRow).toHaveAttribute("aria-expanded", "true");
  const saves = await calls("llm_update_connection");
  expect(saves[0].args.change.models.map(({ modelId }) => modelId)).toEqual([
    "example-model", "remote-model", "sample/extra-model",
  ]);
  expect(saves[1].args.change.models.at(-1)).toMatchObject({
    modelId: "sample/extra-model", contextWindow: 120000, maxOutputTokens: null,
  });
  await page.getByRole("button", { name: "配置参数" }).click();
  await windowSize.fill("512");
  await page.getByRole("button", { name: "返回连接详情" }).click();
  await expect(extraRow).toBeFocused();
  expect(await calls("llm_update_connection")).toHaveLength(2);
});

test("first save discovers and adds models up to the connection limit", async ({ flowBrowser }) => {
  const page = await flowBrowser.newPage({ viewport: { width: 1024, height: 680 } });
  await page.goto(`${settings}&llmCatalog=large`);
  const calls = () => page.evaluate(() => window.fixture.calls.filter(
    (entry) => entry.command === "llm_update_connection" || entry.command === "llm_list_remote_models",
  ));
  await page.getByRole("button", { name: "添加连接" }).click();
  await page.getByRole("radio", { name: "自定义连接" }).click();
  await page.getByLabel("连接名称").fill("Large catalog");
  await page.getByLabel("服务地址").fill("http://localhost:4000/v1");
  await page.evaluate(() => { window.fixture.delayLlmList = true; });
  await page.getByRole("button", { name: "保存连接" }).click();
  await page.waitForFunction(() => typeof window.fixture.releaseLlmList === "function");
  expect((await calls()).map((entry) => entry.command)).toEqual(["llm_list_remote_models"]);
  await page.evaluate(() => window.fixture.releaseLlmList());
  await expect(page.getByText("已自动加入 256 个模型")).toBeVisible();
  await expect(page.getByText("首次加入时已达容量上限，另有 15 个模型可在选择器中查看。")).toBeVisible();
  expect((await calls()).map((entry) => entry.command)).toEqual(["llm_list_remote_models"]);
  const filter = page.getByRole("searchbox", { name: "搜索模型" });
  await filter.fill("sample/extra-model");
  await expect(page.getByRole("button", { name: "模型参数 Extra model" })).toBeVisible();
  await expect(page.getByRole("button", { name: "模型参数 Remote model" })).toHaveCount(0);
  await page.getByRole("button", { name: "保存连接" }).click();
  await expect(page.getByRole("heading", { name: "Large catalog" })).toBeVisible();
  const result = await calls();
  expect(result.map((entry) => entry.command)).toEqual(["llm_list_remote_models", "llm_update_connection"]);
  expect(result[1].args.change.models).toHaveLength(256);
  expect(result[1].args.change.models[0].modelId).toBe("remote-model");
  expect(result[1].args.change.models[0].maxOutputTokens).toBeNull();
});
