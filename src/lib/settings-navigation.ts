const settingsSections = [
  "general",
  "models",
  "storage",
  "language",
  "shortcuts",
  "guide",
  "about",
] as const;

export type SettingsSection = (typeof settingsSections)[number];

export function settingsSection(value: unknown): SettingsSection {
  return settingsSections.find((section) => section === value) ?? "general";
}
