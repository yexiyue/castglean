import nativeRootReplay from "../fixtures/ag-ui-root-interrupt.json";
// Host scenario remains fixed while the app navigates between routes.
const fixtureParams = new URLSearchParams(location.search);
// Public synthetic source and fake IPC for browser acceptance only.
const encoder = new TextEncoder();
const longChapter = fixtureParams.has("longChapter");
const groupSpeech = fixtureParams.has("groupSpeech");
const analyzedCues = fixtureParams.has("analyzedCues")
  ? new Map([[1, "warmth"], [2, "tension"], [4, "joy"]])
  : null;
const groupLines = ["少年们沿街走来。\n", "“先走吧。”\n", "风声穿过两人。\n", "“再等等。”\n", "“谁在那儿？”\n", "“快回去。”\n"];
const speakerDisplay = fixtureParams.has("speakerDisplay");
const dialogue = ["　　“我们走吧。”", "“再等一下，雨还没停。我们先到屋檐下避一避，等路上的积水退了再出门。你带来的书包先放在这里，免得走过石桥时又被雨水打湿。”"];
const chapterLines = longChapter ? 301 : groupSpeech ? groupLines.length + 1 : 4;
const cleanupTitles = fixtureParams.has("chapterCleanup") ? ["前置内容", "第1章 山雨", "第2章 长街", "第2章 长街", "第7章 来客", "第7章 归途"] : null;
const titles = cleanupTitles ?? Array.from({ length: 3 }, (_, i) => `第${i + 1}章 山雨`);
const lines = titles.flatMap((title, i) => [`${title}\r\n`, ...(cleanupTitles && i === 2 ? ["\n", "\r\n", "\n"] : longChapter ? Array.from({length:300}, (_, n) => `山风穿过长街，第${n + 1}步，阿岚与小舟向前走去。\n`) : groupSpeech ? groupLines : [speakerDisplay ? dialogue.join(" ") + "\n" : "阿岚说：“我们走吧。”\n", "小舟想，也许天快亮了。\r\n", "山风穿过长街。\n"])]);
if (fixtureParams.has("paragraphAuditions")) {
  lines[2] = "　　第二段里有🪶一根羽毛。\r\n";
  lines[3] = "落叶".repeat(249) + "🪶光和雨。\n";
}
let offset = 0;
export const sourceLines = lines.map((text, line) => { const start = offset; offset += encoder.encode(text).length; return { line, start, end: offset, text }; });
const chapters = titles.map((title, i) => ({ id: `chapter-${i}`, sourceId: "source", title, heading: cleanupTitles && i === 0 ? null : i * chapterLines, start: sourceLines[i * chapterLines].start, end: sourceLines[(i + 1) * chapterLines - 1].end, volumeId: null, predecessorIds: [] }));
const cleanupCandidates = cleanupTitles ? [
  { chapter: chapters[0], reason: "advertisement" },
  { chapter: chapters[2], reason: "duplicate_title" },
] : [];
const cleanupExcluded = new Set<string>();
export const analysisProject = { id: "fixture-project", title: "山海之间", description: "", revision: 1, sources: [{ id: "source", filename: "公开合成样本.txt", sha256: "a".repeat(64), bytes: offset }], chapters, chapterNumbers: cleanupTitles ? {} : Object.fromEntries(chapters.map((c,i)=>[c.id,i+1])), volumes: [], rules: [], corrections: [], issues: [], canUndo: false };
const versions = new Map<string, any>();
const states = new Map<string, any>();
const candidates = new Map<string, any>();
const aliases = new Map<string, any[]>();
const groupVoices = new Map<string, any[]>();
const manualReceipts = new Map<string, any>();
const characterReceipts = new Map<string, any>();
const structureReceipts = new Map<string, any>();
const splitReceipts = new Map<string, any>();
const sessions = new Map<string, any>();
const memoryTest = fixtureParams.has("modelMemory");
const prefs = memoryTest ? JSON.parse(sessionStorage.getItem("modelMemory") ?? "{}") : {};
function savePreferences() {
  if (memoryTest) sessionStorage.setItem("modelMemory", JSON.stringify(prefs));
}
const followups = new Map<string, any>();
const agentChannels = new Map<string, any>();
let serial = 0;
let splitProposal: any = null;
const castBindings: any[] = [];
const castingDesignReceipts = new Map<string, unknown>();
let comparison: { id: string; vote: "a" | "b" | "tie" | null; clips: Array<{
  side: "a" | "b"; ready: boolean; played: boolean; identity: unknown; rating: string | null;
}> } | null = null;
const comparisons: NonNullable<typeof comparison>[] = [];
const castModel = {
  backend: "kokoro", model: "nano", name: "Kokoro Nano",
  purpose: "speech", design: null, compiled_devices: ["Cpu"], available_devices: ["Cpu"],
  voice_catalog: [{ name: "weiguo", description: "低沉稳定" }],
  capabilities: {}, voices: 1, resource: "Ready" as const, unavailable_reason: null,
};
const castProfiles = [
  { target: { kind: "narrator" }, revision: 1, text: "沉稳男声", gender: { analysis: null, human: null }, effectiveGender: null, provenance: null, updatedAt: "" },
  { target: { kind: "character", character_id: "character-a" }, revision: 1, text: "清亮少年", gender: { analysis: null, human: null }, effectiveGender: null, provenance: null, updatedAt: "" },
];
const castSuggestion = {
  runId: "cast-run", createdAt: "", charactersStale: false, catalogStale: false,
  audition: fixtureParams.has("castingParagraph")
    ? fixtureParams.has("lostParagraph") ? {kind:"unavailable"} : {kind:"available", text:"落叶".repeat(59) + "🪶这就是这一段。"}
    : null,
  targets: [
    { target: { kind: "narrator" }, profile: "沉稳男声",
      missingVoices: fixtureParams.has("missingOfficial") ? [{id:"narrator-02",name:"海潮",group:"narrator",gender:"male",description:"成熟 · 沉稳",preview_model:"Qwen Base",models:["Qwen Base"],bytes:64000,installed:false,terms:"仅供本地测试",attribution:"测试录音"}] : [],
      voiceCandidates: fixtureParams.get("castingDesign") === "only" || fixtureParams.get("missingOfficial") === "only" ? [] : [
        ...(fixtureParams.has("castingBlind") ? [
          { voice: { kind: "preset", backend: "kokoro", model: "kokoro", voice: "af_heart" }, label: "Heart", reason: "公开试听 A", validity: "valid" },
          { voice: { kind: "preset", backend: "kokoro", model: "kokoro", voice: "af_bella" }, label: "Bella", reason: "公开试听 B", validity: "valid" },
        ] : [{ voice: { kind: "preset", backend: "kokoro", model: "nano", voice: "weiguo" }, label: "Weiguo", reason: "低沉稳定", validity: "valid" }]),
        ...(fixtureParams.has("castingPreviewRace")
          ? [{ voice: { kind: "library", id: "voice-lib-1" }, label: "库内少年", reason: "音色接近", validity: "valid" }]
          : []),
      ],
      design: fixtureParams.has("castingDesign") && fixtureParams.get("castingDesign") !== "off" ? { engine: "qwen-design", prompt: "沉稳的叙述声" } : null },
    { target: { kind: "character", character_id: "character-a" }, profile: "清亮少年",
      voiceCandidates: [{ voice: { kind: "library", id: "voice-lib-1" }, label: "库内少年", reason: "音色接近", validity: "valid" }],
      design: null },
  ],
  rejected: [], previews: fixtureParams.has("castingApprovedPreset") ? [{
    id: "cast-preview", target: { kind:"narrator" }, status:"available",
    voice: {kind:"preset",backend:"kokoro",model:"kokoro",voice:"af_bella"},
    text:"在河边说一句晚安。", design:null, candidate:null,
  }, ...(fixtureParams.has("castingDuo") ? [{
    id: "cast-preview-2", target: { kind: "character", character_id: "character-a" },
    status: "available", voice: { kind: "library", id: "voice-lib-1" },
    text: fixtureParams.has("editedPreview") ? "另一句试听。" : "在河边说一句晚安。",
    design: null, candidate: null,
  }] : [])] : fixtureParams.has("castingParagraph") ? [{
    id: "cast-unapproved", target: {kind:"narrator"}, status:"unapproved",
    voice: {kind:"preset", backend:"kokoro", model:"kokoro", voice:"af_heart"},
    design:null, candidate:null,
  }] : fixtureParams.has("castingGenerated") ? [{
    id: "cast-preview", target: { kind: "narrator" }, voice: null,
    text: "批准时修改过的试听文本。",
    design: { engine: "qwen-design", prompt: "沉稳的叙述声" },
    candidate: { id: "cast-designed", name: "旁白设计候选" }, status: "available",
  }] : [],
};
const binding = (id: string) => { const c = chapters.find(c => c.id === id)!; return { projectId: "fixture-project", chapterId: id, sourceId: "source", sha256: "a".repeat(64), start: c.start, end: c.end }; };
function makeSegments(id: string) {
  const chapter = binding(id);
  if (fixtureParams.has("paragraphAuditions")) {
    return [{
      id: "shared-narrator", kind: "narration", attribution: { state: "narrator" },
      range: { start: chapter.start, end: chapter.end },
      review: "unreviewed", reason: "连续旁白", evidence: [],
    }];
  }
  return sourceLines.filter((line) => line.start >= chapter.start && line.end <= chapter.end).flatMap((line) => {
    if (groupSpeech) {
      const index = line.line % chapterLines;
      const range = { start: line.start, end: line.end };
      const isSpeech = [2, 4, 5, 6].includes(index);
      const cue = analyzedCues?.get(index);
      return [{
        id: `segment-${++serial}`, range, kind: isSpeech ? "speech" : "narration",
        attribution: index === 6 ? { state: "ambiguous", character_ids: ["character-a", "character-b"] }
          : isSpeech ? { state: "unknown" } : { state: "narrator" },
        review: "unreviewed", evidence: [{ range, reason: "原文" }], reason: "原文",
        ...(cue ? { cue } : {}),
      }];
    }
    if (speakerDisplay && line.line % 4 === 1) {
      const secondQuote = line.start + encoder.encode(dialogue[0]).length;
      return [
        { id: `segment-${++serial}`, range: { start: line.start, end: secondQuote }, kind: "speech", attribution: { state: "resolved", character_id: "character-a" }, review: "confirmed", evidence: [], reason: "" },
        { id: `segment-${++serial}`, range: { start: secondQuote, end: line.end }, kind: "speech", attribution: { state: "resolved", character_id: "character-b" }, review: "confirmed", evidence: [], reason: "" },
      ];
    }
    return [{ id: `segment-${++serial}`, range: { start: line.start, end: line.end }, kind: line.line % 4 === 1 ? "speech" : line.line % 4 === 2 ? "thought" : "narration", attribution: line.line % 4 === 1 || line.line % 4 === 2 ? { state: "unknown" } : { state: "narrator" }, review: "unreviewed", evidence: [{ range: { start: line.start, end: line.end }, reason: "合成原文中的发言与心理描写。" }], reason: "没有充足身份线索，保留未知。" }];
  });
}
const characters = [{ id: "character-a", projectId: "fixture-project", displayName: "阿岚", status: "candidate", revision: 1, origin: binding("chapter-0"), evidence: [{ range: { start: sourceLines[1].start, end: sourceLines[1].end }, reason: "合成发言证据" }] }];
if (fixtureParams.has("duplicateCharacters")) characters.push({ ...structuredClone(characters[0]), id: "character-b" });
if (speakerDisplay || groupSpeech) characters.push({ ...structuredClone(characters[0]), id: "character-b", displayName: "小舟" });
if (groupSpeech) {
  const chapterId = "chapter-0";
  const versionId = `version-${++serial}`;
  versions.set(versionId, makeSegments(chapterId));
  states.set(chapterId, { versionId, revision: 1, humanRevision: 0, previous: null });
}
export function analysisMock(command: string, a: any): { handled: boolean; value?: any } {
 let value: any;
 if (command === "agent_start" && (window as any).fixture.delayFailAiStart) {
  (window as any).fixture.delayFailAiStart = false;
  return { handled: true, value: new Promise((_, reject) => { (window as any).fixture.rejectDelayedAiStart = () => reject("configuration_unavailable"); }) };
 }
 if (command === "agent_start" && (window as any).fixture.failAiStart) throw "configuration_unavailable";
 if (command === "agent_request_status" && (window as any).fixture.delayAiStatus) {
  (window as any).fixture.delayAiStatus = false;
  return { handled: true, value: new Promise((resolve, reject) => { (window as any).fixture.releaseAiStatus = () => resolve(null); (window as any).fixture.rejectAiStatus = () => reject("storage_failed"); }) };
 }
 if (command === "chapter_analysis_character_edit" && (window as any).fixture.delayCharacterEdit) {
  (window as any).fixture.delayCharacterEdit = false;
  return { handled: true, value: new Promise((resolve, reject) => { (window as any).fixture.releaseCharacterEdit = () => { try { resolve(analysisMock(command, a).value); } catch (error) { reject(error); } }; }) };
 }
 if(command === "chapter_analysis_edit" && (window as any).fixture.delayNextAnalysisEdit) {
  (window as any).fixture.delayNextAnalysisEdit = false;
  return {handled:true,value:new Promise(resolve=>{(window as any).fixture.releaseAnalysisEdit=()=>resolve(analysisMock(command,a).value);})};
 }
 if(command === "agent_start" && a.request.workspaceContext?.action === "analyze" && (window as any).fixture.delayNextAnalysisStart) {
  (window as any).fixture.delayNextAnalysisStart=false;
  return {handled:true,value:new Promise(resolve=>{(window as any).fixture.releaseAnalysisStart=()=>resolve(analysisMock(command,a).value);})};
 }
 switch (command) {
 case "local_project_snapshot": if ((window as any).fixture.failSnapshot) throw "read_failed"; value = analysisProject; break;
 case "local_project_chapter_cleanup": value = {
   revision: analysisProject.revision,
   candidates: cleanupCandidates.filter(({ chapter }) => !cleanupExcluded.has(chapter.id)),
   duplicateNumbers: cleanupTitles ? [{ number: 7, chapters: chapters.slice(4) }] : [],
   excluded: cleanupCandidates.filter(({ chapter }) => cleanupExcluded.has(chapter.id)),
 }; break;
 case "local_project_edit": {
  if (structureReceipts.has(a.commandId)) { value = structureReceipts.get(a.commandId); break; }
  if ((window as any).fixture.failEdit) throw "edit_failed";
  if (a.edit.kind === "boundary") {
   const c=chapters.find(c=>c.sourceId===a.edit.correction.sourceId && c.heading===a.edit.correction.line);
   if(c) c.title=a.edit.correction.title;
  }
  if(a.edit.kind === "volume") analysisProject.volumes.push({id:`volume-${++serial}`,sourceId:a.edit.sourceId,title:a.edit.title,line:a.edit.line,manual:true});
  if(a.edit.kind === "rules") analysisProject.rules = a.edit.rules;
  if (a.edit.kind === "chapter_cleanup") {
   if (a.revision !== analysisProject.revision) throw "conflict";
   for (const id of a.edit.excludeIds) cleanupExcluded.add(id);
   for (const id of a.edit.restoreIds) cleanupExcluded.delete(id);
   analysisProject.chapters = chapters.filter(({ id }) => !cleanupExcluded.has(id));
  }
  analysisProject.revision++;
  value={version:1,projectId:analysisProject.id,revision:analysisProject.revision,resultId:null};
  structureReceipts.set(a.commandId, structuredClone(value));
  (window as any).fixture.structureWrites = ((window as any).fixture.structureWrites ?? 0) + 1;
  if ((window as any).fixture.loseStructureReply) { (window as any).fixture.loseStructureReply = false; throw new Error("structure reply lost"); }
  break;
 }
 case "split_proposal": if((window as any).fixture.failProposalRead) throw "storage_failed"; value={...splitProposal,stale:splitProposal.baseRevision!==analysisProject.revision};break;
 case "split_adopt": case "split_discard": {
  if (splitReceipts.has(a.commandId)) { value=splitReceipts.get(a.commandId); break; }
  if (command === "split_adopt") { splitProposal.status="adopted"; analysisProject.chapters[0].title=splitProposal.content.chapters[0].title; analysisProject.revision++; }
  else splitProposal.status="discarded";
  value={version:1,projectId:analysisProject.id,revision:analysisProject.revision,resultId:null};
  splitReceipts.set(a.commandId, structuredClone(value));
  (window as any).fixture.splitWrites = ((window as any).fixture.splitWrites ?? 0) + 1;
  if ((window as any).fixture.loseSplitReply) { (window as any).fixture.loseSplitReply=false; throw new Error("split reply lost"); }
  break;
 }
 case "local_project_text": { const chunk = sourceLines.slice(a.line, a.line + a.count); value = { sourceId: "source", sha256: "a".repeat(64), lines: chunk, nextLine: a.line + chunk.length < sourceLines.length ? a.line + chunk.length : null }; break; }
 case "chapter_analysis_result_target": { const versionId = candidates.get(a.resultId)?.versionId ?? a.resultId; const segments=versions.get(versionId); const c=chapters.find(c=>c.start===segments?.[0]?.range.start); if(!c) throw "not_found"; value=binding(c.id); break; }
 case "chapter_analysis_snapshot": { const state = states.get(a.chapterId); const segments = state ? versions.get(state.versionId) : []; value = { binding: binding(a.chapterId), revision: state?.revision ?? 0, humanRevision: state?.humanRevision ?? 0, versionId: state?.versionId ?? null, stale: !!(window as any).fixture.staleAnalysis, segmentCount: segments.length, speakerCount:new Set(segments.filter((s:any)=>s.attribution.state==="resolved").map((s:any)=>s.attribution.character_id)).size, fallbackCount:segments.filter((s:any)=>["unknown","ambiguous","unassigned"].includes(s.attribution.state)).length, unassignedCount: segments.filter((s: any) => s.kind === "unassigned").length, unreviewedCount: segments.filter((s: any) => s.review === "unreviewed").length, candidateIds: [...candidates.values()].filter(c => c.chapterId === a.chapterId && c.status === "pending").map(c => c.id), canUndo: !!state?.previous }; break; }
 case "chapter_analysis_directory": value = [...states.entries()].map(([chapterId, s]) => ({ chapterId, versionId: s.versionId, revision: s.revision, segmentCount: versions.get(s.versionId).length, unreviewedCount: versions.get(s.versionId).filter((s: any) => s.review === "unreviewed").length, stale: false })); break;
 case "chapter_analysis_progress": {
   const fixture = (window as any).fixture;
   if (fixture.analysisReadFailures > 0) {
     fixture.analysisReadFailures--;
     throw "read_failed";
   }
   const run = [...sessions.values()].flatMap(session => session.runs).find(run => run.id === a.target.runId && (
     fixtureParams.has("analysisList") || (run.workspaceContext?.chapterId === a.target.chapterId && (run.workspaceContext.action === "analyze" || fixtureParams.has("analysisTaskRouted")))
   ));
   if (!run) throw "not_found";
   const completed = fixtureParams.has("analysisTaskSaving") ? 3 : 1;
   value = {
     completed, total: 3, resume: false,
     agent: {
       chapterId: a.target.chapterId, stage: fixture.analysisStage ?? (completed === 3 ? "completed" : "review"),
       requests: 3, inputTokens: 14000, outputTokens: 2000,
       elapsedMs: 54000, timingComplete: false, reviewFindings: [],
     },
   };
   break;
 }
 case "chapter_analysis_issues": if(fixtureParams.has("issues-fail") && !(window as any).fixture.recoveredIssues) throw "analysis_read_failed"; value={issues:[...states.entries()].filter(([id])=>!a.chapterId||id===a.chapterId).flatMap(([chapterId,state])=>versions.get(state.versionId).filter((s:any)=>s.review==="unreviewed").map((segment:any)=>({chapterId,versionId:state.versionId,segment}))),next:null};break;
 case "chapter_analysis_characters": value = characters; break;
 case "chapter_analysis_group_page": {
  const speech = (versions.get(a.versionId) ?? []).filter((segment: any) => segment.kind === "speech");
  const groups = new Map();
  const rows = speech.map((segment: any) => {
   if (segment.attribution.state === "group") groups.set(segment.attribution.group.id, {...segment.attribution.group, line: sourceLines.find(l => l.start <= segment.attribution.group.anchor.start && l.end > segment.attribution.group.anchor.start)?.line ?? 0});
   const work = analysisMock("chapter_analysis_version_excerpt", {range:segment.range}).value;
   return {...segment, protected:segment.review === "confirmed", line: work.line, text: work.text.trim()};
  });
  value = { page: 0, totalPages: 1, rows, groups: [...groups.values()] };
  break;
 }
 case "chapter_group_voices": value = groupVoices.get(a.chapterId) ?? []; break;
 case "chapter_group_voice_edit": {
  const state = states.get(a.chapterId);
  if (state.versionId !== a.edit.versionId) throw "chapter_audio_conflict";
  const segment = versions.get(state.versionId).find((entry: any) => entry.attribution.group?.id === a.edit.groupId && (!a.edit.segmentId || a.edit.segmentId === entry.id));
  if (!segment) throw "chapter_audio_not_found";
  const range = a.edit.segmentId ? segment.range : null;
  const current = groupVoices.get(a.chapterId) ?? [];
  const same = (setting: any) => setting.groupId === a.edit.groupId && JSON.stringify(setting.range) === JSON.stringify(range);
  value = current.filter((setting) => !same(setting));
  if (a.edit.voice) value.push({groupId:a.edit.groupId, range, voice:a.edit.voice});
  groupVoices.set(a.chapterId, value);
  break;
 }
 case "chapter_analysis_segments": value = {segments:(versions.get(a.versionId) ?? []).filter((s: any) => s.range.start < a.range.end && s.range.end > a.range.start),nextStart:null}; break;
 case "chapter_analysis_audition_text": {
   const raw = encoder.encode(lines.join(""));
   const excerpt = new TextDecoder("utf-8", { fatal: true }).decode(raw.slice(a.range.start, a.range.end));
   const line = excerpt.trimStart().split(/[\r\n]/, 1)[0].trimEnd();
   if (!line || line.includes("\0")) throw "invalid_data";
   value = Array.from(line).slice(0, 500).join("");
   break;
 }
 case "chapter_analysis_version_excerpt":
 case "chapter_analysis_excerpt": { const raw = encoder.encode(lines.join("")); value = { range: a.range, text: new TextDecoder().decode(raw.slice(a.range.start, a.range.end)), line: sourceLines.find(l => l.start <= a.range.start && l.end > a.range.start)?.line ?? 0, truncated: false }; break; }
 case "agent_session_activity":
   value = [...sessions.values()].filter(h => h.session.projectId === a.projectId)
     .map(h => ({id:h.session.id,title:h.session.title,activity:h.interrupts.length
       ? (h.interrupts.some((i:any)=>i.reason === "casting_audition_approval") ? "approval" : "question")
       : (["queued","running","cancelling"].includes(h.run?.status) ? "running" : null)})).filter(r=>r.activity);
   break;
 case "agent_queue":
 case "agent_queue_edit": {
   const queue = followups.get(a.sessionId) ?? {revision:0, items:[], paused:false, lastStarted:null};
   if (command === "agent_queue_edit") {
     if (queue.revision !== a.revision) throw "conflict";
     const edit = a.edit, index = queue.items.findIndex((i:any)=>i.id===edit.id);
     if (edit.type === "add") queue.items.push(edit.item);
     if (edit.type === "move") queue.items.splice(edit.index,0,queue.items.splice(index,1)[0]);
     if (edit.type === "remove") queue.items.splice(index,1);
     if (edit.type === "edit") queue.items[index].text=edit.text;
     if (edit.type === "resume") queue.paused=false;
     queue.revision++;
     followups.set(a.sessionId,queue);
   }
   value=structuredClone({...queue,latestRunId:sessions.get(a.sessionId)?.run?.id??null});
   break;
 }
 case "agent_remember_model": {
   if (fixtureParams.has("failPreference") && !prefs.failed) {
     prefs.failed = true;
     throw "storage_failed";
   }
   const row = sessions.get(a.sessionId);
   if (row && a.configuration) {
     row.session.configuration = a.configuration;
     prefs[a.sessionId] = a.configuration;
   }
   prefs.focus = {id:a.sessionId, known:!!row, configuration:a.configuration};
   const partial = a.initializeDefault && fixtureParams.has("failDefault") && !prefs.failed;
   if (partial) prefs.failed = true;
   else if (a.initializeDefault) prefs.defaultModel ??= a.configuration.selection;
   savePreferences();
   value = !partial;
   break;
 }
 case "agent_sessions": {
   if (fixtureParams.has("existing") && memoryTest && !sessions.size) {
     for (const id of ["最近创建", "较早创建"]) {
       analysisMock("agent_session_create", {request:{id,projectId:a.projectId,title:id}});
       sessions.get(id).session.configuration = prefs[id] ?? {selection:{connectionId:"test",modelId:"model"},revision:1};
     }
   }
   const page = { focus:prefs.focus ?? null, sessions: [...sessions.values()].filter(s => s.session.projectId === a.projectId).map(s => s.session), before: null };
   value = fixtureParams.has("holdSessionList")
     ? new Promise(resolve => { (window as any).fixture.releaseSessionList = () => resolve(page); })
     : page;
   break;
 }
 case "agent_session_create": { if (!sessions.has(a.request.id)) sessions.set(a.request.id, { session: { ...a.request, configuration: null, budget: { requests: 0, inputBytes: 0, toolCalls: 0, toolBytes: 0 }, sequence: 0 }, messages: [], records: [], runs: [], castingProgress: {}, interrupts: [], contexts: {}, declarations: [], run: null, before: null }); value = sessions.get(a.request.id).session; break; }
 case "agent_history": {
   if (window.fixture.failAgentHistory) throw "storage_failed";
   if (a.before != null && fixtureParams.has("olderChild")) {
     const current = sessions.get(a.sessionId);
     const id = "older-child", recordId = "older-reply", title = "归档分析";
     value = {...current, before:null,
       records:[{...current.records.at(-1),id:recordId,runId:null,status:"complete",subagents:[{id,title,parent:null,state:"completed",timing:null}]}],
       declarations:[{type:"SUBAGENT_STARTED",subagentRunId:id,parentToolCallId:id,parentMessageId:recordId,name:title},{type:"SUBAGENT_FINISHED",subagentRunId:id}],
       messages:[{id:recordId,role:"assistant",toolCalls:[{id,type:"function",function:{name:"task",arguments:JSON.stringify({description:title})}}]},
         {id:"old-child-reply",role:"assistant",subagentRunId:id,content:"归档的检查结果。"},
         {id:"old-receipt",role:"tool",toolCallId:id,content:'{"status":"completed"}'}]};
     break;
   }
   if (window.fixture.holdAgentHistory) {
     value = new Promise(resolve => {
       const captured = memoryTest ? structuredClone(sessions.get(a.sessionId)) : null;
       window.fixture.releaseAgentHistory = () => resolve(captured ?? structuredClone(sessions.get(a.sessionId)));
     });
   } else value = sessions.get(a.sessionId);
   break;
 }
 case "agent_fork": {
   const source = sessions.get(a.sessionId);
   const end = source.messages.findIndex((message: any) => message.id === a.messageId);
   if (end < 0) throw "invalid_request";
   const id = sessions.has("forked-session") ? crypto.randomUUID() : "forked-session";
   const branch = structuredClone(source);
   branch.session = {...source.session, id, title: "分叉会话", sequence: 0};
   const messages = source.messages.slice(0, end + 1);
   const ids = new Map(messages.map((message: any) => [message.id, id + "/" + message.id]));
   branch.messages = messages.map((message: any) => ({...message, id: ids.get(message.id)}));
   branch.records = branch.records.filter((record: any) => ids.has(record.id))
     .map((record: any) => ({...record, id: ids.get(record.id), runId: null}));
   branch.runs = [];
   branch.run = null;
   sessions.set(id, branch);
   value = branch.session;
   break;
 }
 case "agent_control": {
   const history = sessions.get(a.sessionId);
   const child = history.records.flatMap((row: any) => row.subagents ?? [])
     .find((task: any) => task.id === a.subagentId);
   if (history.run.id !== a.runId || (a.subagentId && !child)) throw "invalid_request";
   if (a.action.kind === "message") {
     history.messages.push({
       id: crypto.randomUUID(), role: "user", content: a.action.text,
       ...(child && { subagentRunId: child.id }),
     });
     if (fixtureParams.has("deferFollowup")) {
       history.session.sequence++;
       value = null;
       break;
     }
   }
   if (a.action.kind === "stop") {
     if (window.fixture.rejectChildStopOnce) {
       window.fixture.rejectChildStopOnce = false;
       throw "invalid_request";
     }
     child.state = "interrupted";
     const receipt = history.messages.find((message: any) => message.role === "tool" && message.toolCallId === child.id);
     child.timing.completedAtMs = String(Date.now());
     receipt.content = JSON.stringify({status: child.state, timing: child.timing});
   }
   const channel = agentChannels.get(a.sessionId);
   channel?.onmessage({type:"events",cursor:++history.session.sequence,restore:false,
     page:structuredClone(history),events:[{type:"MESSAGES_SNAPSHOT",messages:structuredClone(history.messages)}]});
   value = null;
   break;
 }
 case "agent_request_status": value = (window as any).fixture.resumeLookupReady ? [...sessions.values()].find(h=>h.run?.id===a.request.input.runId)?.run??null : null; break;
 case "agent_start": { const r = a.request, history = sessions.get(r.input.threadId);
 if (r.input.forwardedProps?.compact === true) {
   history.session.sequence++;
   history.session.contextCompactionRunId = r.input.runId;
   history.run = { id: r.input.runId, sessionId: r.input.threadId, configuration: r.configuration,
     status: "succeeded", error: null, retryOf: null, budget: history.session.budget,
     baseRevision: r.expectedProjectRevision, workspaceContext: r.workspaceContext };
   history.runs = [...history.runs, history.run];
   value = history.run;
   break;
 }
 if(fixtureParams.has("agentNativeRoot")) {
   if(!r.input.resume?.length){
     const raw=JSON.stringify(nativeRootReplay).split(nativeRootReplay.page.run.id).join(r.input.runId).split(nativeRootReplay.page.session.id).join(r.input.threadId);
     const native=JSON.parse(raw);const session=history.session;Object.assign(history,native.page);history.session={...session,configuration:r.configuration,sequence:native.cursor};history.run.configuration=r.configuration;history.nativeEvents=native.events;value=history.run;break;
   }
   history.nativeEvents=null;history.interrupts=[];
   if(fixtureParams.has("agentLoseResume")) (window as any).fixture.resumeReplyPending=true;
 }
 if (fixtureParams.has("castingProgress") && history.castingProgress[history.run?.id]) {
   history.session.sequence++;
   history.run = { ...history.run, id: r.input.runId, workspaceContext: r.workspaceContext };
   history.runs.push(history.run);
   history.messages.push(
     { id: `${r.input.runId}:question`, role: "user", content: "下一条消息" },
     { id: `${r.input.runId}:reply`, role: "assistant", content: "已收到下一条消息。" },
   );
   value = history.run;
   break;
 }
 if (r.workspaceContext?.selection) {
   const user = r.input.messages.at(-1);
   const toolCallId = `${r.input.runId}:selection-tool`;
   const replyId = `${r.input.runId}:selection-reply`;
   history.session.configuration = r.configuration;
   history.session.sequence++;
   history.run = { id: r.input.runId, sessionId: r.input.threadId, configuration: r.configuration,
     status: "succeeded", error: null, retryOf: null, budget: history.session.budget, baseRevision: 1,
     workspaceContext: r.workspaceContext };
   history.runs.push(history.run);
   history.contexts[r.input.runId] = r.workspaceContext;
   history.messages.push(
     user,
     { id: replyId, role: "reasoning", content: "核对选区附近的说话人线索。" },
     { id: replyId, role: "assistant", content: "", toolCalls: [{
       id: toolCallId, type: "function", function: { name: "suggest_selection_attribution", arguments: "{}" },
     }] },
     { id: `${r.input.runId}:selection-result`, role: "tool", toolCallId, content: JSON.stringify({ output: {
       target: r.workspaceContext.selection, kind: "speech",
       speaker: { type: "existing", character_id: "character-a" }, reason: "附近原文明示是阿岚在说话。",
     } }) },
   );
   history.records.push({ id: replyId, role: "assistant", runId: r.input.runId, status: "complete", usage: null, results: [], tools: {} });
   value = history.run;
   break;
 }
 const scenario = fixtureParams.get("agentScenario");
 if (scenario) {
   const status = ["nested","result","analysis-result","unknown-stage","global-split","global-cast","casting-card","adjacent-replies"].includes(scenario) ? "succeeded" : scenario;
   history.session.configuration = r.configuration; history.session.sequence++;
   history.run = {id:r.input.runId,sessionId:r.input.threadId,configuration:r.configuration,status,error:status === "failed" ? "timeout" : null,retryOf:history.run?.id??null,budget:history.session.budget,baseRevision:1,workspaceContext:{action:r.workspaceContext?.action === "listen" ? "listen" : "analyze",chapterId:"chapter-0"}};
   if(scenario==="global-split" || fixtureParams.has("analysisTaskRouted")) history.run.workspaceContext={action:"auto",chapterId:"chapter-0"};
   if(scenario==="global-cast") history.run.workspaceContext={action:"cast",chapterId:null};
   history.runs = [...history.runs, history.run]; history.contexts[r.input.runId] = history.run.workspaceContext;
   history.messages = [{id:"scenario-user",role:"user",content:"分析当前章"},{id:"scenario-result",role:"assistant",content:"合成任务说明，已有内容保留。"}];
   if (scenario === "adjacent-replies") {
     history.messages.splice(1, 0, { id: "prior-reply", role: "assistant", content: "前一次回复。" });
   }
   history.records = history.messages.map((m:any)=>({id:m.id,role:m.role,runId:r.input.runId,status:"complete",usage:null,results:[],tools:{},subagents:[]}));
   if (fixtureParams.has("analysisTaskReasoning")) {
     history.messages.splice(1, 0, {
       id: "scenario-result:reasoning", role: "reasoning",
       content: "按段落核对旁白和台词。",
     });
   }
   if(scenario === "result") {
     const state=fixtureParams.get("proposalState")??"pending";
     history.run.workspaceContext.action="auto";
     splitProposal={id:"task-proposal",projectId:analysisProject.id,runId:r.input.runId,baseRevision:state==="pending"?analysisProject.revision:0,status:state==="stale"?"pending":state,content:{chapters:analysisProject.chapters,volumes:[],rules:[],corrections:[],issues:[],addedLines:[],removedLines:[]}};
     history.records[1].results=[{kind:"chapter_split_proposal",id:splitProposal.id,summary:"合成分章结果"}];
   }
   if(scenario === "analysis-result") {
     const versionId="fixed-version";const segments=makeSegments("chapter-0");versions.set(versionId,segments);states.set("chapter-0",{versionId,revision:1,humanRevision:0});
     history.records[1].results=[{kind:"chapter_analysis",id:versionId,summary:"甲章分析结果",notice:fixtureParams.has("analysisOverwrite") ? "manual_attribution_updated" : undefined}];
     const candidateState=fixtureParams.get("candidateState");
     if(candidateState) {
       const candidateId="review-candidate";
       candidates.set(candidateId,{id:candidateId,chapterId:"chapter-0",versionId,baseVersionId:"previous-version",baseRevision:1,status:candidateState==="stale"?"pending":candidateState,stale:candidateState==="stale",sourceChanged:false,differences:[{id:"change-1",range:segments[0].range,conflict:false,current:[],suggested:[]}]});
       history.records[1].results=[{kind:"chapter_analysis",id:candidateId,summary:"甲章重分析候选"}];
     }
   }
   if(scenario === "casting-card") {
     history.messages[0].content = "给角色配声音";
     window.fixture.castSuggestion = castSuggestion;
     history.run.workspaceContext.action = "cast";
     history.records[1].results = [{kind:"casting_suggestion",id:"cast-suggestion",summary:"旁白与阿岚的选角建议"}];
     if (fixtureParams.has("castingProgress")) {
       history.run.status = "running";
       history.records[1].results = [];
       history.castingProgress[r.input.runId] = { total: 3, finished: 1, failed: 1 };
     }
   }
   const reply = history.messages.find((m:any) => m.id === "scenario-result");
   reply.toolCalls = [];
   if (scenario === "casting-card" && fixtureParams.has("continuedCasting")) {
     // A decision is a new run. The source run remains waiting in persisted history.
     const prior = { ...history.run, id: "initial-cast", status: "waiting_for_input" };
     history.runs.unshift(prior);
     history.run.retryOf = prior.id;
     history.contexts[prior.id] = prior.workspaceContext;
     history.records[0].runId = prior.id;
     history.records.splice(1, 0,
       { ...history.records[1], id: "proposal", runId: prior.id, results: [] },
       { ...history.records[0], id: "decision", runId: history.run.id },
     );
     const call = { id: "offer", type: "function", function: { name: "propose_auditions", arguments: "{}" } };
     history.messages.splice(1, 0,
       { id: "proposal", role: "assistant", toolCalls: [call] },
       { id: "proposal:tool", role: "tool", toolCallId: call.id, content: JSON.stringify({ output: { ok: true } }) },
       { id: "decision", role: "user", content: "已批准选中的试听。" },
     );
   }
   if (fixtureParams.has("analysisList")) {
     const name = "analyze_chapters";
     const args = { chapter_ids: ["chapter-0", "chapter-1"] };
     reply.toolCalls.push({id:name,type:"function",function:{name,arguments:JSON.stringify(args)}});
     if (status === "succeeded") {
       const output = {chapters:[
         {chapter_id:"chapter-0",result:history.records[1].results[0]},
         {chapter_id:"chapter-1",error:"fixture-private-error"},
       ]};
       history.messages.push({id:name+"-output",role:"tool",toolCallId:name,content:JSON.stringify({output})});
     }
   }
   for (const [flag, name] of [["analysisTaskRouted","analyze_chapter"], ["analysisTaskReview","finish_analysis"]]) {
     if (!fixtureParams.has(flag)) continue;
     reply.toolCalls.push({id:name,type:"function",function:{name,arguments:"{}"}});
     const reference = name === "analyze_chapter" ? history.records[1].results.find((result:any) => result.kind === "chapter_analysis") : undefined;
     if (reference) history.records[1].tools[name] = reference;
     history.messages.push({id:name+"-output",role:"tool",toolCallId:name,content:JSON.stringify({output:reference ?? {ok:true}, reference})});
   }
   value = history.run; break;
 }
 if (fixtureParams.has("agentInterrupt")) {
   const resumed = !!r.input.resume?.length;
   history.session.sequence++;
   history.session.configuration = r.configuration;
   history.run = { id:r.input.runId,sessionId:r.input.threadId,configuration:r.configuration,status:resumed?"succeeded":"waiting_for_input",error:null,retryOf:null,budget:history.session.budget,baseRevision:1,workspaceContext:null };
   history.runs = [history.run];
   history.interrupts = resumed ? [] : [{id:"question",reason:"human_input",message:"使用哪种标题规则？",toolCallId:"ask",responseSchema:{type:"string"}}];
   if (fixtureParams.has("agentApproval") && !resumed) {
     history.run.workspaceContext = fixtureParams.get("agentApproval") === "auto"
       ? {action:"auto", chapterId:"chapter-0"} : {action:"cast", chapterId:null};
     history.contexts[history.run.id] = history.run.workspaceContext;
     history.interrupts = [{
       id:"audition", reason:"casting_audition_approval", responseSchema:{type:"object"},
       metadata:{castingRunId:history.run.id,castingAuditionPlan:{items:[{id:"voice", targetName:"旁白", text:"公开试听文本",
         resource:"Ready", source:{kind:"directory", label:"Heart", backend:"kokoro", model:"kokoro", device:"Cpu"}}]}}
     }];
   }
   if(fixtureParams.has("agentLong") && !resumed) history.interrupts[0].message="长问题：请确认标题规则与原文范围。".repeat(55);
   if(fixtureParams.has("agentMultiple") && !resumed) history.interrupts.push({id:"second-question",reason:"human_input",message:"保留哪些卷标题？",responseSchema:{type:"string"}});
   if(fixtureParams.has("agentUnsupported") && !resumed) history.interrupts[0].responseSchema={type:"object"};
     history.messages=[{id:"user",role:"user",content:"必要问题"},{id:"parent",role:"assistant",content:resumed?"已按回答继续处理。":"",toolCalls:resumed?[]:[{id:"ask",type:"function",function:{name:"request_input",arguments:JSON.stringify({message:"使用哪种标题规则？"})}}]},...resumed?[]:[{id:"answer-tool",role:"tool",toolCallId:"ask",content:JSON.stringify({output:{status:"waiting"},reference:null})}]];
     history.records=history.messages.filter((m:any)=>m.role!=="tool").map((m:any)=>({id:m.id,runId:r.input.runId,status:"complete",usage:null,results:[],tools:{}}));
   value=history.run; break;
 }
 const latestUser = r.input.messages?.findLast((message: any) => message.role === "user");
 const splitting = /请检查全书分章结构|Check the book’s chapter structure/.test(JSON.stringify(latestUser?.content ?? ""));
 const id = r.workspaceContext?.chapterId; const analyzing = r.workspaceContext?.action === "analyze"; history.session.configuration = r.configuration; history.session.sequence++; serial++; const runId = r.input.runId; const versionId = `version-${serial}`; if (analyzing) { const segments = makeSegments(id); versions.set(versionId, segments); const old = states.get(id); if (!old) states.set(id, { versionId, revision: 1, humanRevision: 0 }); else { const candidateId = `candidate-${serial}`; candidates.set(candidateId, { id: candidateId, chapterId: id, versionId, baseVersionId: old.versionId, baseRevision: old.revision, status: "pending", stale: false, differences: [{ id: "change", range: binding(id), current: versions.get(old.versionId), suggested: segments, conflict: old.humanRevision > 0 }] }); } }
 if(splitting) splitProposal={id:"split-candidate",projectId:analysisProject.id,runId,baseRevision:analysisProject.revision,status:"pending",stale:false,content:{chapters:analysisProject.chapters.map((c,i)=>i===0?{...c,title:"第一章 校正标题"}:c),volumes:analysisProject.volumes,rules:analysisProject.rules,corrections:[],issues:[],addedLines:[],removedLines:[]}};
 history.contexts ??= {}; if(r.workspaceContext) history.contexts[runId]=r.workspaceContext;
 history.run = { workspaceContext: r.workspaceContext ?? null, id: runId, sessionId: r.input.threadId, configuration: r.configuration, status: "succeeded", error: null, retryOf: null, budget: history.session.budget, baseRevision: analysisProject.revision };
 const replyId = `reply-${serial}`;
 const results = analyzing ? [{ kind: "chapter_analysis", id: versionId, summary: "待审阅初稿" }]
  : splitting ? [{kind:"chapter_split_proposal",id:"split-candidate",summary:"分章候选"}] : [];
 if (!analyzing && fixtureParams.has("batchFromAssistant")) {
   const fixture = (window as any).fixture;
   fixture.listeningBatchId = runId;
   fixture.notifyListeningBatch(runId);
   results.push({ kind: "listening_batch", id: runId, summary: "连续收听 3 章" });
 }
 history.messages.push({ id: replyId, role: "assistant", content: analyzing ? "合成章节初稿已保存，等待人工审阅。" : splitting ? "已生成分章候选，等待审阅。" : "这是解释建议，没有修改已保存分析。" });
 if (fixtureParams.has("longAssistantReply") && r.workspaceContext?.action === "auto" && !splitting) {
   history.messages.at(-1).content = Array.from({ length: 32 }, (_, index) =>
     `Reading sample ${index + 1}`,
   ).join("\n\n");
 }
 history.runs.push(history.run);
 history.records.push({ id: replyId, role:"assistant", subagents:[], runId, forkable: r.workspaceContext?.action === "auto" && !r.workspaceContext.selection, status: "complete", usage: { inputTokens: 100, outputTokens: 50, cachedInputTokens: null }, results, tools: {} });
 if (fixtureParams.has("subagentControls")) {
   history.run.status = "running";
   if (fixtureParams.has("olderChild")) history.before = 10;
   history.run.startedAtSeconds = Math.floor(Date.now() / 1000) - 7;
   const record = history.records.at(-1);
   record.role = "assistant";
   record.status = "streaming";
   record.subagents = [{id:"child-1",agent:"child",parent:null,
     title:"第二章分析",state:"running",timing:{startedAtMs:String(Date.now()-5000),completedAtMs:null},entries:[{type:"text",text:"正在阅读第二章。"}]}];
   const failedId = "failed-read";
   const options = Array.from({ length: 18 }, (_, index) => ({
     id: `read-${index}`, type: "function", function: {
       name: "read_context", arguments: JSON.stringify({line: index}),
     },
   }));
   const reply = history.messages.at(-1);
   if (fixtureParams.has("compactActivityReply")) {
     reply.content = "## 阅读摘要\n\n- 已查看原文\n\n| 原文 | 归属 |\n| --- | --- |\n| " + "Transcript".repeat(60) + " | 阿岚 |";
   }
   history.messages.pop();
   history.messages.push(
     {id:replyId,role:"reasoning",content:"先检查原文。"},
     {id:replyId,role:"assistant",toolCalls:options.slice(0,2)},
     reply,
     {id:replyId,role:"assistant",toolCalls:[{id:"child-1",type:"function",
       function:{name:"task",arguments:'{"description":"第二章分析"}'}}]},
     {id:replyId,role:"assistant",toolCalls:[...options.slice(2),{id:failedId,type:"function",
       function:{name:"compare_rules",arguments:'{"id":"chapter"}'}}]},
     {id:replyId,role:"assistant",content:""},
     {id:"child-1:reply",role:"assistant",subagentRunId:"child-1",content:"正在阅读第二章。"},
     {id:`${replyId}:tool:child-1`,role:"tool",toolCallId:"child-1",content:JSON.stringify({ status:"running", timing:record.subagents[0].timing })},
     ...options.map((tool) => ({id:`${replyId}:tool:${tool.id}`,role:"tool",toolCallId:tool.id,content: tool.id === "read-17"
       ? JSON.stringify({output: Array.from({length: 60}, (_, i) => `Excerpt ${i + 1}`)})
       : '{"output":{"lines":2}}'})),
     {id:`${replyId}:tool:${failedId}`,role:"tool",toolCallId:failedId,content:"PRIVATE_PROVIDER_RESPONSE",error:"tool_failed"},
   );
   history.declarations = [{type:"SUBAGENT_STARTED",subagentRunId:"child-1",parentToolCallId:"child-1",parentMessageId:replyId,name:"第二章分析"}];
   if (fixtureParams.has("sessionWork")) {
     history.plan=Array.from({length:22},(_,i)=>({id:String(i),text:`核对章节 ${i+1}`,status:i<18?"done":i===18?"active":"pending"}));
     record.subagents[0].plan=[{id:"verify",text:"确认第二章归属",status:"active"}];
     const segments=makeSegments("chapter-1");
     versions.set("child-version",segments);
     states.set("chapter-1",{versionId:"child-version",revision:1,humanRevision:0});
     record.subagents[0].results=[{kind:"chapter_analysis",id:"child-version",summary:"第二章归属结果"}];
   }
   if (fixtureParams.has("parallelChildren")) {
     for (const [id, parent, title, content] of [
       ["child-2", null, "第三章分析", "第三章有两名说话人。"],
       ["nested-child", "child-1", "核对引语", "引语出现在第二段。"],
     ]) {
       const task = {id,parent,title,state:"running",timing:{startedAtMs:String(Date.now()-1500),completedAtMs:null}};
       record.subagents.push(task);
       const parentMessageId = parent ? parent + ":reply" : replyId;
       history.declarations.push({type:"SUBAGENT_STARTED",subagentRunId:id,parentToolCallId:id,parentMessageId,name:title});
       history.messages.push({id:parentMessageId, role:"assistant", ...(parent && {subagentRunId:parent}),
         toolCalls:[{id,type:"function",function:{name:"task",arguments:JSON.stringify({description:title})}}]},
         {id:id+":reply",role:"assistant",subagentRunId:id,content},
         {id:parentMessageId+":tool:"+id,role:"tool",toolCallId:id,...(parent && {subagentRunId:parent}),content:JSON.stringify({status:task.state,timing:task.timing})});
     }
   }
 }
 if (fixtureParams.has("splitToolReview") && splitting) {
   const reference = results[0];
   const callId = `finish-splitting-${serial}`;
   const reply = history.messages.at(-1);
   reply.toolCalls = [{ id: callId, type: "function", function: { name: "finish_splitting", arguments: '{"plan":{"kind":"rules"}}' } }];
   history.messages.push({ id: `result-${serial}`, role: "tool", toolCallId: callId, content: JSON.stringify({ output: { proposal_id: reference.id }, reference }) });
   history.records.at(-1).results = [];
   history.records.at(-1).tools = { [callId]: reference };
 }
 if (fixtureParams.has("splitReplay") && splitting) {
   history.run.status = "running";
   const reply = history.messages.find((message: any) => message.id === replyId);
   history.messages.unshift({ id: "split-trigger", role: "user", content: "请检查全书分章结构。" });
   const record = history.records.find((message: any) => message.id === replyId);
   record.status = "streaming";
   const { toolCalls, ...text } = reply;
   history.messages.splice(history.messages.indexOf(reply), 1,
     { id:replyId, role:"reasoning", content:"先核对标题规则。" },
     text,
     { id:replyId, role:"assistant", toolCalls },
     { id:replyId, role:"assistant", content:"" },
   );
 }
 if((window as any).fixture.resumeReplyPending){(window as any).fixture.resumeReplyPending=false;throw new Error("synthetic resume reply lost")}
 value = history.run; break; }
 case "agent_subscribe": {
   agentChannels.set(a.sessionId, a.channel);
   (window as any).fixture.resetAgent=()=>a.channel.onmessage({type:"reset",cursor:0});
   const history = structuredClone(sessions.get(a.sessionId));
   if (fixtureParams.has("castingProgress") && history.castingProgress[history.run?.id]) {
     window.fixture.finishCasting = () => {
       const live = sessions.get(a.sessionId);
       live.castingProgress[live.run.id] = { total: 3, finished: 3, failed: 1 };
       live.session.sequence++;
       live.run.status = "succeeded";
       live.records.find((record: any) => record.id === "scenario-result").results = [
         { kind: "casting_suggestion", id: "cast-suggestion", summary: "已保存选角建议" },
       ];
       a.channel.onmessage({
         type: "events", cursor: live.session.sequence, restore: false, page: structuredClone(live),
         events: [
           { type: "RUN_FINISHED", threadId: a.sessionId, runId: live.run.id, outcome: { type: "success" } },
         ],
       });
     };
   }
   if(history.nativeEvents){a.channel.onmessage({type:"events",cursor:history.session.sequence,restore:true,page:history,events:history.nativeEvents});value=null;break;}
   const replayId = history.run?.id ?? `history:${a.sessionId}`;
   const events: any[] = [{type:"RUN_STARTED",threadId:a.sessionId,runId:replayId}];
   if (fixtureParams.has("subagentControls") && history.declarations?.length && history.run?.id !== followups.get(a.sessionId)?.lastStarted) {
     const reply = history.records.at(-1);
     const updateActivity = (append: (page: any) => void) => {
       const live = sessions.get(a.sessionId);
       append(live);
       live.session.sequence++;
       a.channel.onmessage({ type:"events", cursor:live.session.sequence, restore:false, page:structuredClone(live),
         events:[{type:"MESSAGES_SNAPSHOT",messages:live.messages}] });
     };
     window.fixture.appendChildText = (id: string, text: string) =>
       updateActivity(live => live.messages.push({id:id+":reply",role:"assistant",subagentRunId:id,content:text}));
     window.fixture.appendActivityReply = (text: string) => {
       updateActivity(live => live.messages.push({id:reply.id,role:"assistant",content:text}));
     };
     const terminal = {type:"RUN_FINISHED",threadId:a.sessionId,runId:history.run.id,outcome:{type:"success"}};
     if (fixtureParams.has("sessionWork")) window.fixture.advanceQueued = async () => {
       const live=sessions.get(a.sessionId), queue=followups.get(a.sessionId);
       if (live.run.status !== "succeeded" || !queue.items.length) throw Error("queue not ready");
       const item=queue.items.shift(); queue.lastStarted=item.id; queue.revision++;
       live.run={...live.run,id:item.id,status:"succeeded",workspaceContext:item.workspaceContext};
       live.runs.push(live.run); live.contexts[item.id]=item.workspaceContext;
       for (const [role,content] of [["user",item.text],["assistant","已处理排队消息。"]]) {
         const id=item.id+role;
         live.messages.push({role,content,id});
         live.records.push({id,role,status:"complete",runId:item.id,tools:{},subagents:[],results:[]});
       }
       live.session.sequence++;
       await (await import("@tauri-apps/api/event")).emit("message-queue-changed",{session:a.sessionId});
     };
     window.fixture.settleActivity = () => {
       const live = sessions.get(a.sessionId);
       const record = live.records.at(-1);
       live.run.status = "succeeded";
       live.run.elapsedSeconds = 607;
       record.status = "complete";
       if (!fixtureParams.has("staleChildState")) record.subagents[0].state = "completed";
       const receipt = live.messages.find((m: any) => m.role === "tool" && m.toolCallId === "child-1");
       receipt.content = JSON.stringify({status:"completed"});
       const finishedChild = {type:"SUBAGENT_FINISHED",subagentRunId:"child-1"};
       live.declarations.push(finishedChild);
       live.session.sequence++;
       a.channel.onmessage({type:"events",cursor:live.session.sequence,restore:false,page:structuredClone(live),
         events:[finishedChild,{type:"TOOL_CALL_RESULT",messageId:receipt.id,toolCallId:"child-1",content:receipt.content},
           {type:"MESSAGES_SNAPSHOT",messages:live.messages},terminal]});
     };
     window.fixture.startActivityTool = (id: string, name: string, args: object) =>
       updateActivity(live => live.messages.push({id:reply.id,role:"assistant",
         toolCalls:[{id,type:"function",function:{name,arguments:JSON.stringify(args)}}]}));
     window.fixture.finishActivityTool = (id: string) =>
       updateActivity(live => live.messages.push({id:`${reply.id}:tool:${id}`,role:"tool",toolCallId:id,content:"{}"}));
     window.fixture.appendActivityStep = (reasoning?: string) => updateActivity(live => {
       if (reasoning) live.messages.push({id:reply.id,role:"reasoning",content:reasoning});
       const id = `phase-read-${live.session.sequence}`;
       live.messages.push({id:reply.id,role:"assistant",toolCalls:[{id,type:"function",function:{name:"read_source",arguments:"{}"}}]},
         {id:`${reply.id}:tool:${id}`,role:"tool",toolCallId:id,content:"{}"});
     });
     events.push(
       {type:"TEXT_MESSAGE_START",messageId:reply.id,role:"assistant"},
       {type:"TEXT_MESSAGE_END",messageId:reply.id},
       {type:"TOOL_CALL_START",toolCallId:"child-1",toolCallName:"task",parentMessageId:reply.id},
       {type:"TOOL_CALL_ARGS",toolCallId:"child-1",delta:JSON.stringify({description:"第二章分析"})},
       {type:"TOOL_CALL_END",toolCallId:"child-1"},
       ...history.declarations,
       {type:"MESSAGES_SNAPSHOT",messages:history.messages},
     );
     if (history.run.status === "succeeded") events.push(terminal);
     a.channel.onmessage({type:"events",cursor:history.session.sequence,restore:true,page:history,events});
     value = null; break;
   }

   if (fixtureParams.has("splitReplay") && history.run?.id === splitProposal?.runId) {
     const live = sessions.get(a.sessionId);
     const reply = history.records.at(-1);
     const boundary = [
       ...events,
       { type:"TEXT_MESSAGE_START", messageId:reply.id, role:"assistant" },
       { type:"TEXT_MESSAGE_END", messageId:reply.id },
     ];
     const terminal = { type:"RUN_FINISHED", threadId:a.sessionId, runId:history.run.id, outcome:{type:"success"} };
     const send = (restore: boolean, page: any, events: any[] = [], finished = false) =>
       a.channel.onmessage({ type:"events", cursor:page.session.sequence, restore, page, events:[
         ...events,
         { type:"MESSAGES_SNAPSHOT", messages:page.messages },
         ...(finished ? [terminal] : []),
       ] });
     if (history.run.status === "succeeded") {
       send(true, history, boundary, true);
     } else {
       const user = history.messages.find((message: any) => message.role === "user");
       send(true, { ...history, messages:[user, {id:reply.id,role:"assistant",content:""}] }, boundary);
       window.fixture.advanceSplit = () => {
         live.session.sequence++;
         const partial = structuredClone(live);
         partial.messages = partial.messages.filter((message: any) => message.role !== "tool");
         send(false, partial);
       };
       window.fixture.completeSplit = () => {
         live.session.sequence++;
         live.run.status = "succeeded";
         live.records.find((record: any) => record.id === reply.id).status = "complete";
         send(false, structuredClone(live), [], true);
       };
     }
     return { handled:true, value:null };
   }
   if(history.messages.some((m:any)=>m.id==="parent")) events.push({type:"TEXT_MESSAGE_START",messageId:"parent",role:"assistant"},{type:"TEXT_MESSAGE_CONTENT",messageId:"parent",delta:history.messages.find((m:any)=>m.id==="parent")?.content||""},{type:"TEXT_MESSAGE_END",messageId:"parent"});
   for(const message of history.messages) for(const call of message.toolCalls??[]) {
     events.push({type:"TOOL_CALL_START",toolCallId:call.id,toolCallName:call.function.name,parentMessageId:message.id},
       {type:"TOOL_CALL_ARGS",toolCallId:call.id,delta:call.function.arguments},{type:"TOOL_CALL_END",toolCallId:call.id});
     const result=history.messages.find((m:any)=>m.role==="tool"&&m.toolCallId===call.id);
     if(result)events.push({type:"TOOL_CALL_RESULT",toolCallId:call.id,messageId:result.id,content:result.content});
   }
   events.push({type:"MESSAGES_SNAPSHOT",messages:history.messages});
   if(history.run && !["queued","running","cancelling"].includes(history.run.status)) events.push({type:"RUN_FINISHED",threadId:a.sessionId,runId:history.run.id,outcome:history.interrupts.length?{type:"interrupt",interrupts:history.interrupts}:{type:"success"}});
   if (!history.run) events.push({type:"RUN_FINISHED",threadId:a.sessionId,runId:replayId,outcome:{type:"success"}});
   a.channel.onmessage({type:"events",cursor:history.session.sequence,restore:true,page:history,events});
   value = null; break;
 }
 case "agent_cancel": {
   if((window as any).fixture.delayStopFailure){(window as any).fixture.delayStopFailure=false;value=new Promise((_,reject)=>{(window as any).fixture.rejectStop=()=>reject("storage_failed")});break;}
   const history = [...sessions.values()].find(h=>h.run?.id === a.runId);
   history.run.status="cancelling"; history.session.sequence++;
   agentChannels.get(history.session.id)?.onmessage({type:"events",cursor:history.session.sequence,restore:false,page:history,events:[]});
   (window as any).fixture.completeAgentCancel=()=>{
     history.run.status="cancelled"; history.session.sequence++;
     agentChannels.get(history.session.id)?.onmessage({type:"events",cursor:history.session.sequence,restore:false,page:history,events:[{type:"RUN_FINISHED",threadId:history.session.id,runId:history.run.id,outcome:{type:"cancelled"}}]});
   };value=history.run;break;
 }
 case "agent_acknowledge": case "agent_unsubscribe": value = null; break;
 case "chapter_analysis_edit": {
  const edit = a.edit;
  if (edit.type === "assign_group") {
   if (manualReceipts.has(a.commandId)) { value = manualReceipts.get(a.commandId); break; }
   const state = states.get(a.chapterId);
   if (state?.revision !== a.expectedRevision) throw "analysis_conflict";
   const original = versions.get(state.versionId);
   const group = edit.target.type === "existing"
     ? original.find((segment: any) => segment.attribution.group?.id === edit.target.id)?.attribution.group
     : {id:`group-${++serial}`, name:edit.target.name, anchor:edit.target.anchor};
   if (!group || edit.ids.some((id: string) => !original.some((row: any) => row.id === id && row.kind === "speech"))) throw "analysis_conflict";
   const versionId = `version-${++serial}`;
   versions.set(versionId, original.map((row: any) => edit.ids.includes(row.id) ? {
    ...row, attribution:{state:"group", group, mode:edit.mode}, review:"confirmed",
   } : row));
   states.set(a.chapterId, {versionId, revision:state.revision + 1, humanRevision:state.humanRevision + 1, previous:original});
   value = {version:1, projectId:analysisProject.id, revision:state.revision + 1, resultId:versionId};
   manualReceipts.set(a.commandId, value);
   if (window.fixture.loseManualReply) {
    window.fixture.loseManualReply = false;
    throw new Error("group attribution reply lost");
   }
   break;
  }
  if (edit.type === "assign_range" || edit.type === "fill_narrator") {
   if (manualReceipts.has(a.commandId)) { value = manualReceipts.get(a.commandId); break; }
   const state = states.get(a.chapterId);
   const source = binding(a.chapterId);
   if ((state?.revision ?? 0) !== a.expectedRevision) throw "conflict";
   const gap = (range: {start:number;end:number}) => ({ id: `segment-${++serial}`, range, kind: "unassigned", attribution: { state: "unassigned" }, review: "unreviewed", evidence: [], reason: "" });
   const original = state ? versions.get(state.versionId) : [gap({ start: source.start, end: source.end })];
   const narrator = { state: "narrator" };
   const confirmed = (range: {start:number;end:number}, kind: string, attribution: any) => ({ id: `segment-${++serial}`, range, kind, attribution, review: "confirmed", evidence: [{ range, reason: "人工归属" }], reason: "人工归属" });
   let updated;
   if (edit.type === "fill_narrator") {
    updated = original.map((segment: any) => segment.kind === "unassigned" ? confirmed(segment.range, "narration", narrator) : segment);
   } else {
    let attribution: any = narrator;
    if (edit.speaker.type !== "narrator") {
     let id = edit.speaker.character_id;
     if (edit.speaker.type === "new") {
      id = `character-${++serial}`;
      characters.push({ id, projectId: analysisProject.id, displayName: edit.speaker.name, status: "confirmed", revision: 1, origin: source, evidence: [{ range: edit.range, reason: "人工归属" }] });
     }
     attribution = { state: "resolved", character_id: id };
    }
    const { start, end } = edit.range;
    updated = original.flatMap((segment: any) => {
     if (segment.range.end <= start || segment.range.start >= end) return [segment];
     const parts = [];
     if (segment.range.start < start) parts.push({ ...segment, id: `segment-${++serial}`, range: { start: segment.range.start, end: start } });
     if (segment.range.end > end) parts.push({ ...segment, id: `segment-${++serial}`, range: { start: end, end: segment.range.end } });
     return parts;
    });
    updated.push(confirmed(edit.range, edit.kind, attribution));
    updated.sort((left: any, right: any) => left.range.start - right.range.start);
   }
   const versionId = `version-${++serial}`;
   const revision = a.expectedRevision + 1;
   versions.set(versionId, updated);
   states.set(a.chapterId, { versionId, revision, humanRevision: (state?.humanRevision ?? 0) + 1, previous: original });
   value = { version: 1, projectId: analysisProject.id, revision, resultId: versionId };
   manualReceipts.set(a.commandId, value);
   if (window.fixture.loseManualReply) {
    window.fixture.loseManualReply = false;
    throw new Error("manual attribution reply lost");
   }
   break;
  }
  if ((window as any).fixture.failAnalysisSave) throw "analysis_write_failed"; const state = states.get(a.chapterId); if ((window as any).fixture.forceConflict) { (window as any).fixture.forceConflict = false; state.revision++; throw "conflict"; } if (state.revision !== a.expectedRevision) throw "analysis_conflict"; const current = structuredClone(versions.get(state.versionId)); const nextId = `version-${++serial}`; if (a.edit.type === "undo") { versions.set(nextId, state.previous); state.previous = null; } else if (a.edit.type === "replace") { const kept = current.filter((s: any) => s.range.end <= a.edit.range.start || s.range.start >= a.edit.range.end); state.previous = structuredClone(current); versions.set(nextId, [...kept, ...a.edit.segments.map((s: any) => ({...s,id:`segment-${++serial}`,review:"confirmed"}))].sort((x,y)=>x.range.start-y.range.start)); } else { const s = current.find((s: any) => s.id === a.edit.id); s.kind = a.edit.kind; s.attribution = a.edit.attribution; s.review = a.edit.confirm ? "confirmed" : s.review; state.previous = structuredClone(versions.get(state.versionId)); versions.set(nextId, current); } state.versionId = nextId; state.revision++; state.humanRevision++; value = { version: 1, projectId: "fixture-project", revision: state.revision, resultId: nextId }; break; }
 case "chapter_analysis_versions": value = {versions: [...versions.entries()].reverse().map(([id, segments], index) => {const chapter = chapters.find(c => c.start === segments[0]?.range.start)!;return {id,chapterId:chapter.id,source:binding(chapter.id),createdAt:String(1700000000 + versions.size - index),segmentCount:segments.length};}),next:null}; break;
 case "chapter_analysis_character_aliases": value=aliases.get(a.characterId) ?? [];break;
 case "chapter_analysis_character_usage": if ((window as any).fixture.failCharacterUsage) throw "read_failed"; value = [...states.entries()].flatMap(([chapterId,state])=>{const found=versions.get(state.versionId).filter((s:any)=>s.attribution.character_id===a.characterId);return found.length ? [{chapterId,versionId:state.versionId,segmentIds:found.map((s:any)=>s.id),ranges:found.map((s:any)=>s.range)}] : [];}); break;
 case "chapter_analysis_character_edit": { const fixture = (window as any).fixture; if (characterReceipts.has(a.commandId)) { value = characterReceipts.get(a.commandId); break; } if (fixture.conflictCharacter) throw "conflict"; const c = characters.find(c => c.id === a.characterId)!; if (a.edit.type === "confirm") c.status = "confirmed"; if (a.edit.type === "rename") c.displayName = a.edit.name; if(a.edit.type === "alias") aliases.set(c.id,[...(aliases.get(c.id)??[]),{id:`alias-${++serial}`,name:a.edit.name,source:binding(a.edit.chapter_id),evidence:a.edit.evidence}]); c.revision++; value = { version: 1, projectId: "fixture-project", revision: c.revision, resultId: c.id }; characterReceipts.set(a.commandId, structuredClone(value)); fixture.characterWrites = (fixture.characterWrites ?? 0) + 1; if (fixture.failCharacterReadAfterWrite) fixture.failCharacterUsage = true; if (fixture.loseCharacterReply) { fixture.loseCharacterReply = false; throw new Error("character reply lost"); } break; }
 case "chapter_analysis_candidate": if(!candidates.has(a.candidateId)) throw "not_found"; value = candidates.get(a.candidateId); break;
 case "chapter_analysis_candidate_process": { if ((window as any).fixture.failCandidateSave) throw new Error('lost response'); const c = candidates.get(a.candidateId); const state=states.get(c.chapterId); if(state.revision!==a.expectedRevision) throw "analysis_conflict"; c.status = a.selected === null ? "discarded" : "applied"; if(a.selected?.length) {state.previous=structuredClone(versions.get(state.versionId));state.versionId=c.versionId;state.revision++;state.humanRevision++;} value = { version: 1, projectId: "fixture-project", revision: a.expectedRevision, resultId: c.versionId }; break; }
 case "llm_update_connection": { value=analysisMock("llm_snapshot",{}).value; value.connections[0].models=a.change.models; value.connections[0].revision=2; break; }
 case "llm_snapshot": value = { connections: [{ id: "test", name: "合成测试", revision: 1, protocol: "openai", endpoint: "https://example.invalid", hasKey: false, probes: [], models: [{ id: "model", modelId: fixtureParams.has("unknown-reasoning")?"unknown-model":"zcode/GLM-5.3-Flash", name: "合成模型", contextWindow: 8192, maxOutputTokens: null, reasoning:"lowest" }] }], defaultModel: fixtureParams.has("no-default") ? prefs.defaultModel ?? null : { connectionId: "test", modelId: "model" }, cleanupRequired: false,reasoningCatalog:[{protocol:"openai",modelId:"zcode/GLM-5.3-Flash",choices:["low","high","max"]}] };
   if(memoryTest) {
     const connection=value.connections[0];
     connection.models.push({...connection.models[0],id:"second",name:"第二模型"});
     if(fixtureParams.has("revised")) connection.revision=2;
     if(fixtureParams.has("removed")) connection.models.pop();
   }
   break;
 case "voice_binding_suggestion": if(fixtureParams.has("failCastSuggestion")) throw "storage_failed"; value = castSuggestion; break;
 case "tts_comparison_history": {
   comparison = comparisons[a.offset] ?? null;
   value = [structuredClone(comparison), a.offset + 1 < comparisons.length]; break;
 }
 case "tts_comparison_create": {
   comparison = { id: a.request.id, vote: null, clips: (["a", "b"] as const).map((side) => ({
     side, ready: false, played: false, identity: null, rating: null,
   })) };
   comparisons.unshift(comparison);
   value = structuredClone(comparison); break;
 }
 case "tts_comparison_generate": {
   if (!comparison) throw "not_found";
   const retry = comparison.clips[0].ready;
   comparison.clips[0].ready = true;
   comparison.clips[1].ready = retry;
   value = structuredClone(comparison); break;
 }
 case "tts_comparison_audio": {
   const clip = comparison?.clips.find((clip) => clip.side === a.side);
   if (!clip?.ready) throw "not_found";
   value = `blind-fixture-${clip.side}`; break;
 }
 case "tts_comparison_played": {
   const clip = comparison?.id === a.comparisonId ? comparison.clips.find((clip) => clip.side === a.side) : null;
   if (!clip?.ready || a.audioId !== `blind-fixture-${clip.side}`) throw "not_found";
   clip.played = true;
   value = null; break;
 }
 case "tts_comparison_vote": {
   if (!comparison?.clips.every((clip) => clip.played)) throw "invalid_data";
   comparison.vote = a.vote;
   comparison.clips.forEach((clip, index) => {
     const candidate = castSuggestion.targets[0].voiceCandidates[index];
     clip.identity = { label: candidate.label, model: "Kokoro", voice: candidate.voice };
   });
   value = structuredClone(comparison); break;
 }
 case "tts_comparison_rate": {
   const clip = comparison?.clips.find((clip) => clip.side === a.side);
   if (!clip?.played) throw "not_found";
   clip.rating = a.rating;
   value = structuredClone(comparison); break;
 }
 case "casting_preview_audio": {
   if (fixtureParams.has("castingDuo") && a.runId === "cast-run" && a.previewId === "cast-preview-2") {
     value = fixtureParams.has("sharedRecording") ? "synthetic-casting-audio" : "synthetic-casting-audio-2";
     break;
   }
   if (a.runId !== "cast-run" || a.previewId !== "cast-preview") throw "not_found";
   value = "synthetic-casting-audio";
   break;
 }
 case "casting_adopt_design": {
   if (castingDesignReceipts.has(a.commandId)) { value = castingDesignReceipts.get(a.commandId); break; }
   if (a.runId !== "cast-run" || a.previewId !== "cast-preview") throw "not_found";
   const target = { kind: "narrator" };
   castBindings.push({ bindingId: "bound-design", target, revision: 1, voice: { kind: "library", id: "cast-designed" }, origin: { origin: "suggestion", runId: a.runId }, updatedAt: "", validity: "valid" });
   window.fixture.castBindings = castBindings;
   value = { voiceId: "cast-designed", binding: { Ok: { version: 1, projectId: a.projectId, revision: 1, resultId: null } } };
   castingDesignReceipts.set(a.commandId, value);
   if (fixtureParams.has("castingLostReply") && castingDesignReceipts.size === 1) throw new Error("lost casting adoption response");
   break;
 }
 case "voice_binding_profiles": value = castProfiles; break;
 case "voice_binding_adopt_binding": {
  if (fixtureParams.has("failCastAdopt")) throw "conflict";
  castBindings.push({ bindingId:`binding-${++serial}`, target:a.target, revision:1, voice:a.voice, origin:{origin:"suggestion", runId:"cast-run"}, updatedAt:"", validity:"valid" });
  (window as any).fixture.castBindings = castBindings;
  (window as any).fixture.castWrites = ((window as any).fixture.castWrites ?? 0) + 1;
  value = { version: 1, projectId: analysisProject.id, revision: analysisProject.revision, resultId: null };
  break;
 }
 default: return { handled: false };
 }
 return { handled: true, value: value instanceof Promise ? value : structuredClone(value) };
}
