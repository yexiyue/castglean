import assert from "node:assert/strict";
import { setupI18n } from "@lingui/core";
import { test } from "vitest";
import {
  formatAutoNarrationStyleOption,
  formatNarrationStyleNotice,
  formatUnitNarrationStyle,
  narrationStyleSupport,
} from "../../src/lib/narration-style.ts";

const i18n = setupI18n({ locale: "zh", messages: { zh: {} } });

test("tone support uses the host catalog and distinguishes missing capability data", () => {
  const active = { backend: "test", model: "voice" };
  const entries = [{ purpose: "speech", design: null, ...active, capabilities: { style: true, narration_style: false } }];
  assert.equal(narrationStyleSupport([], active), undefined);
  assert.equal(narrationStyleSupport(entries, null), undefined);
  assert.equal(narrationStyleSupport(entries, active), false);
  entries[0].capabilities.narration_style = true;
  assert.equal(narrationStyleSupport(entries, active), true);
});

test("analysis labels are distinct from the frozen recording decision", () => {
  assert.equal(formatAutoNarrationStyleOption(null, i18n), "自动");
  assert.equal(formatAutoNarrationStyleOption("joy", i18n), "自动（开心）");
  assert.equal(formatAutoNarrationStyleOption("plain", i18n), "自动（平实）");
  assert.equal(formatUnitNarrationStyle({ cue: "tension", source: "explicit" }, i18n), "紧张（已指定）");
  assert.equal(formatUnitNarrationStyle({ cue: "joy", source: "auto" }, i18n), "开心（自动）");
  assert.equal(formatUnitNarrationStyle(null, i18n), null);
});

test("unsupported tone notices follow the current voice and respect redo receipts", () => {
  const receipt = { redo: "no_effect", unsupportedVoices: ["unsupported"] };
  assert.match(formatNarrationStyleNotice(receipt, i18n, false, true), /已保存/);
  assert.equal(formatNarrationStyleNotice(receipt, i18n, true, true), null);
  assert.equal(formatNarrationStyleNotice(null, i18n, false, false), null);
  assert.equal(formatNarrationStyleNotice(null, i18n, undefined, true), null);
  assert.match(formatNarrationStyleNotice(null, i18n, false, true), /当前音色不支持/);
  assert.match(formatNarrationStyleNotice({ ...receipt, redo: "started" }, i18n, true, true), /自动重录/);
});
