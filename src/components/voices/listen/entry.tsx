import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { Trans } from "@lingui/react/macro";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { createRoot } from "react-dom/client";
import { defaultLocale, dynamicActivate } from "@/lib/i18n";
import { messages } from "@/locales/zh/messages.po";
import { ListenWindow } from "./window";
import "@/index.css";

i18n.load(defaultLocale, messages);
i18n.activate(defaultLocale);
try {
  document.documentElement.classList.toggle(
    "dark",
    localStorage.getItem("listen-theme") === "dark",
  );
  if (localStorage.getItem("listen-locale") === "en")
    void dynamicActivate("en").catch(() => {});
} catch {
  // The source catalog also works without web storage.
}
const desktop = isTauri() && getCurrentWindow().label === "listen";
createRoot(document.getElementById("root") as HTMLElement).render(
  <I18nProvider i18n={i18n}>
    {desktop ? (
      <ListenWindow />
    ) : (
      <main className="space-y-2 p-4 text-sm">
        <h1 className="font-medium">
          <Trans>听声克隆</Trans>
        </h1>
        <p>
          <Trans>
            请从桌面版的音色克隆页打开听声克隆。也可以在工作室导入文件或用麦克风录音。
          </Trans>
        </p>
      </main>
    )}
  </I18nProvider>,
);
