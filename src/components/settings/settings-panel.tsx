import { Trans, useLingui } from "@lingui/react/macro";
import { Link, useNavigate } from "@tanstack/react-router";
import { useLayoutEffect, useRef, useState } from "react";
import {
  AudioWaveformIcon,
  FolderIcon,
  InfoIcon,
  IntegrationPlugIcon,
  KeyboardIcon,
  MonitorIcon,
} from "@/components/icons";
import { AboutSettings } from "@/components/settings/about-settings";
import { EngineSettingsSection } from "@/components/settings/engine-settings-section";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useUpdateBadge } from "@/components/update-notices";
import { useTheme } from "@/hooks/use-theme";
import { dynamicActivate, isLocaleKey, locales } from "@/lib/i18n";
import { useOnboardingState } from "@/lib/onboarding-state";
import type { SettingsSection } from "@/lib/settings-navigation";
import { LlmSettings } from "./llm-settings";
import { SettingsColumns } from "./settings-columns";
import { SettingsPageHeader } from "./settings-page-header";
import { ShortcutHelp } from "./shortcut-help";
import { SpeechSettings } from "./speech-settings";
import { TelemetryPrivacyFields } from "./telemetry-privacy-fields";

export function SettingsPanel({
  active,
  section,
}: {
  active: boolean;
  section: SettingsSection;
}) {
  const navigate = useNavigate();
  const { resetOnboarding } = useOnboardingState();
  const content = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!active || !content.current) return;
    content.current.scrollTop = 0;
    const panel =
      section === "models"
        ? content.current.querySelector('[data-slot="settings-connections"]')
        : content.current;
    panel
      ?.querySelector<HTMLElement>('[data-slot="settings-heading"]')
      ?.focus({ preventScroll: true });
  }, [active, section]);

  const updateBadge = useUpdateBadge();
  const { t, i18n } = useLingui();
  const [languageBusy, setLanguageBusy] = useState(false);
  const [languageFailed, setLanguageFailed] = useState(false);
  const [attemptedLanguage, setAttemptedLanguage] = useState("");
  async function changeLanguage(value: string) {
    if (!isLocaleKey(value) || languageBusy) return;
    setAttemptedLanguage(value);
    setLanguageBusy(true);
    setLanguageFailed(false);
    try {
      await dynamicActivate(value);
    } catch {
      setLanguageFailed(true);
    } finally {
      setLanguageBusy(false);
    }
  }
  const { theme, setTheme } = useTheme();
  const categories = [
    {
      id: "general",
      label: t({ comment: "设置类别，应用外观与偏好", message: "通用设置" }),
      icon: MonitorIcon,
    },
    {
      id: "speech",
      label: t({
        comment: "设置类别，默认旁白与朗读模型的自动选择顺序",
        context: "settings-category",
        message: "朗读设置",
      }),
      icon: AudioWaveformIcon,
    },
    {
      id: "models",
      label: t({
        comment: "设置类别，仅管理远程端点与凭据，不管理模型资源",
        message: "服务连接",
      }),
      icon: IntegrationPlugIcon,
    },
    {
      id: "storage",
      label: t({
        comment: "设置类别，下载源与文件目录",
        message: "存储管理",
      }),
      icon: FolderIcon,
    },
    {
      id: "shortcuts",
      label: t({ comment: "设置类别，键盘操作", message: "快捷按键" }),
      icon: KeyboardIcon,
    },
    {
      id: "about",
      label: t({
        comment: "设置类别，应用信息与品牌介绍",
        message: "关于应用",
      }),
      icon: InfoIcon,
    },
  ];
  const themes = [
    { value: "light", label: t({ comment: "应用外观选项", message: "浅色" }) },
    { value: "dark", label: t({ comment: "应用外观选项", message: "深色" }) },
  ] as const;
  const languageItems = Object.entries(locales).map(([value, label]) => ({
    value,
    label,
  }));
  const activeCategory =
    categories.find((category) => category.id === section) ?? categories[0];
  // 未知分区（如手输的 ?section=xxx）回落到第一个分类，不留空白面板。
  const activeSection = activeCategory.id;
  return (
    <SettingsColumns
      active={active}
      navigation={
        <nav
          aria-label={t({
            comment: "完整设置左侧的分类导航",
            message: "设置分类",
          })}
          className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-2 py-3"
        >
          {categories.map((category) => (
            <Link
              key={category.id}
              to="/settings"
              search={(previous) => ({ ...previous, section: category.id })}
              state={(previous) => ({
                settingsOrigin: previous.settingsOrigin,
              })}
              replace
              activeOptions={{ exact: true }}
              className={buttonVariants({
                variant: category.id === activeSection ? "secondary" : "ghost",
                size: null,
                className:
                  "group min-h-8 w-full justify-start gap-1.5 px-2 py-1 text-left transition-none aria-[current=page]:bg-foreground/8",
              })}
              aria-current={category.id === activeSection ? "page" : undefined}
            >
              <category.icon
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground group-aria-[current=page]:text-foreground"
              />
              <span className="min-w-0 whitespace-normal">
                {category.label}
              </span>
              {category.id === "about" && updateBadge && (
                <span className="ml-auto text-xs text-muted-foreground">
                  {updateBadge.label}
                </span>
              )}
            </Link>
          ))}
        </nav>
      }
    >
      <main
        ref={content}
        className="min-h-0 min-w-0 flex-1 scroll-pt-16 overflow-y-auto"
        data-slot="settings-content"
      >
        <div className="@container/storage mx-auto flex min-h-full w-full max-w-4xl flex-col px-4 pt-3 pb-6 sm:px-6 sm:pt-5">
          {activeSection !== "models" && activeSection !== "storage" && (
            <SettingsPageHeader title={activeCategory.label} />
          )}
          <div
            className="contents [&[hidden]]:hidden"
            hidden={activeSection !== "storage"}
          >
            <EngineSettingsSection
              sectionTitle={activeCategory.label}
              active={active && activeSection === "storage"}
            />
          </div>
          <section
            className="flex flex-1 flex-col [&[hidden]]:hidden"
            data-slot="settings-connections"
            hidden={activeSection !== "models"}
          >
            <LlmSettings
              active={active && activeSection === "models"}
              sectionTitle={activeCategory.label}
            />
          </section>
          <div
            className="pt-4"
            hidden={activeSection === "models" || activeSection === "storage"}
          >
            {activeSection === "general" && (
              <FieldGroup className="gap-0 divide-y divide-border/60">
                <Field orientation="responsive" className="py-4 first:pt-2">
                  <FieldContent>
                    <FieldLabel>
                      <Trans>初始设置向导</Trans>
                    </FieldLabel>
                    <FieldDescription>
                      <Trans>
                        重新运行首次启动引导，配置 HF 镜像、模型下载与 LLM
                        连接。
                      </Trans>
                    </FieldDescription>
                  </FieldContent>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      void resetOnboarding().then(() => {
                        void navigate({ to: "/" });
                      });
                    }}
                  >
                    <Trans>重新运行引导</Trans>
                  </Button>
                </Field>
                <Field orientation="responsive" className="py-4 first:pt-2">
                  <FieldContent>
                    <FieldLabel id="settings-theme-label">
                      <Trans comment="外观选择框标签">主题</Trans>
                    </FieldLabel>
                    <FieldDescription id="settings-theme-description">
                      <Trans>切换后立即预览整个应用。</Trans>
                    </FieldDescription>
                  </FieldContent>
                  <div className="min-w-0 shrink-0">
                    <SegmentedControl
                      id="theme"
                      options={themes}
                      value={theme}
                      onValueChange={setTheme}
                      aria-labelledby="settings-theme-label"
                      aria-describedby="settings-theme-description"
                    />
                  </div>
                </Field>
                <Field orientation="responsive" className="py-4">
                  <FieldContent>
                    <FieldLabel htmlFor="locale">
                      <Trans comment="界面语言选择框标签">界面语言</Trans>
                    </FieldLabel>
                    <FieldDescription id="settings-language-description">
                      <Trans>切换界面语言，不改变工程原文。</Trans>
                    </FieldDescription>
                  </FieldContent>
                  <div className="min-w-0 shrink-0">
                    <Select
                      items={languageItems}
                      value={i18n.locale}
                      disabled={languageBusy}
                      onValueChange={(v) => {
                        if (v) void changeLanguage(v);
                      }}
                    >
                      <SelectTrigger
                        id="locale"
                        aria-describedby="settings-language-description"
                        className="w-44 max-w-full"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {languageItems.map((l) => (
                            <SelectItem key={l.value} value={l.value}>
                              {l.label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </div>
                </Field>
                {(languageBusy || languageFailed) && (
                  <div className="space-y-3 pt-4">
                    {languageBusy && (
                      <p
                        role="status"
                        className="text-xs text-muted-foreground"
                      >
                        <Trans>正在切换语言…</Trans>
                      </p>
                    )}
                    {languageFailed && (
                      <Alert variant="destructive">
                        <AlertTitle>
                          <Trans>语言切换失败</Trans>
                        </AlertTitle>
                        <AlertDescription>
                          <Trans>
                            已保留原来的界面语言，请检查连接后重试。
                          </Trans>
                          <div className="mt-3">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                void changeLanguage(attemptedLanguage)
                              }
                            >
                              <Trans comment="重新加载刚才选择的界面语言">
                                重试切换
                              </Trans>
                            </Button>
                          </div>
                        </AlertDescription>
                      </Alert>
                    )}
                  </div>
                )}
                <TelemetryPrivacyFields variant="settings" />
              </FieldGroup>
            )}
            {activeSection === "speech" && <SpeechSettings />}
            {activeSection === "shortcuts" && <ShortcutHelp />}
            {activeSection === "about" && <AboutSettings active={active} />}
          </div>
        </div>
      </main>
    </SettingsColumns>
  );
}
