import assert from "node:assert/strict";
import {test} from "vitest";
import {planResources,prepareModels,assertCurrent} from "../../src/lib/casting-preparation.ts";

function fixture() {
  const model={ purpose: "speech", design: null,backend:"qwen",model:"base",name:"Qwen Base",available_devices:["Cpu"],capabilities:{reference_cloning:true}};
  const voice={id:"narrator-01",models:["qwen/base"],bytes:50,terms:"fixture",attribution:"recording",installed:false};
  const narrator = {kind:"narrator"};
  const hero = {kind:"character",character_id:"hero"};
  const choices=[{target:narrator,model,voice},{target:hero,model,voice},{target:hero,model,voice:{...voice,id:"young-m-01"}}];
  const bindings=[{target:hero,bindingId:"hero",revision:2}];
  const events=[];
  let ready=false;
  const host={
    listModels:async()=>[{...model,resource:ready?"Ready":{Missing:{missing_bytes:1000}}}],
    modelPreparationPlan:async(...args)=>{events.push(args);return {fingerprint:"frozen",download_bytes:1000}},
    prepareModel:async(...args)=>{events.push(args);ready=true;return "Started"},
    voiceBindingBindings:async()=>bindings,
    officialVoiceCatalog:async()=>({voices:choices.map(c=>c.voice)}),
    cancelPrepare:async()=>{events.push("cancelled")},
  };
  return {bindings,choices,host,events};
}

test("shared models and voices count once, check identity before continuing",async()=>{
  const {bindings,choices,host,events}=fixture();
  const plan=await planResources(host,choices,bindings);
  assert.equal(plan.bytes,1100);
  assert.equal(plan.voices.length,2);
  await prepareModels(host,"book",plan,new AbortController().signal,()=>{});
  assert.deepEqual(events,[["qwen","base"],["qwen","base","frozen"]]);
  bindings[0].revision++;
  await assert.rejects(assertCurrent(host,"book",plan),/changed/);
});

test("a manual rebind while a model starts blocks the voice download",async()=>{
  const {bindings,choices,host}=fixture();
  const plan=await planResources(host,choices,bindings);
  const prepare=host.prepareModel;
  host.prepareModel=async(...args)=>{bindings[0].revision++;return prepare(...args)};
  host.officialVoiceCatalog=async()=>assert.fail("must not continue");
  await assert.rejects(prepareModels(host,"book",plan,new AbortController().signal,()=>{}),/changed/);
});

test("cancel only preparation started by this request",async()=>{
  for(const result of ["Started","AlreadyPreparing"]){
    const {bindings,choices,host,events}=fixture();
    const controller=new AbortController();
    const plan=await planResources(host,choices,bindings);
    host.prepareModel=async()=>{controller.abort();return result};
    await assert.rejects(prepareModels(host,"book",plan,controller.signal,()=>{}),{name:"AbortError"});
    assert.equal(events.includes("cancelled"),result==="Started");
  }
});

test("a partial failure preserves the completed model and requires a fresh plan",async()=>{
  const {bindings,choices,host}=fixture();
  choices.push({target:choices[0].target,model:{...choices[0].model,model:"other"}});
  const list=host.listModels;
  host.listModels=async()=>[...await list(),{...choices.at(-1).model,resource:{Missing:{missing_bytes:1000}}}];
  const prepare=host.prepareModel;
  host.prepareModel=(backend,model,fingerprint)=>model==="other"?"PlanChanged":prepare(backend,model,fingerprint);
  const plan=await planResources(host,choices,bindings);
  await assert.rejects(prepareModels(host,"book",plan,new AbortController().signal,()=>{}),/changed/);
  const retry=await planResources(host,choices,bindings);
  assert.deepEqual(retry.plans.map(p=>p.model.model),["other"]);
});

test("a lost clone capability blocks installation even if the model is ready",async()=>{
  const {bindings,choices,host}=fixture();
  const plan=await planResources(host,choices,bindings);
  const list=host.listModels;
  host.listModels=async()=> (await list()).map(m=>({...m,capabilities:{reference_cloning:false}}));
  await assert.rejects(prepareModels(host,"book",plan,new AbortController().signal,()=>{}),/changed/);
});
