import { setupI18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import type { ModelEntry } from "@/lib/bindings";
import { designEngine, modelCategory, modelId } from "@/lib/models";
import { messages as en } from "@/locales/en/messages.po";
import { messages as zh } from "@/locales/zh/messages.po";
import { ModelProperties } from "./model-properties";

const baker: ModelEntry = {
  purpose: "prosody",
  backend: "wetts",
  model: "baker-bert",
  name: "WeTTS Baker",
  compiled_devices: ["Cpu"],
  available_devices: ["Cpu"],
  voice_catalog: [],
  default_voice: "",
  voices: 0,
  capabilities: {
    preset: false,
    reference_cloning: false,
    style: false,
    narration_style: false,
  },
  resource: { Missing: { missing_bytes: null } },
};

test("WeTTS belongs to the analysis catalog", () => {
  expect(modelId(baker)).toBe("wetts/baker-bert");
  expect(modelCategory(baker)).toBe("analysis");
  expect(designEngine(baker)).toBeNull();
});

test.each([
  ["zh", "中文韵律预测", "情绪分类", "预置音色"],
  [
    "en",
    "Chinese prosody prediction",
    "Emotion classification",
    "Included voices",
  ],
])(
  "WeTTS shows CPU and prosody without voice controls (%s)",
  (locale, label, emotion, voices) => {
    const i18n = setupI18n({ locale, messages: { zh, en } });
    for (const resource of [baker.resource, "Ready"] as const) {
      const html = renderToStaticMarkup(
        <I18nProvider i18n={i18n}>
          <ModelProperties entry={{ ...baker, resource }} />
        </I18nProvider>,
      );
      expect(html).toContain(label);
      expect(html).toContain("CPU");
      expect(html).not.toContain(emotion);
      expect(html).not.toContain(voices);
    }
  },
);

test.each([
  ["zh", "提取人声", "权重来源、大小与许可"],
  ["en", "Isolate speech", "Weight source, size and license"],
])(
  "dialogue model shows its purpose and attribution (%s)",
  (locale, label, weights) => {
    const i18n = setupI18n({ locale, messages: { zh, en } });
    const entry: ModelEntry = {
      ...baker,
      backend: "dialogue",
      model: "bandit-v2-speech",
      name: "Bandit v2",
      purpose: "reference_audio",
      technical_spec: "fixture/bandit · 12 MB · CC BY-SA 4.0",
    };
    expect(modelCategory(entry)).toBe("analysis");
    expect(designEngine(entry)).toBeNull();
    for (const resource of [entry.resource, "Ready"] as const) {
      const html = renderToStaticMarkup(
        <I18nProvider i18n={i18n}>
          <ModelProperties entry={{ ...entry, resource }} />
        </I18nProvider>,
      );
      expect(html).toContain(label);
      expect(html).toContain(weights);
      expect(html).toContain("CPU");
      expect(html).toContain("fixture/bandit · 12 MB · CC BY-SA 4.0");
      expect(html).not.toMatch(
        /情绪分类|预置音色|参考克隆|Emotion classification|Included voices/,
      );
    }
  },
);
