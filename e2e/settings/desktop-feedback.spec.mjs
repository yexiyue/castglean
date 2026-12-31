import { expect, test } from "@playwright/test";

const about = "/settings?section=about&fixture=desktop&analyticsOff=1";
const first = "8d2fc125-6794-0000-2d9e-95c3c598e118";
const second = "6f5fdc63-62ff-44d6-a9f7-d984de26ebfc";
const trigger = (page) => page.getByRole("button", { name: /^意见反馈/ });
const button = (page, name) => page.getByRole("button", { name, exact: true });

async function mockRelease(page) {
  const server = { calls: [], sent: [], reads: [], fail: false, tickets: new Map() };
  await page.route("**/src/lib/posthog-config.ts*", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `
      export const US_INGEST = "https://us.i.posthog.com";
      export const desktopPostHogConfig = () => ({ apiHost: US_INGEST, apiKey: "phc_test" });
      export const usDesktopProjectKey = () => desktopPostHogConfig().apiKey;
    `,
    }),
  );
  await page.route("https://*.i.posthog.com/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());

    const path = url.pathname.split("/widget/").at(-1);
    server.calls.push(path);
    if (path === "attachments") {
      (server.uploads ??= []).push(request.postDataBuffer().toString("latin1"));
      if (server.rejectUpload) return route.fulfill({status:429});
      return route.fulfill({json:{id:crypto.randomUUID()}});
    }
    const body = request.postDataJSON();
    if (path.endsWith("/config"))
      return route.fulfill({ json: { conversations: { enabled: true, token: "test-only" } } });
    const widget = body?.widget_session_id ?? url.searchParams.get("widget_session_id");
    if (path === "message") {
      server.sent.push(body);
      if (server.fail) return route.fulfill({ status: 503 });
      const id = body.ticket_id ?? (server.tickets.has(first) ? second : first);
      const ticket = server.tickets.get(id) ?? {
        id,
        widget,
        messages: [],
        unread_count: 0,
        status: "open",
        created_at: new Date().toISOString(),
      };
      const message = {
        id: String(server.sent.length),
        attachments: (body.attachment_ids ?? []).map((_, i) => ({
          name: `image-${i + 1}.png`, content_type: "image/png",
        })),
        content: [body.message, ...(body.attachment_ids ?? []).map((_, i) => `image-${i+1}.png`)].filter(Boolean).join("\n\n"),
        created_at: new Date().toISOString(),
        author_type: "customer",
      };
      ticket.messages.push(message);
      ticket.last_message = message.content;
      server.tickets.set(id, ticket);
      return route.fulfill({
        json: { message_id: message.id, ticket_id: id, created_at: message.created_at },
      });
    }
    if (path === "tickets") {
      const results = [...server.tickets.values()].filter((row) => row.widget === widget);
      return route.fulfill({ json: { results, count: results.length } });
    }
    const id = path.split("/")[1];
    const ticket = server.tickets.get(id);
    if (!ticket || ticket.widget !== widget) return route.fulfill({ status: 403 });
    if (path.endsWith("/read")) {
      server.reads.push(id);
      ticket.unread_count = 0;
      return route.fulfill({ json: { success: true, unread_count: 0 } });
    }
    if (server.hold === id) await server.wait;
    const after = url.searchParams.get("after");
    return route.fulfill({
      json: {
        ticket_id: id,
        unread_count: ticket.unread_count,
        has_more: false,
        messages: ticket.messages.filter((m) => !after || m.created_at > after),
      },
    });
  });
  return server;
}

