import { setupI18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ModelSelect } from "./model-select";

function render(field: ReactNode) {
  return renderToStaticMarkup(
    <I18nProvider i18n={setupI18n({ locale: "zh", messages: { zh: {} } })}>
      {field}
    </I18nProvider>,
  );
}

it("keeps the voice library filter and default catalog labels", () => {
  const options = [
    { value: "all", label: "全部模型" },
    { value: "moss/nano", label: "MOSS Nano" },
  ];
  const all = render(
    <ModelSelect options={options} value="all" onChange={vi.fn()} />,
  );
  expect(all).toContain('aria-label="选择模型"');
  expect(all).toContain("全部模型");
  expect(
    render(
      <ModelSelect options={options} value="moss/nano" onChange={vi.fn()} />,
    ),
  ).toContain("MOSS Nano");
});

it.each([undefined, "", "   "])(
  "keeps the selected label when detail is %j",
  (detail) => {
    const html = render(
      <ModelSelect
        options={[{ value: "clone", label: "VoxCPM 2", detail }]}
        value="clone"
        onChange={vi.fn()}
      />,
    );
    expect(html).toContain("VoxCPM 2");
  },
);

it("shows the placeholder with no selection and an empty option list", () => {
  const html = render(
    <ModelSelect
      options={[]}
      value={null}
      placeholder="选择模型"
      aria-label="试听模型"
      onChange={vi.fn()}
    />,
  );
  expect(html).toContain(">选择模型</span>");
  expect(html).not.toContain("MOSS Nano");
});

it("keeps transcription details and links the selected model to its error", () => {
  const html = render(
    <ModelSelect
      options={[
        { value: "qwen", label: "Qwen3-ASR", detail: "准确性优先" },
        { value: "sense_voice", label: "SenseVoiceSmall", detail: "轻量快速" },
      ]}
      value="sense_voice"
      aria-label="语音转写模型"
      aria-describedby="transcription-error"
      aria-invalid
      onChange={vi.fn()}
    />,
  );
  expect(html).toContain("SenseVoiceSmall");
  expect(html).toContain("轻量快速");
  expect(html).toContain('aria-describedby="transcription-error"');
  expect(html).toContain('aria-invalid="true"');
  expect(html).not.toContain("MOSS Nano");
});
