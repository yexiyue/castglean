import type { StyleOption, StyleSpec, StyleTagGroup } from "./bindings";

export type StyleValidationError =
  | { code: "max_chars"; max: number }
  | { code: "forbidden"; token: string }
  | { code: "invalid_option" }
  | { code: "tag_conflict" }
  | { code: "byte_limit"; maxBytes: number };

const FALLBACK_MAX_BYTES = 4096;

function isChineseLocale(locale: string): boolean {
  return locale.toLowerCase().startsWith("zh");
}

export function styleOptionLabel(option: StyleOption, locale: string): string {
  return isChineseLocale(locale) ? option.label_zh : option.label_en;
}

export function styleGroupLabel(group: StyleTagGroup, locale: string): string {
  return isChineseLocale(locale) ? group.label_zh : group.label_en;
}

export function styleFreeTextPlaceholder(
  spec: Extract<StyleSpec, { kind: "free_text" }>,
  locale: string,
): string {
  return isChineseLocale(locale) ? spec.placeholder_zh : spec.placeholder_en;
}

function matchesOption(option: StyleOption, candidate: string): boolean {
  const lowered = candidate.toLowerCase();
  if (option.value.toLowerCase() === lowered) return true;
  return (option.aliases ?? []).some((alias) => alias.toLowerCase() === lowered);
}

export function normalizeSingleChoiceValue(
  spec: Extract<StyleSpec, { kind: "single_choice" }>,
  value: string,
): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const matched = spec.options.find((option) => matchesOption(option, trimmed));
  return matched ? matched.value : "";
}

export function parseTagGroupSelections(
  spec: Extract<StyleSpec, { kind: "tag_groups" }>,
  value: string,
): Record<string, string> {
  const selections: Record<string, string> = {};
  const items = value
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter(Boolean);
  for (const item of items) {
    for (const group of spec.groups) {
      const matched = group.options.find((option) => matchesOption(option, item));
      if (!matched) continue;
      if (selections[group.id]) break;
      const excluded = (group.exclusive_with ?? []).some((id) => !!selections[id]);
      if (!excluded) {
        selections[group.id] = matched.value;
      }
      break;
    }
  }
  return selections;
}

export function toggleTagGroupSelection(
  spec: Extract<StyleSpec, { kind: "tag_groups" }>,
  current: Record<string, string>,
  groupId: string,
  optionValue: string,
): Record<string, string> {
  const next = { ...current };
  if (!optionValue || next[groupId] === optionValue) {
    delete next[groupId];
    return next;
  }
  next[groupId] = optionValue;
  const target = spec.groups.find((group) => group.id === groupId);
  for (const excludedId of target?.exclusive_with ?? []) {
    delete next[excludedId];
  }
  for (const group of spec.groups) {
    if ((group.exclusive_with ?? []).includes(groupId)) {
      delete next[group.id];
    }
  }
  return next;
}

export function formatTagGroupSelections(
  spec: Extract<StyleSpec, { kind: "tag_groups" }>,
  selections: Record<string, string>,
): string {
  const values: string[] = [];
  for (const group of spec.groups) {
    const selected = selections[group.id];
    if (selected) values.push(selected);
  }
  return values.join(spec.separator);
}

export function validateStyleInput(
  spec: StyleSpec | null | undefined,
  value: string,
): StyleValidationError | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (new TextEncoder().encode(value).length > FALLBACK_MAX_BYTES) {
    return { code: "byte_limit", maxBytes: FALLBACK_MAX_BYTES };
  }
  if (!spec) return null;
  switch (spec.kind) {
    case "single_choice": {
      const matched = spec.options.some((option) => matchesOption(option, trimmed));
      return matched ? null : { code: "invalid_option" };
    }
    case "tag_groups": {
      const items = trimmed
        .split(/[,，]/)
        .map((item) => item.trim())
        .filter(Boolean);
      const seenGroups = new Set<string>();
      for (const item of items) {
        const group = spec.groups.find((entry) =>
          entry.options.some((option) => matchesOption(option, item)),
        );
        if (!group) return { code: "invalid_option" };
        if (seenGroups.has(group.id)) return { code: "tag_conflict" };
        seenGroups.add(group.id);
      }
      for (const group of spec.groups) {
        if (!seenGroups.has(group.id)) continue;
        if ((group.exclusive_with ?? []).some((id) => seenGroups.has(id))) {
          return { code: "tag_conflict" };
        }
      }
      return null;
    }
    case "free_text": {
      if ([...trimmed].length > spec.max_chars) {
        return { code: "max_chars", max: spec.max_chars };
      }
      for (const forbidden of spec.forbidden_substrings ?? []) {
        if (forbidden && trimmed.includes(forbidden)) {
          return { code: "forbidden", token: forbidden };
        }
      }
      return null;
    }
  }
}

export function isStyleCompatible(
  spec: StyleSpec | null | undefined,
  value: string,
): boolean {
  if (!value.trim()) return true;
  return validateStyleInput(spec, value) === null;
}

export function exceedsRecommendedLength(
  spec: StyleSpec | null | undefined,
  value: string,
): number | null {
  if (spec?.kind !== "free_text" || !spec.recommended_max_chars) return null;
  const count = [...value.trim()].length;
  return count > spec.recommended_max_chars ? spec.recommended_max_chars : null;
}