test("two-way feedback survives reload without analytics; read and disconnect are explicit", async ({
  page,
}, info) => {
  const server = await mockRelease(page);
  await page.setViewportSize({ width: 1024, height: 680 });
  await page.goto(about);
  await trigger(page).click();
  const field = page.getByRole("textbox", { name: "反馈内容" });
  await field.fill("   ");
  await expect(button(page, "发送反馈")).toBeDisabled();
  await field.fill("  希望支持更多快捷键  ");
  await page.keyboard.press("Escape");
  expect(server.calls).toEqual([]);
  await trigger(page).click();
  await expect(field).toHaveValue("  希望支持更多快捷键  ");
  server.fail = true;
  await button(page, "发送反馈").click();
  await expect(page.getByRole("alert")).toContainText("无法确认送达");
  await expect(field).toHaveValue("  希望支持更多快捷键  ");
  server.fail = false;
  await button(page, "发送反馈").click();
  await expect(page.getByRole("log").getByText("希望支持更多快捷键")).toBeVisible();
  expect(server.sent[0]).toEqual(server.sent[1]);
  expect(server.sent[1].distinct_id).not.toBe(server.sent[1].widget_session_id);
  expect(JSON.stringify(server.sent)).not.toContain("inst_fixture");
  const ticket = server.tickets.get(first);
  ticket.unread_count = 1;
  ticket.last_message = "你希望添加哪些快捷键？";
  ticket.messages.push({
    id: "reply",
    created_at: new Date().toISOString(),
    author_type: "human",
    content: ticket.last_message,
  });
  await page.reload();
  await expect(trigger(page)).toHaveAccessibleName("意见反馈，有新回复");
  await trigger(page).click();
  await expect(page.getByText("新回复", { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("inbox.png") });
  expect(server.reads).toEqual([]);
  await page.getByText(ticket.last_message).click();
  await expect(page.getByRole("log").getByText(ticket.last_message)).toBeVisible();
  await expect.poll(() => server.reads).toEqual([first]);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(
    page.locator('[data-slot="rail-footer"] [aria-label="意见反馈"]:visible'),
  ).toHaveCount(1);
  await field.fill("切换到下一章");
  await button(page, "发送回复").click();
  await expect(page.getByRole("log").getByText("切换到下一章")).toBeVisible();
  await field.fill("还有上一章");
  await button(page, "发送回复").click();
  await expect(page.getByRole("log").getByText("还有上一章")).toBeVisible();
  await expect(page.getByRole("log").getByText("切换到下一章")).toBeVisible();
  expect(server.sent.at(-1).ticket_id).toBe(first);
  expect(server.reads).toEqual([first]);
  await page.screenshot({ path: info.outputPath("thread.png") });
  await button(page, "返回反馈列表").click();
  await button(page, "断开本机").click();
  await button(page, "取消").click();
  await button(page, "断开本机").click();
  await button(page, "确认断开").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.reload();
  await trigger(page).click();
  await expect(button(page, "发送反馈")).toBeVisible();
  await field.fill("新的独立反馈");
  await button(page, "发送反馈").click();
  await expect(page.getByRole("log").getByText("新的独立反馈")).toBeVisible();
  expect(server.sent.at(-1).widget_session_id).not.toBe(ticket.widget);
  expect(server.sent.at(-1).distinct_id).not.toBe(server.sent[0].distinct_id);
});

test("ticket drafts and delayed reads never cross conversations", async ({ page }) => {
  const server = await mockRelease(page);
  await page.goto(about);
  await trigger(page).click();
  const field = page.getByRole("textbox", { name: "反馈内容" });
  for (const text of ["第一条", "第二条"]) {
    await field.fill(text);
    await button(page, "发送反馈").click();
    await expect(page.getByRole("log").getByText(text)).toBeVisible();
    await field.fill(text + "草稿");
    if (text === "第一条") {
      await imageEvent(field, "paste");
      await expect(button(page, "预览图片 1")).toBeVisible();
    }
    await button(page, "返回反馈列表").click();
    if (text === "第一条") await button(page, "新建反馈").click();
  }
  let finish;
  server.hold = first;
  server.wait = new Promise((resolve) => {
    finish = resolve;
  });
  await page.getByText("第一条", { exact: true }).click();
  await expect(field).toHaveValue("第一条草稿");
  await expect(button(page, "预览图片 1")).toBeVisible();
  await button(page, "返回反馈列表").click();
  await page.getByText("第二条", { exact: true }).click();
  finish();
  await expect(field).toHaveValue("第二条草稿");
  await expect(button(page, "预览图片 1")).toHaveCount(0);
  await expect(page.getByRole("log")).toHaveText(/第二条/);
  await expect(page.getByRole("log")).not.toContainText("第一条");
});

test("global disable keeps the public GitHub fallback", async ({ page }) => {
  const server = await mockRelease(page);
  await page.goto(about + "&telemetryDisabled=1");
  await expect(page.getByText("GitHub Issues")).toBeVisible();
  await expect(trigger(page)).toHaveCount(0);
  expect(server.calls).toEqual([]);
});

test("new feedback fits a small dark English window", async ({ page }, info) => {
  const server = await mockRelease(page);
  await page.setViewportSize({ width: 600, height: 450 });
  await page.goto(about + "&locale=en&theme=dark");
  await button(page, "Feedback").click();
  const dialog = page.getByRole("dialog", { name: "New feedback" });
  await expect(dialog.getByRole("button", { name: "Send feedback" })).toBeInViewport();
  await expect(dialog.getByRole("textbox")).toHaveAttribute("maxlength", "2000");
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: info.outputPath("dark.png") });
  expect(server.calls).toEqual([]);
});

