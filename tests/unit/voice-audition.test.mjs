import assert from "node:assert/strict";
import { test } from "vitest";

test("voice identity ignores property order and compares every resolving field", async () => {
    const { sameVoice } = await import("../../src/lib/voice-audition.ts");
    const library = { kind: "library", id: "voice-a" };
    const preset = { kind: "preset", backend: "cpu", model: "kokoro", voice: "one" };
    assert.ok(sameVoice(library, { id: "voice-a", kind: "library" }));
    assert.ok(sameVoice(preset, { voice: "one", model: "kokoro", backend: "cpu", kind: "preset" }));
    assert.equal(sameVoice(library, { ...library, id: "voice-b" }), false);
    assert.equal(sameVoice(library, preset), false);
    assert.equal(sameVoice(preset, library), false);
    for (const field of ["backend", "model", "voice"]) {
      assert.equal(sameVoice(preset, { ...preset, [field]: "other" }), false);
    }
});

test("a clone preview uses the same voice, model and device as the draft", async () => {
  const { playVoiceRef } = await import("../../src/lib/voice-audition.ts");
  const { bindingEdit } = await import("../../src/lib/voice-assignment.ts");
  const voice = {kind:"library", id:"voice-a"};
  const clone = {backend:"indextts",model:"2.5",resource:"Ready",available_devices:["Metal","Cpu"]};
  const requests=[];
  const studio={start:request=>requests.push(request)};
  playVoiceRef({voice, clone, device:"cpu", text:"公开短句", studio, models:[]});
  const {backend,model}=clone;
  assert.deepEqual(requests,[{kind:"audition",voice,backend,model,device:"Cpu",text:"公开短句",style:null}]);
  assert.deepEqual(bindingEdit(voice, clone),{type:"bind_clone",voice,backend,model});
  playVoiceRef({voice, clone:{...clone,resource:"Missing"}, studio, models:[]});
  assert.equal(requests.length,1);
  const mixed = { ...clone, available_devices: ["Cuda", "Cpu"] };
  playVoiceRef({ voice, clone: mixed, studio, models: [] });
  assert.equal(requests[1].device, "Cuda");
  playVoiceRef({ voice, clone: mixed, device: "cpu", studio, models: [] });
  assert.equal(requests[2].device, "Cpu");
  playVoiceRef({ voice, clone: mixed, device: "metal", studio, models: [] });
  assert.equal(requests.length, 3);
});

test("manual clone choices check recording constraints independently of automatic casting", async () => {
  const { compatibleReference }=await import("../../src/lib/voice-assignment.ts");
  const qwen={backend:"qwen",model:"1.7b-base"};
  const voice={origin:{kind:"imported"},duration:5,transcript:"公开文本"};
  assert.ok(compatibleReference(voice,qwen));
  assert.equal(compatibleReference({...voice,duration:16},qwen),false);
  assert.equal(compatibleReference({...voice,duration:Infinity},{backend:"indextts"}),false);
  assert.equal(compatibleReference({...voice,transcript:" "},qwen),false);
  const official={...voice,origin:{kind:"official",models:["qwen/1.7b-base"]}};
  assert.ok(compatibleReference(official,qwen));
  assert.ok(compatibleReference(official,{backend:"indextts",model:"2.5"}));
});

test("a saved or draft clone stays selected when it cannot run", async () => {
  const { cloneModelOptions } = await import("../../src/lib/voice-assignment.ts");
  const voice = { transcript: "公开文本", duration: 5 };
  const ready = {
    backend: "indextts", model: "2.5", capabilities: { reference_cloning: true },
    available_devices: ["Cpu"], resource: "Ready",
  };
  const missing = { ...ready, backend: "moss", model: "nano", resource: { Missing: {} } };
  const metal = { ...ready, backend: "qwen", model: "base", available_devices: ["Metal"] };
  const models = [metal, missing, ready];
  const choose = (selected, hint) => cloneModelOptions(models, voice, "cpu", selected, hint);

  const alternative = { ...ready, backend: "other", model: "clone" };
  const hinted = cloneModelOptions([ready, alternative], voice, "cpu", null, "other/clone");
  assert.equal(hinted.current.entry, alternative);
  assert.equal(hinted.canApply, true);
  assert.equal(choose(null, "qwen/base").current.entry, ready);
  assert.equal(choose("moss/nano", "indextts/2.5").current.status, "missing");
  assert.equal(choose("qwen/base").current.status, "unsupported");
  for (const id of ["qwen/base", "moss/nano", "removed/model"]) {
    assert.equal(choose(id).active, id);
    assert.equal(choose(id).canApply, false);
  }
  assert.equal(cloneModelOptions([metal, missing], voice, "cpu", null).current.entry, missing);
  assert.equal(cloneModelOptions(models, undefined, "cpu", null).canApply, true);
});

test("versioned auditions use the selected recording and respect backend duration limits", async () => {
  const { playVoiceRef } = await import("../../src/lib/voice-audition.ts");
  const { compatibleReference } = await import("../../src/lib/voice-assignment.ts");
  const voice = {kind:"library", id:"voice-a"};
  const clone = {backend:"indextts",model:"2.5",resource:"Ready",available_devices:["Cpu"]};
  const requests = [];
  const version = "b".repeat(64);
  playVoiceRef({voice, clone, version, studio:{start:r=>requests.push(r)}, models:[]});
  assert.deepEqual(requests[0].voice, {...voice, version});
  const asset = {duration:16, transcript:"参考文本"};
  assert.equal(compatibleReference(asset, clone), false);
  assert.equal(compatibleReference(asset, {backend:"moss",model:"realtime-1.7b"}), false);
  assert.equal(compatibleReference(asset, {backend:"moss",model:"nano"}), true);
});
