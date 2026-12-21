const settingsSections = [
  "general",
  "models",
  "storage",
  "speech",
  "shortcuts",
  "about",
] as const;

export type SettingsSection = (typeof settingsSections)[number];

export function settingsSection(value: unknown): SettingsSection {
  if (value === "language") return "general";
  return settingsSections.find((section) => section === value) ?? "general";
}