test("disconnect in another window revokes the active thread and draft", async ({ page }) => {
  await mockRelease(page);
  await page.goto(about);
  await trigger(page).click();
  const field = page.getByRole("textbox", { name: "反馈内容" });
  await field.fill("第一台设备");
  await button(page, "发送反馈").click();
  await expect(page.getByRole("log")).toContainText("第一台设备");
  await field.fill("仅本次会话可见");
  await imageEvent(field, "paste");
  await expect(button(page, "预览图片 1")).toBeVisible();
  const other = await page.context().newPage();
  await mockRelease(other);
  await other.goto(about);
  await trigger(other).click();
  await button(other, "断开本机").click();
  await button(other, "确认断开").click();
  await expect(other.getByRole("dialog")).toHaveCount(0);
  await other.close();
  await expect(page.getByRole("dialog")).toBeHidden();
  await trigger(page).click();
  await expect(field).toHaveValue("");
  await expect(button(page, "发送反馈")).toBeVisible();
});

test("a blurred window does not mark a new reply read when the log scrolls", async ({ page }) => {
  const server = await mockRelease(page);
  await page.goto(about);
  await trigger(page).click();
  await page.getByRole("textbox", { name: "反馈内容" }).fill("测试长对话");
  await button(page, "发送反馈").click();
  const log = page.getByRole("log");
  await expect(log).toContainText("测试长对话");
  const ticket = server.tickets.get(first);
  const reply = (id, content) => ({
    id,
    content,
    created_at: new Date(Date.now() + Number(id) * 100).toISOString(),
    author_type: "human",
  });
  ticket.messages.push(reply("2", "长对话\n".repeat(50)));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(log).toContainText("长对话 长对话");
  await log.evaluate((el) => {
    el.scrollTop = 0;
    el.dispatchEvent(new Event("scroll"));
  });
  ticket.messages.push(reply("3", "还需要其他帮助吗"));
  ticket.unread_count = 1;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(log).toContainText("还需要其他帮助吗");
  await page.evaluate(() => {
    document.hasFocus = () => false;
  });
  await log.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    el.dispatchEvent(new Event("scroll"));
  });
  await expect.poll(() => log.evaluate((el) => el.scrollTop > 0)).toBe(true);
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  expect(server.reads).toEqual([]);
  await page.evaluate(() => {
    delete document.hasFocus;
    window.dispatchEvent(new Event("focus"));
  });
  await expect.poll(() => server.reads).toEqual([first]);
});

async function imageEvent(field, kind) {
  await field.evaluate(async (el, event) => {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#0e5666";
    ctx.fillRect(0, 0, 300, 150);
    ctx.fillStyle = "white";
    ctx.font = "32px sans-serif";
    ctx.fillText("QA 7319", 70, 90);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve));
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], "private-name.png", { type: "image/png" }));
    el.dispatchEvent(
      event === "paste"
        ? new ClipboardEvent(event, { clipboardData: transfer, bubbles: true, cancelable: true })
        : new DragEvent(event, { dataTransfer: transfer, bubbles: true, cancelable: true }),
    );
  }, kind);
}

