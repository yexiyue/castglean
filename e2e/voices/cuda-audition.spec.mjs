import { expect, test } from "@playwright/test";

for (const device of ["CUDA", "CPU"]) {
  test(`OmniVoice preview submits ${device} from the worker-aware catalog`, async ({ page }) => {
    await page.setViewportSize({ width: 850, height: 640 });
    await page.goto(`/voices/clone?fixture=desktop&entry=setup&inspectors=1&auditionForm=1&voiceAudition=1&cudaAudition=1&platform=windows&theme=${device === "CUDA" ? "light" : "dark"}`);
    const candidate = page.getByRole("article").filter({ hasText: "山风候选" });
    const panel = candidate.getByRole("region", { name: "试听配置" });
    await panel.getByRole("button", { name: /模型与试听设置/ }).click();
    await panel.getByRole("combobox", { name: "模型", exact: true }).click();
    await page.getByRole("listbox").getByRole("option", { name: /OmniVoice/ }).click();
    await expect(panel.getByRole("radio", { name: "CUDA" })).toHaveAttribute("aria-checked", "true");
    if (device === "CPU") await panel.getByRole("radio", { name: "CPU" }).click();
    await panel.getByRole("textbox", { name: "试听文本" }).fill("春天到了。");
    await panel.getByRole("button", { name: "生成试听" }).click();
    await expect.poll(() => page.evaluate(() => window.fixture.calls.find((call) =>
      call.command === "start_voice_job")?.args.request)).toMatchObject({
      backend: "omnivoice",
      model: "0.6b",
      device: device === "CUDA" ? "Cuda" : "Cpu",
      voice: { kind: "candidate" },
    });
  });
}
