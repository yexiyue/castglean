import assert from "node:assert/strict";
import { test } from "../managed-browser.mjs";

test("two roles confirm one model and two packages, then review import without adoption", async ({flowBrowser})=>{
  const page=await flowBrowser.newPage({viewport:{width:1080,height:750}});
  page.setDefaultTimeout(15000);
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&roleVoices=1&officialFixture=1&jointPreparation=1&voiceImportForm=1");
  await page.getByRole("button",{name:"工程角色",exact:true}).click();
  await page.getByRole("button",{name:"准备选角资源"}).click();
  const dialog=page.getByRole("dialog");
  const selects=dialog.getByRole("combobox");
  for(const i of [0,1])await selects.nth(i).selectOption({index:1});
  await dialog.getByRole("button",{name:"核对下载内容"}).click();
  await dialog.getByText(/合计下载 1.13 MB/).waitFor();
  const calls=()=>page.evaluate(()=>window.fixture.calls.filter(c=>["prepare_model","official_voice_packages","voice_binding_edit","voice_binding_adopt_binding","import_voice_entries"].includes(c.command)));
  assert.deepEqual(await calls(),[]);
  await dialog.getByRole("button",{name:"确认准备"}).click();
  await dialog.getByText("已选择 2 个音色").waitFor();
  const records=await calls();
  assert.deepEqual(records.map(c=>c.command),["prepare_model","official_voice_packages"]);
  assert.deepEqual(records[1].args.ids,["narrator-01","narrator-02"]);
  await dialog.getByRole("button",{name:"放弃本次导入"}).click();
  await dialog.waitFor({state:"hidden"});
  assert.deepEqual(await calls(),records);
});

for (const english of [false, true]) {
  test(`review a replaced reference and a duplicate suggestion · ${english ? "en dark" : "zh light"}`, async ({ flowBrowser }) => {
    const page = await flowBrowser.newPage({ viewport: { width: english ? 980 : 1130, height: 720 } });
    page.setDefaultTimeout(12000);
    const theme = english ? "&locale=en&theme=dark" : "";
    await page.goto(`/project/fixture-project?fixture=desktop&analysis=1&roleVoices=1&libraryNarrator=1${theme}`);
    await page.getByRole("button", { name: english ? "Project characters" : "工程角色", exact: true }).waitFor();
    await page.evaluate((archived) => {
      const target = { kind: "narrator" };
      const voice = { kind: "library", id: "fixture-voice" };
      const duplicate = { target, voiceKey: "library:fixture-voice", reason: "duplicate_voice" };
      window.fixture.castSuggestion = {
        runId: "fixture-cast", createdAt: "", charactersStale: false, catalogStale: true, audition: null,
        targets: [{
          target, profile: "", design: null,
          voiceCandidates: [{ voice, label: "渡口", reason: "声音稳定", validity: "library_missing" }],
        }],
        rejected: [
          duplicate, duplicate,
          { target: { kind: "character", character_id: "character-a" }, voiceKey: "design", reason: "invalid_engine" },
        ],
        previews: archived ? [{
          id: "cast-preview", target, status: "available", voice,
          text: "在河边说一句晚安。", design: null, candidate: null,
        }] : [],
      };
    }, english);
    await page.getByRole("button", { name: english ? "Project characters" : "工程角色", exact: true }).click();
    const detail = page.locator('[data-slot="character-detail"]');
    const suggestions = detail.getByRole("button", { name: english ? /Casting suggestions/ : /选角建议/ });
    await suggestions.getByText(english ? "Choose a new voice" : "需重新选声").waitFor();
    await suggestions.click();
    assert.doesNotMatch(await suggestions.innerText(), /与当前绑定一致|Matches the current binding/);
    const row = detail.getByRole("listitem").filter({ hasText: "渡口" });
    await row.getByText(english ? /original voice was removed or replaced/ : /原音色已移除或更换/).waitFor();
    assert.equal(await row.getByRole("button", { name: english ? "Adopt binding" : "采用绑定" }).isDisabled(), true);
    const playback = row.getByRole("button", { name: english ? "Audition" : "参考录音", exact: true });
    assert.equal(await playback.isEnabled(), english);
    await detail.getByRole("button", { name: english ? "Rejected entries (1)" : "已剔除条目（1）" }).click();
    await detail.getByText(english ? "Duplicates an earlier voice candidate" : "与前面的候选音色重复", { exact: true }).waitFor();
    assert.doesNotMatch(await detail.innerText(), /duplicate_voice|invalid_engine|library:fixture-voice/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.equal(await page.evaluate(() => window.fixture.calls.some((c) =>
      ["voice_binding_edit", "voice_binding_adopt_binding", "voice_reference_audio", "start_voice_job"].includes(c.command))), false);
  });
}