test("paste, inspect, drop, retry and reply with images alone", async ({ page }, info) => {
  const server = await mockRelease(page);
  await page.setViewportSize({ width: 1024, height: 680 });
  await page.goto(about);
  await trigger(page).click();
  const field = page.getByRole("textbox", { name: "反馈内容" });
  await imageEvent(field, "paste");
  await button(page, "预览图片 1").click();
  await expect(page.getByRole("dialog", { name: "预览图片 1" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(button(page, "发送反馈")).toBeEnabled();
  await imageEvent(field, "drop");
  await button(page, "移除图片 1").click();
  await expect(button(page, "预览图片 2")).toHaveCount(0);
  await field.fill("设备检测");
  await page.keyboard.press("Escape");
  await trigger(page).click();
  await expect(button(page, "预览图片 1")).toBeVisible();
  await page.screenshot({ path: info.outputPath("images.png") });
  expect(server.calls).toEqual([]);
  server.rejectUpload = true;
  await button(page, "发送反馈").click();
  await expect(page.getByRole("alert")).toContainText("图片上传失败");
  expect(server.sent).toEqual([]);
  expect(await cachedFiles(page)).toHaveLength(0);
  expect(server.uploads[0]).not.toContain("private-name");
  await expect(field).toHaveValue("设备检测");
  server.rejectUpload = false;
  await button(page, "发送反馈").click();
  await expect(page.getByRole("log")).toContainText("image-1.png");
  expect(server.uploads[1]).toContain(server.sent[0].widget_session_id);
  expect(server.sent[0].attachment_ids).toHaveLength(1);
  await expect(page.getByRole("log").locator("img")).toHaveCount(1);
  await expect(button(page, "发送回复")).toBeDisabled();
  await imageEvent(field, "paste");
  await button(page, "发送回复").click();
  await expect.poll(() => server.sent.length).toBe(2);
  expect(server.sent[1]).toMatchObject({ message: "", ticket_id: first });
  await expect(page.getByRole("log").getByText("image-1.png", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("private-name");
});

test("small English dialog validates picked files before sending", async ({ page }, info) => {
  const server = await mockRelease(page);
  await page.setViewportSize({ width: 600, height: 450 });
  await page.goto(about + "&locale=en&theme=dark");
  await button(page, "Feedback").click();
  const input = page.locator("[data-support-composer] input[type=file]");
  await input.setInputFiles({
    name: "broken.png",
    mimeType: "image/png",
    buffer: Buffer.from("not png"),
  });
  await expect(page.getByRole("alert")).toContainText("valid images");
  const valid = { name: "test.png", mimeType: "image/png", buffer: await page.screenshot() };
  await input.setInputFiles(Array(6).fill(valid));
  await expect(button(page, "Send feedback")).toBeDisabled();
  await input.setInputFiles(Array(5).fill(valid));
  await expect(button(page, "Preview image 5")).toBeVisible();
  await expect(button(page, "Send feedback")).toBeInViewport();
  await page.screenshot({ path: info.outputPath("images-dark.png") });
  expect(server.calls).toEqual([]);
});

test("team inline images survive reload, open in place and reject untrusted sources", async ({
  page,
}, info) => {
  const server = await mockRelease(page);
  await page.setViewportSize({ width: 1024, height: 680 });
  await page.goto(about);
  await trigger(page).click();
  await page.getByRole("textbox", { name: "反馈内容" }).fill("如何设置？");
  await button(page, "发送反馈").click();
  await expect(page.getByRole("log")).toContainText("如何设置？");
  const png = await page.getByRole("dialog").screenshot();
  const ticket = server.tickets.get(first);
  const media = "https://us-media.posthog.com/uploaded_media/";
  const touches = [];
  await page.route("https://us-media.posthog.com/**", (route) => {
    touches.push(route.request().url());
    expect(route.request().headers().referer).toBeUndefined();
    return route.request().url() === media + first
      ? route.fulfill({ contentType: "image/png", body: png })
      : route.fulfill({ status: 404 });
  });
  await page.route("https://tracker.invalid/**", (route) => {
    touches.push(route.request().url());
    return route.abort();
  });
  const img = (src) => ({ type: "image", attrs: { src } });
  ticket.messages.push({
    id: "team1",
    author_type: "support",
    content: "请按图操作",
    created_at: new Date().toISOString(),
    rich_content: {
      type: "doc",
      content: [img(media + first), img("https://tracker.invalid/a.png"), img(media + second)],
    },
    attachments: [{ name: "example.png", content_type: "image/png" }],
  });
  ticket.last_message = "请按图操作";
  await page.reload();
  await trigger(page).click();
  await page.getByText("请按图操作").click();
  const log = page.getByRole("log");
  await expect(log).toContainText("example.png");
  await expect(log).toContainText("图片无法加载");
  await expect(log).toContainText("此图片无法在当前会话中查看");
  await expect(log.locator("img")).toHaveCount(1);
  await expect.poll(() => log.locator("img").evaluate((el) => el.naturalWidth)).toBeGreaterThan(0);
  await page.screenshot({ path: info.outputPath("team.png") });
  await log.getByRole("button", { name: "预览图片 1" }).click();
  await expect(page.getByRole("dialog", { name: "预览图片 1" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(log).toBeVisible();
  expect(new Set(touches)).toEqual(new Set([media + first, media + second]));
});

async function cachedFiles(page) {
  return page.evaluate(() =>
    Object.keys(sessionStorage).filter((key) => key.startsWith("fixture.support.image.")),
  );
}

test("sent images survive reopening and reload until cache cleanup or disconnect", async ({page}, info) => {
  const server = await mockRelease(page);
  await page.setViewportSize({ width: 1024, height: 680 });
  await page.goto(about);
  await trigger(page).click();
  const field = page.getByRole("textbox", {name:"反馈内容"});
  await field.fill("音色预览");
  await imageEvent(field, "paste");
  await button(page, "发送反馈").click();
  const log = page.getByRole("log");
  const preview = log.getByRole("button", {name:"预览图片 1"});
  await expect(preview).toBeVisible();
  expect(await cachedFiles(page)).toHaveLength(1);
  await button(page,"返回反馈列表").click();
  await page.getByRole("button", { name: /音色预览/ }).click();
  await expect(preview).toBeVisible();
  await page.reload();
  await trigger(page).click();
  await page.getByRole("button", { name: /音色预览/ }).click();
  await expect(preview).toBeVisible();
  await expect.poll(() => log.locator("img").evaluate((img) => img.naturalWidth)).toBe(300);
  await page.screenshot({path:info.outputPath("restored.png")});
  await preview.click();
  await expect(page.getByRole("dialog", {name:"预览图片 1"})).toBeVisible();
  await page.goto("/settings?section=storage&fixture=desktop&storageFixture=1&analyticsOff=1");
  await button(page, "清理应用缓存").click();
  await expect(page.getByText("已清理 3 项缓存。")).toBeVisible();
  expect(await cachedFiles(page)).toHaveLength(0);
  await page.screenshot({path:info.outputPath("cleared.png")});
  await page.goto(about);
  await trigger(page).click();
  await page.getByRole("button", { name: /音色预览/ }).click();
  await expect(log).toContainText("image-1.png");
  await expect(preview).toHaveCount(0);
  await imageEvent(field, "paste");
  await button(page, "发送回复").click();
  await expect(preview).toBeVisible();
  expect(await cachedFiles(page)).toHaveLength(1);
  await button(page, "返回反馈列表").click();
  await button(page, "断开本机").click();
  await button(page, "确认断开").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await cachedFiles(page)).toHaveLength(0);
  expect(server.sent).toHaveLength(2);
});

test("failed storage never retries a sent image or claims a failed disconnect", async ({page}) => {
  const server = await mockRelease(page);
  await page.goto(about + "&cacheSaveFails&cacheClearFails");
  await trigger(page).click();
  await imageEvent(page.getByRole("textbox", {name:"反馈内容"}), "paste");
  await button(page, "发送反馈").click();
  await expect(page.getByRole("log")).toContainText("image-1.png");
  expect(await cachedFiles(page)).toHaveLength(0);
  await button(page, "返回反馈列表").click();
  await button(page, "断开本机").click();
  await button(page, "确认断开").click();
  await expect(page.getByRole("alert")).toContainText("断开失败");
  await button(page,"取消").click();
  await page.getByText("image-1.png", {exact:true}).click();
  await expect(page.getByRole("log")).toContainText("image-1.png");
  await expect(page.getByRole("log").locator("img")).toHaveCount(0);
  expect(server.sent).toHaveLength(1);
});

test("an unreadable session can disconnect without claiming to remove unidentifiable images", async ({ page }) => {
  await mockRelease(page);
  await page.goto(about);
  await trigger(page).click();
  await imageEvent(page.getByRole("textbox", {name:"反馈内容"}), "paste");
  await button(page, "发送反馈").click();
  await expect(page.getByRole("log")).toContainText("image-1.png");
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find((key) => key.startsWith("castglean.support."));
    localStorage.setItem(key, "broken");
  });
  await page.reload();
  await trigger(page).click();
  await button(page, "断开本机").click();
  await expect(page.getByRole("dialog")).toContainText("清理残留的反馈图片");
  await button(page, "确认断开").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await cachedFiles(page)).toHaveLength(1);
  await page.goto("/settings?section=storage&fixture=desktop&storageFixture=1&analyticsOff=1");
  await button(page, "清理应用缓存").click();
  await expect(page.getByText("已清理 3 项缓存。")).toBeVisible();
  expect(await cachedFiles(page)).toHaveLength(0);
});
