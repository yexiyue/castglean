import { test } from "vitest";
import assert from "node:assert/strict";

test("reasoning settings render only host-supported choices and keep unknown models safe", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { setupI18n } = await import("@lingui/core");
    const { I18nProvider } = await import("@lingui/react");
    const { ReasoningSelect } = await import("../../src/components/settings/llm-settings.tsx");
    const i18n = setupI18n({ locale: "zh", messages: { zh: {} } });
    const catalog = [{ protocol: "openai", modelId: "zcode/GLM-5.3-Flash", choices: ["low", "high", "max"] }];
    const model = { id: "model", modelId: catalog[0].modelId, name: "GLM", reasoning: "lowest" };
    const render = (overrides = {}) => renderToStaticMarkup(createElement(I18nProvider, { i18n }, createElement(ReasoningSelect, {
      id: "reasoning", model, protocol: "openai", catalog, disabled: false,
      onChange: () => assert.fail("render must not change settings"), ...overrides,
    })));
    const html = render();
    assert.match(html, /value="lowest" selected=""/);
    assert.match(html, /自动（最低：低）/);
    assert.doesNotMatch(html, />\s*(?:low|high|max)\s*</);
    for (const choice of ["low", "high", "max", "provider_default"]) assert.match(html, new RegExp(`value="${choice}"`));
    for (const unsupported of ["off", "medium", "xhigh"]) assert.doesNotMatch(html, new RegExp(`value="${unsupported}"`));
    assert.match(render({ model: { ...model, reasoning: "high" } }), /value="high" selected=""/);
    assert.match(render({ disabled: true }), /<select[^>]*disabled/);
    for (const unknown of [render({ model: { ...model, modelId: "other/GLM-5.3-Flash" } }), render({ protocol: "gemini" })]) {
      assert.match(unknown, /<select[^>]*disabled/);
        assert.doesNotMatch(unknown, /value="(?:low|high|max|off)"/);
    }
});

test("connection list asks for deletion through a dialog instead of an inline confirmation row", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { setupI18n } = await import("@lingui/core");
    const { I18nProvider } = await import("@lingui/react");
    const { LlmConnectionList } = await import("../../src/components/settings/llm-connection-browser.tsx");
    const i18n = setupI18n({ locale: "zh", messages: { zh: {} } });
    const connection = { id: "connection", revision: 3, name: "本地服务", protocol: "openai", endpoint: "http://127.0.0.1:3425/v1", hasKey: false, models: [], probes: [] };
    const html = renderToStaticMarkup(createElement(I18nProvider, { i18n }, createElement(LlmConnectionList, {
      idPrefix: "llm", snapshot: { connections: [connection], defaultModel: null, cleanupRequired: false, reasoningCatalog: [] }, busy: false,
      onOpen() {}, onEdit() {}, onDelete: async () => "failed",
    })));
    assert.match(html, /本地服务/);
    // 确认内容只在弹窗打开后出现，列表本身不内联确认行。
    assert.doesNotMatch(html, /删除此连接及其密钥|将删除此连接及其密钥|确认删除|role="alertdialog"/);
});
