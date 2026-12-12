const settingsSections = [
  "general",
  "models",
  "storage",
  "speech",
  "language",
  "shortcuts",
  "about",
] as const;

export type SettingsSection = (typeof settingsSections)[number];

export function settingsSection(value: unknown): SettingsSection {
  return settingsSections.find((section) => section === value) ?? "general";
}
