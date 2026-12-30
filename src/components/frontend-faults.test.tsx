import { setupI18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { EffectCallback, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { reportFrontendFault } from "@/lib/frontend-log";
import { messages as zh } from "@/locales/zh/messages.po";
import { RouteFailure } from "./route-states";

const host = vi.hoisted(() => ({ invalidate: vi.fn() }));
const effects: EffectCallback[] = [];
let click: () => void;
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: (effect: EffectCallback) => effects.push(effect),
}));
vi.mock("@/lib/frontend-log", () => ({ reportFrontendFault: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => host,
  Link: () => null,
}));
vi.mock("./library-sidebar", () => ({ LibrarySidebar: () => null }));
vi.mock("./app-state", () => ({
  AppState: ({ actions }: { actions: ReactNode }) => actions,
}));
vi.mock("./ui/button", () => ({
  buttonVariants: vi.fn(),
  Button: ({ onClick, variant }: { onClick: () => void; variant?: string }) => {
    if (!variant) click = onClick;
    return null;
  },
}));

function render(children: ReactNode) {
  renderToStaticMarkup(
    <I18nProvider i18n={setupI18n({ locale: "zh", messages: { zh } })}>
      {children}
    </I18nProvider>,
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  effects.length = 0;
});

it("reports a route once across effect replay and ignores aborted recovery", async () => {
  const error = new Error("route");
  render(<RouteFailure error={error} reset={vi.fn()} />);
  for (const effect of effects) {
    effect();
    effect();
  }
  host.invalidate.mockRejectedValueOnce(new DOMException("", "AbortError"));
  await click();
  expect(reportFrontendFault).toHaveBeenCalledExactlyOnceWith(
    "route_error",
    error,
  );
});
