import { Trans, useLingui } from "@lingui/react/macro";
import { useLayoutEffect, useRef, useState } from "react";
import { AppState } from "@/components/app-state";
import {
  CompassIcon,
  FolderIcon,
  GlobeIcon,
  InfoIcon,
  IntegrationPlugIcon,
  KeyboardIcon,
  MonitorIcon,
} from "@/components/icons";
import { AboutSettings } from "@/components/settings/about-settings";
import { EngineStorageSettings } from "@/components/settings/engine-storage-settings";
import { GuideSettings } from "@/components/settings/guide-settings";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "@/components/ui/field";
import { SearchInput } from "@/components/ui/search-input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useTheme } from "@/hooks/use-theme";
import { dynamicActivate, isLocaleKey, locales } from "@/lib/i18n";
import type { SettingsSection } from "@/lib/settings-navigation";
import { LlmSettings } from "./llm-settings";
import { SettingsPageHeader } from "./settings-page-header";
import { ShortcutHelp } from "./shortcut-help";

export function SettingsPanel({
  active,
  section,
  onSectionChange,
}: {
  active: boolean;
  section: SettingsSection;
  onSectionChange: (section: string) => void;
}) {
  const content = useRef<HTMLElement>(null);
  const [query, setQuery] = useState("");
  useLayoutEffect(() => {
    if (!active || !content.current) return;
    setQuery("");
    content.current.scrollTop = 0;
    const panel =
      section === "models"
        ? content.current.querySelector('[data-slot="settings-connections"]')
        : content.current;
    panel
      ?.querySelector<HTMLElement>('[data-slot="settings-heading"]')
      ?.focus({ preventScroll: true });
  }, [active, section]);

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
      label: t({ comment: "设置类别，应用外观与偏好", message: "通用" }),
      icon: MonitorIcon,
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
        comment: "设置类别，工程与模型文件目录",
        message: "存储位置",
      }),
      icon: FolderIcon,
    },
    {
      id: "language",
      label: t({ comment: "设置类别，界面语言", message: "语言" }),
      icon: GlobeIcon,
    },
    {
      id: "shortcuts",
      label: t({ comment: "设置类别，键盘操作", message: "快捷键" }),
      icon: KeyboardIcon,
    },
    {
      id: "guide",
      label: t({
        comment: "设置类别，主流程使用说明",
        message: "使用指南",
      }),
      icon: CompassIcon,
    },
    {
      id: "about",
      label: t({
        comment: "设置类别，应用信息与品牌介绍",
        message: "关于",
      }),
      icon: InfoIcon,
    },
  ];
  const themes = [
    { value: "light", label: t({ comment: "应用外观选项", message: "浅色" }) },
    { value: "dark", label: t({ comment: "应用外观选项", message: "深色" }) },
  ];
  const languageItems = Object.entries(locales).map(([value, label]) => ({
    value,
    label,
  }));
  const activeCategory =
    categories.find((category) => category.id === section) ?? categories[0];
  // 未知分区（如手输的 ?section=xxx）回落到第一个分类，不留空白面板。
  const activeSection = activeCategory.id;
  const visibleCategories = categories.filter((category) =>
    category.label
      .toLocaleLowerCase()
      .includes(query.trim().toLocaleLowerCase()),
  );
  return (
    <div className="flex size-full min-h-0" data-slot="settings-layout">
      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden bg-card">
        <aside
          className="flex w-48 shrink-0 flex-col border-r max-sm:w-40"
          data-slot="settings-navigation"
        >
          <div className="flex min-h-14 items-center px-3">
            <SearchInput
              className="w-full"
              value={query}
              onValueChange={setQuery}
              aria-label={t({
                comment: "筛选完整设置左侧的分类导航",
                message: "搜索设置分类",
              })}
              placeholder={t({
                comment: "设置分类搜索输入提示",
                message: "搜索设置…",
              })}
            />
          </div>
          <nav
            aria-label={t({
              comment: "完整设置左侧的分类导航",
              message: "设置分类",
            })}
            className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-2"
          >
            {visibleCategories.map((category) => (
              <Button
                key={category.id}
                variant={category.id === activeSection ? "secondary" : "ghost"}
                size="default"
                className="w-full justify-start"
                aria-current={
                  category.id === activeSection ? "page" : undefined
                }
                onClick={() => {
                  setQuery("");
                  if (category.id !== activeSection)
                    onSectionChange(category.id);
                }}
              >
                <span
                  className={
                    category.id === activeSection
                      ? undefined
                      : "text-muted-foreground"
                  }
                >
                  <category.icon data-icon="inline-start" />
                </span>
                {category.label}
              </Button>
            ))}
            {visibleCategories.length === 0 && (
              <AppState
                kind="search"
                compact
                title={<Trans>没有匹配的设置分类</Trans>}
                actions={
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setQuery("")}
                  >
                    <Trans comment="重置设置分类搜索关键词">清除搜索</Trans>
                  </Button>
                }
              />
            )}
            {query.trim() !== "" && (
              <p role="status" className="sr-only">
                {/* 读屏播报：筛选结果数量 */}
                {t`${visibleCategories.length} 个匹配的设置分类`}
              </p>
            )}
          </nav>
        </aside>
        <main
          ref={content}
          className="min-h-0 min-w-0 flex-1 scroll-pt-16 overflow-y-auto"
          data-slot="settings-content"
        >
          <div className="flex min-h-full max-w-3xl flex-col px-4 pb-6 sm:px-6">
            {activeSection !== "models" && (
              <SettingsPageHeader title={activeCategory.label} />
            )}
            {activeSection === "general" && (
              <section className="pt-5">
                <Field orientation="horizontal">
                  <FieldContent>
                    <FieldLabel htmlFor="theme">
                      <Trans comment="外观选择框标签">主题</Trans>
                    </FieldLabel>
                    <FieldDescription>
                      <Trans>切换后立即预览整个应用。</Trans>
                    </FieldDescription>
                  </FieldContent>
                  <Select
                    items={themes}
                    value={theme}
                    onValueChange={(value) => {
                      if (value) setTheme(value);
                    }}
                  >
                    <SelectTrigger id="theme" className="w-36">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {themes.map(({ value, label }) => (
                          <SelectItem key={value} value={value}>
                            {label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
              </section>
            )}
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
            <div className="pt-5" hidden={activeSection !== "storage"}>
              <EngineStorageSettings />
            </div>
            {activeSection === "language" && (
              <section className="pt-5">
                <Field orientation="horizontal">
                  <FieldContent>
                    <FieldLabel htmlFor="locale">
                      <Trans comment="界面语言选择框标签">界面语言</Trans>
                    </FieldLabel>
                    <FieldDescription>
                      <Trans>切换界面语言，不改变工程原文。</Trans>
                    </FieldDescription>
                  </FieldContent>
                  <div className="flex min-w-0 flex-col items-start gap-2">
                    <Select
                      items={languageItems}
                      value={i18n.locale}
                      disabled={languageBusy}
                      onValueChange={(v) => {
                        if (v) void changeLanguage(v);
                      }}
                    >
                      <SelectTrigger id="locale" className="w-44 max-w-full">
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
                </Field>
              </section>
            )}
            {activeSection === "shortcuts" && (
              <section className="pt-5">
                <ShortcutHelp />
              </section>
            )}
            {activeSection === "about" && (
              <div className="pt-5">
                <AboutSettings />
              </div>
            )}
            {activeSection === "guide" && (
              <div className="pt-5">
                <GuideSettings onSectionChange={onSectionChange} />
              </div>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
