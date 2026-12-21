import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";

const source = (path) => readFileSync(path, "utf8");

test("destructive confirmations are alert dialogs that pause global shortcuts", () => {
  // 破坏性确认统一走 AlertDialog；包装层在打开期间挂独占快捷键作用域，与 Dialog 一致。
  const alertDialog = source("src/components/ui/alert-dialog.tsx");
  assert.match(alertDialog, /<HotkeysProvider scope=\{scope} exclusive>/);
  const dialog = source("src/components/ui/dialog.tsx");
  assert.match(dialog, /<HotkeysProvider scope=\{scope} exclusive>/);
  const book = source("src/components/projects/delete-book-dialog.tsx");
  assert.match(book, /<AlertDialogContent\b/);
  assert.doesNotMatch(book, /from "@\/components\/ui\/dialog"/);
});

test("removals whose object leaves the view report completion through a toast", () => {
  const book = source("src/components/projects/delete-book-dialog.tsx");
  assert.match(book, /title: t`已删除《\$\{book\.title\}》`/);
  const library = source("src/components/voices/voice-library-panel.tsx");
  assert.match(library, /title: t`已删除音色「\$\{name\}」`/);
  // 顶部提示自带读屏播报，不再另留一段仅读屏可见的回执，避免重复。
  assert.doesNotMatch(library, /已删除音色「\{deletedName\}」/);
  const candidate = source("src/components/voices/voice-candidate-card.tsx");
  assert.match(candidate, /await onRemove\(\(\) => \{\s*toast\.add\(/);
});

test("the toast viewport names itself in the active language", () => {
  const toast = source("src/components/ui/toast.tsx");
  assert.match(toast, /aria-label=\{t`通知`\}/);
});
