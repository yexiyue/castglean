import { i18n } from "@lingui/core";

/** 支持的语言列表；新增语言需同步 lingui.config.ts 并运行 pnpm i18n:extract。 */
export const locales = {
  zh: "简体中文",
  en: "English",
} as const;

export type LocaleKey = keyof typeof locales;

export const defaultLocale = "zh" satisfies LocaleKey;

// main.tsx registers the source catalog before rendering the first route.
const lazyCatalogs = {
  en: () => import("../locales/en/messages.po"),
};

/** 收窄任意字符串（如持久化偏好读出的值）到受支持的语言。 */
export function isLocaleKey(value: string): value is LocaleKey {
  return Object.hasOwn(locales, value);
}

/** Switching back to the source language never depends on a network request. */
export async function dynamicActivate(locale: LocaleKey) {
  if (locale !== defaultLocale) {
    const { messages } = await lazyCatalogs[locale]();
    i18n.load(locale, messages);
  }
  i18n.activate(locale);
  document.documentElement.lang = locale;
}
