import assert from "node:assert/strict";
import { test } from "vitest";
import {
  exceedsRecommendedLength,
  formatTagGroupSelections,
  isStyleCompatible,
  normalizeSingleChoiceValue,
  parseTagGroupSelections,
  styleFreeTextPlaceholder,
  styleOptionLabel,
  toggleTagGroupSelection,
  validateStyleInput,
} from "../../src/lib/style-spec.ts";

const singleChoiceSpec = {
  kind: "single_choice",
  options: [
    { value: "happy", label_zh: "高兴", label_en: "Happy", aliases: ["高兴"] },
    { value: "sad", label_zh: "悲伤", label_en: "Sad", aliases: ["悲伤"] },
  ],
};

const tagGroupsSpec = {
  kind: "tag_groups",
  separator: ", ",
  groups: [
    {
      id: "gender",
      label_zh: "性别",
      label_en: "Gender",
      options: [
        { value: "male", label_zh: "男", label_en: "Male", aliases: ["男"] },
        { value: "female", label_zh: "女", label_en: "Female", aliases: ["女"] },
      ],
    },
    {
      id: "dialect",
      label_zh: "中文方言",
      label_en: "Chinese dialect",
      exclusive_with: ["accent"],
      options: [{ value: "四川话", label_zh: "四川话", label_en: "Sichuan dialect" }],
    },
    {
      id: "accent",
      label_zh: "英文口音",
      label_en: "English accent",
      exclusive_with: ["dialect"],
      options: [
        { value: "british accent", label_zh: "英式口音", label_en: "British accent" },
      ],
    },
  ],
};

const freeTextSpec = {
  kind: "free_text",
  max_chars: 10,
  forbidden_substrings: ["(", ")"],
  recommended_max_chars: 6,
  placeholder_zh: "简短描述",
  placeholder_en: "Short phrase",
  presets: [{ value: "语气轻快", label_zh: "轻快", label_en: "Cheerful" }],
};

test("single_choice normalizes aliases and validates strictly", () => {
  assert.equal(normalizeSingleChoiceValue(singleChoiceSpec, "HAPPY"), "happy");
  assert.equal(normalizeSingleChoiceValue(singleChoiceSpec, "高兴"), "happy");
  assert.equal(normalizeSingleChoiceValue(singleChoiceSpec, "unknown"), "");
  assert.equal(validateStyleInput(singleChoiceSpec, ""), null);
  assert.equal(validateStyleInput(singleChoiceSpec, "悲伤"), null);
  assert.deepEqual(validateStyleInput(singleChoiceSpec, "温柔"), {
    code: "invalid_option",
  });
});

test("tag_groups parses, toggles mutually exclusive groups, and validates", () => {
  const parsed = parseTagGroupSelections(tagGroupsSpec, "男，四川话");
  assert.deepEqual(parsed, { gender: "male", dialect: "四川话" });

  const switched = toggleTagGroupSelection(
    tagGroupsSpec,
    parsed,
    "accent",
    "british accent",
  );
  assert.deepEqual(switched, { gender: "male", accent: "british accent" });
  assert.equal(
    formatTagGroupSelections(tagGroupsSpec, switched),
    "male, british accent",
  );

  const cleared = toggleTagGroupSelection(tagGroupsSpec, switched, "gender", "male");
  assert.deepEqual(cleared, { accent: "british accent" });

  assert.equal(validateStyleInput(tagGroupsSpec, "男，四川话"), null);
  assert.deepEqual(validateStyleInput(tagGroupsSpec, "male, female"), {
    code: "tag_conflict",
  });
  assert.deepEqual(validateStyleInput(tagGroupsSpec, "四川话, british accent"), {
    code: "tag_conflict",
  });
  assert.deepEqual(validateStyleInput(tagGroupsSpec, "不存在"), {
    code: "invalid_option",
  });
});

test("free_text enforces max_chars, forbidden substrings, and recommended hint", () => {
  assert.equal(validateStyleInput(freeTextSpec, "语气轻快"), null);
  assert.equal(exceedsRecommendedLength(freeTextSpec, "语气轻快"), null);
  assert.equal(exceedsRecommendedLength(freeTextSpec, "语气非常轻快愉悦"), 6);
  assert.deepEqual(validateStyleInput(freeTextSpec, "语气(轻快)"), {
    code: "forbidden",
    token: "(",
  });
  assert.deepEqual(validateStyleInput(freeTextSpec, "一二三四五六七八九十一"), {
    code: "max_chars",
    max: 10,
  });
  assert.equal(styleFreeTextPlaceholder(freeTextSpec, "zh-CN"), "简短描述");
  assert.equal(styleFreeTextPlaceholder(freeTextSpec, "en-US"), "Short phrase");
  assert.equal(styleOptionLabel(freeTextSpec.presets[0], "en"), "Cheerful");
});

test("isStyleCompatible distinguishes cross-model style compatibility", () => {
  assert.equal(isStyleCompatible(singleChoiceSpec, ""), true);
  assert.equal(isStyleCompatible(singleChoiceSpec, "请用温柔的语气说。"), false);
  assert.equal(isStyleCompatible(freeTextSpec, "语气轻快"), true);
  assert.equal(isStyleCompatible(freeTextSpec, "语气(轻快)"), false);
});
