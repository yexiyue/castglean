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
});

test("manual clone choices check recording constraints independently of automatic casting", async () => {
  const { compatibleReference }=await import("../../src/lib/voice-assignment.ts");
  const qwen={backend:"qwen",model:"1.7b-base"};
  const voice={origin:{kind:"imported"},duration:5,transcript:"公开文本"};
  assert.ok(compatibleReference(voice,qwen));
  assert.equal(compatibleReference({...voice,duration:16},qwen),false);
  assert.equal(compatibleReference({...voice,transcript:" "},qwen),false);
  const official={...voice,origin:{kind:"official",models:["qwen/1.7b-base"]}};
  assert.ok(compatibleReference(official,qwen));
  assert.ok(compatibleReference(official,{backend:"indextts",model:"2.5"}));
});
