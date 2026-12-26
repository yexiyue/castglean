import { setupI18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import type { ListeningManagement } from "@/hooks/use-listening-management";
import type { QueueWorkspace } from "@/hooks/use-playback-queue";
import type { ListeningBatch_Serialize } from "@/lib/bindings";
import { messages as zh } from "@/locales/zh/messages.po";
import {
  nextQueuePosition,
  QueueRange,
  queueRange,
} from "./playback-queue-range";

const workspace: QueueWorkspace = {
  projectId: "book",
  chapterId: "c2",
  chapters: Array.from({ length: 30 }, (_, index) => ({
    id: `c${index + 1}`,
    title: `Chapter ${index + 1}`,
  })),
  mode: "narrator",
  narrator: null,
  settingsReady: true,
  configuration: null,
};

const batch: ListeningBatch_Serialize = {
  projectId: "book",
  id: "batch",
  status: "running",
  mode: "narrator",
  chapters: ["c13", "c3", "c4"].map((chapterId) => ({
    chapterId,
    title: chapterId,
    error: null,
    stage: "queued",
    runId: null,
  })),
  settingsSaveFailed: false,
  total: 3,
  ready: 0,
  failed: 0,
  analysisJobs: {},
};

test("the append default follows the last queued identity after a priority change", () => {
  expect(nextQueuePosition(workspace.chapters, batch)).toBe(5);
  expect(
    nextQueuePosition(workspace.chapters.slice(0, 4), batch),
  ).toBeUndefined();
  expect(
    nextQueuePosition(workspace.chapters.slice(0, 3), batch),
  ).toBeUndefined();
});

test("inclusive endpoints and chapter counts select the same range, including a single final chapter", () => {
  expect(queueRange(30, "6", { end: "10" })).toEqual(
    queueRange(30, "6", { count: "5" }),
  );
  expect(queueRange(30, "30", { count: "1" })).toMatchObject({
    valid: true,
    end: "30",
    size: 1,
  });
});

test("empty, inverted, fractional or out-of-book ranges cannot be submitted", () => {
  for (const first of ["", "0", "1.5", "31"]) {
    expect(queueRange(30, first, { count: "1" }).valid).toBe(false);
  }
  for (const end of ["", "3", "4.5", "31"]) {
    expect(queueRange(30, "4", { end }).valid).toBe(false);
  }
  for (const count of ["", "0", "-1", "1.5", "28"]) {
    expect(queueRange(30, "4", { count }).valid).toBe(false);
  }
});

test("a directory range request overrides the reading chapter and queue tail, even while busy", () => {
  const management: ListeningManagement = {
    rangeStart: "c28",
    libraryReady: true,
    playable: new Set(),
    resumable: new Set(),
    history: [],
    ahead: 0,
    busy: true,
    playing: false,
    error: null,
    act: async () => false,
    refresh: () => {},
    setAhead: () => {},
  };
  const html = renderToStaticMarkup(
    <I18nProvider i18n={setupI18n({ locale: "zh", messages: { zh } })}>
      <QueueRange workspace={workspace} management={management} batch={batch} />
    </I18nProvider>,
  );
  expect(html).toContain("Chapter 28");
  expect(html).toContain("Chapter 30");
  expect(html).toContain('value="3"');
  expect(html).toMatch(/<button[^>]*disabled[^>]*>生成并连播/);
});
