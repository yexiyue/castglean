import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef } from "react";
import { BrowserPreviewGuide } from "@/components/browser-preview-guide";
import { ArrowLeftIcon } from "@/components/icons";
import { PageShell } from "@/components/page-shell";
import type { CloneEntry } from "@/lib/bindings";
import { setupDestinationVisible } from "@/lib/clone-destination";
import { desktop } from "@/lib/local-projects";
import { captureAnalyticsEvent } from "@/lib/telemetry";

export function VoiceCreationPage({
  method,
  entry,
  library,
  actions,
  children,
}: {
  method: "clone" | "design";
  entry: CloneEntry;
  library?: "library";
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const title = method === "clone" ? t`音色克隆` : t`文字设计`;
  const reported = useRef(false);
  useEffect(() => {
    if (!desktop || reported.current) return;
    reported.current = true;
    captureAnalyticsEvent("voice_creation_method_selected", {
      method,
      entry,
      trigger:
        entry === "library"
          ? "user"
          : entry === "other"
            ? "default"
            : "deep_link",
    });
    if (entry === "setup") setupDestinationVisible("create_voice");
  }, [entry, method]);
  return (
    <PageShell
      active="voices"
      fill="scroll"
      title={title}
      description={
        method === "clone"
          ? t`导入音频或听声克隆，核对参考录音后保存。`
          : t`描述声音并生成候选，试听后保存喜欢的音色。`
      }
      actions={desktop ? actions : undefined}
      navigation={
        <div className="flex items-center gap-3">
          <Link
            to="/voices"
            search={{ library }}
            className="inline-flex items-center gap-1 rounded-md text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ArrowLeftIcon aria-hidden="true" className="size-4" />
            <Trans>音色中心</Trans>
          </Link>
          <span aria-hidden="true" className="text-muted-foreground">
            /
          </span>
          <span className="text-sm font-medium">{title}</span>
        </div>
      }
    >
      {desktop ? (
        children
      ) : (
        <div className="w-full px-5 py-12 pb-32">
          <BrowserPreviewGuide
            summary={
              method === "clone" ? (
                <Trans>
                  浏览器预览不支持听声克隆、麦克风或文件导入，请在桌面应用中克隆音色。
                </Trans>
              ) : (
                <Trans>请在桌面应用中加载本机模型，设计并保存音色。</Trans>
              )
            }
          />
        </div>
      )}
    </PageShell>
  );
}

export function VoiceCreationColumns({
  editor,
  children,
}: {
  editor: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      data-slot="voice-creation-columns"
      className="mx-auto grid min-h-full w-full max-w-6xl grid-rows-[auto_1fr] px-5 lg:h-full lg:min-h-0 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]"
    >
      <section className="flex min-w-0 flex-col gap-5 py-5 lg:-ml-1 lg:min-h-0 lg:overflow-y-auto lg:pr-8 lg:pl-1 xl:pr-10">
        {editor}
      </section>
      <section className="flex min-w-0 scroll-pb-16 flex-col gap-5 border-t py-5 lg:-mr-1 lg:min-h-0 lg:overflow-y-auto lg:border-t-0 lg:border-l lg:pr-1 lg:pl-8 xl:pl-10">
        {children}
      </section>
    </div>
  );
}
