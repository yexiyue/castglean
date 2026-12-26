import assert from "node:assert/strict";
import { test } from "vitest";
import { presetVoiceCatalog, voiceRecordingSummary } from "../../src/lib/voices.ts";

test("voice IDs stay visible when a filter removes a same-name sibling", () => {
  const first = { purpose: "speech", design: null, backend: "one", model: "first", name: "First", voice_catalog: [
    { id: "v1", name: "细雨" },
    { id: "v2", name: " 细雨 " },
    { id: "v3", name: "Winter" },
    { id: "v4", name: "ＷＩＮＴＥＲ" },
  ] };
  const second = {purpose: "speech", design: null, backend: "two", model:"second", name:"Second", voice_catalog: [{id:"v1",name:"细雨"}]};
  const catalog = presetVoiceCatalog([first,second]);
  assert.deepEqual(catalog.map(v=>v.showId),[true,true,true,true,false]);
  assert.equal(catalog.filter(v=>v.id==="v2")[0].showId,true);
  assert.equal(new Set(catalog.map(v=>v.key)).size,5);
  assert.equal(catalog[1].name, " 细雨 ");
});

test("recording metadata keeps its units and omits unknown or invalid fields", () => {
  const fields = {duration: 2.85, bytes: 1536};
  assert.match(voiceRecordingSummary(fields,"zh"), /2\.9\s*秒 · 1\.5 KiB/);
  assert.match(voiceRecordingSummary(fields,"en"), /2\.9 sec · 1\.5 KiB/);
  assert.equal(voiceRecordingSummary({duration:null,bytes:1024},"en"),"1 KiB");
  assert.equal(voiceRecordingSummary({duration:-1,bytes:NaN},"zh"),"");
  assert.equal(voiceRecordingSummary({duration:Infinity,bytes:-42},"en"),"");
  assert.equal(voiceRecordingSummary({},"en"),"");
});
