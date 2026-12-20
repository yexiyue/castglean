"use strict";
const $ = id => document.getElementById(id);
const {roles, scripts, batch} = JSON.parse($("set").textContent);
const kind = "castglean_voice_preference";
const aliases = /^[\u4e00-\u9fffA-Za-z0-9_-]{1,24}$/;
const groups = [...new Set(roles.map(role => role.group))];
const samples = [...$("samples").children];
const labels = {again:"稍后复听", none:"都不合适"};
const stateKey = name => [kind, batch, name].join("/");
const current = () => roles[report.cursor];
const answer = () => report.answers[report.cursor];
const decided = a => a.choice !== "" && a.choice !== "again";
const count = r => r.answers.filter(decided).length;
const equalKeys = (item, keys) => !!item && typeof item==="object" && !Array.isArray(item)
  && Object.keys(item).length===keys.length && keys.every(key=>Object.hasOwn(item,key));
const clipIndex = [0, 3, 1, 2, -1];
let report, pendingRestore, player, sample = 0, reading = 0;
let storageBlocked = false;
function empty(name) {
  return {version:1,kind,batch,reviewer:name,cursor:0,answers:roles.map(()=>({choice:"",note:""}))};
}
function valid(r, name) {
  return equalKeys(r,["answers","batch","cursor","kind","reviewer","version"]) &&
    r.version===1 && r.kind===kind && r.batch===batch && r.reviewer===name &&
    Number.isInteger(r.cursor) && roles[r.cursor] &&
    Array.isArray(r.answers) && r.answers.length===roles.length && r.answers.every((a,i) =>
      equalKeys(a,["choice","note"]) && typeof a.note==="string" && a.note.length<=240 &&
      ["","again","none",...roles[i].voices.map(v=>v.label)].includes(a.choice));
}
function save() {
  try {
    if (storageBlocked) throw new Error();
    localStorage.setItem(stateKey(report.reviewer),JSON.stringify(report));
    $("save").textContent="已在本机保存";
    $("storage").hidden=true;
  } catch {
    $("save").textContent="";
    $("storage").hidden=false;
  }
}
function noteField(open) {
  $("note").hidden=!open;
  $("noteToggle").setAttribute("aria-expanded",String(open));
  $("noteToggle").textContent=open?"收起备注":answer().note?"查看备注":"添加备注";
}
function download() {
  const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:"application/json"}));
  const link=document.createElement("a");
  link.download="盲听-"+report.reviewer+"-"+batch.slice(0,8)+".json";
  link.href=url;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
function clearRestore() {
  pendingRestore=null;
  $("restore").hidden=true;
  $("summary").textContent="";
}
$("scope").textContent=groups.length+" 组 · "+roles.length+" 个音色 · "+
  roles.reduce((n,r)=>n+r.voices.length,0)+" 份候选";
$("start").onsubmit=event=>{
  event.preventDefault();
  const name=$("alias").value.trim();
  if (!aliases.test(name)) {
    $("invalid").textContent="请用 1 至 24 个中文、字母、数字、短横线或下划线。";
    $("alias").focus();
    return;
  }
  $("invalid").textContent="";
  $("notice").textContent="";
  storageBlocked=false;
  report=empty(name);
  try {
    const cached=localStorage.getItem(stateKey(name));
    if (cached!==null) {
      const saved=JSON.parse(cached);
      if (!valid(saved,name)) throw new Error();
      report=saved;
    }
  } catch { storageBlocked=true; }
  $("welcome").hidden=true;
  $("app").hidden=false;
  $("switch").textContent=name+" · 切换";
  sample=0;
  reading=0;
  $("match").checked=true;
  navigate(report.cursor);
};
$("switch").onclick=()=>{
  stop();
  clearRestore();
  report=null;
  $("note").value="";
  $("alias").value="";
  $("switch").textContent="";
  $("list").replaceChildren();
  $("notice").textContent="";
  $("storage").hidden=true;
  for (const {button,result} of items) {
    result.textContent="";
    button.removeAttribute("aria-current");
  }
  for (const {total} of sections) total.textContent="";
  for (const id of ["again","none"]) $(id).removeAttribute("aria-pressed");
  for (const id of ["status","count","pending","save"]) $(id).textContent="";
  $("progress").value=0;
  roles.forEach((role,i)=>{ $("jump").options[i].textContent=role.group+" · "+role.title; });
  $("app").hidden=true;
  $("welcome").hidden=false;
  $("alias").focus();
};
$("export").onclick=download;
$("import").onclick=()=>$("file").click();
$("file").onchange=async event=>{
  const file=event.target.files[0], session=report;
  event.target.value="";
  clearRestore();
  if (!file) return;
  try {
    if (file.size>65536) throw new Error();
    const next=JSON.parse(await file.text());
    if (session!==report) return;
    if (!valid(next,report.reviewer)) throw new Error();
    pendingRestore=next;
    $("summary").textContent="导入文件已选 "+count(next)+" 声，当前已选 "+count(report)+" 声。";
    $("notice").textContent="";
    $("restore").hidden=false;
    $("cancel").focus();
  } catch {
    if (session===report) $("notice").textContent="无法导入。请核对文件、代号和盲听批次，当前进度已保留。";
  }
};
$("cancel").onclick=()=>{ clearRestore(); $("import").focus(); };
$("replace").onclick=()=>{
  if (!pendingRestore) return;
  report=pendingRestore;
  storageBlocked=false;
  navigate(report.cursor);
};
$("noteToggle").onclick=()=>{
  noteField($("note").hidden);
  if (!$("note").hidden) $("note").focus();
};
$("note").oninput=()=>{ answer().note=$("note").value; clearRestore(); save(); };
function icon(name) {
  const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
  svg.setAttribute("aria-hidden","true");
  const use=document.createElementNS(svg.namespaceURI,"use");
  use.setAttribute("href","#"+name);
  svg.append(use);
  return svg;
}
const items=[], sections=[];
for (const group of groups) {
  const details=document.createElement("details");
  const summary=document.createElement("summary");
  const total=document.createElement("span");
  summary.append(group,total);
  details.append(summary);
  const indices=[];
  roles.forEach((role,i)=>{
    if (role.group!==group) return;
    indices.push(i);
    const button=document.createElement("button");
    const num=document.createElement("span");
    num.textContent=String(i+1).padStart(2,"0");
    const result=document.createElement("span");
    button.append(num,role.title,result);
    button.onclick=()=>navigate(i);
    details.append(button);
    items[i]={details,button,result};
    $("jump").add(new Option(group+" · "+role.title,String(i)));
  });
  sections.push({details,indices,total});
  $("directory").append(details);
}
function update() {
  const done=count(report), size=roles.length, all=done===size;
  $("count").textContent="已选 "+done+" / "+size;
  $("progress").max=size;
  $("progress").value=done;
  const again=report.answers.filter(a=>a.choice==="again").length;
  $("pending").textContent="复听 "+again;
  $("pending").disabled=again===0;
  $("position").textContent=current().group+"　"+(report.cursor+1)+" / "+size;
  $("jump").value=String(report.cursor);
  $("prev").disabled=report.cursor===0;
  $("next").textContent=all?"导出结果":report.cursor===size-1?"回到未选":"下一声";
  $("export").textContent=all?"导出结果":"导出进度";
  $("export").hidden=all;
  for (const {indices,total} of sections) {
    total.textContent=indices.filter(i=>decided(report.answers[i])).length+" / "+indices.length;
  }
  items.forEach(({button,result},i)=>{
    const value=report.answers[i].choice;
    result.textContent=value==="again"?"复听":value==="none"?"无":value;
    if (i===report.cursor) button.setAttribute("aria-current","step");
    else button.removeAttribute("aria-current");
    $("jump").options[i].textContent=roles[i].group+" · "+roles[i].title+(value?" · "+result.textContent:"");
  });
  const choice=answer().choice;
  for (const row of $("list").children) {
    const active=choice===row.dataset.label;
    const select=row.lastElementChild;
    select.setAttribute("aria-pressed",String(active));
    select.replaceChildren(...(active?[icon("tick"),"已选"]:["选 "+row.dataset.label]));
  }
  for (const id of Object.keys(labels)) $(id).setAttribute("aria-pressed",String(choice===id));
  $("status").textContent=all?"全部选完":choice?(labels[choice]||"已选 "+choice):"未选择";
}
function choose(value) {
  clearRestore();
  answer().choice=answer().choice===value?"":value;
  update();
  save();
}
$("again").onclick=()=>choose("again");
$("none").onclick=()=>choose("none");
function navigate(index) {
  if (!roles[index]) return;
  stop();
  clearRestore();
  $("notice").textContent="";
  report.cursor=index;
  $("role").textContent=current().title;
  $("target").textContent=current().profile;
  $("shortcuts").textContent="按 1–"+current().voices.length+" 试听，空格暂停或继续，← → 切换音色。";
  $("note").value=answer().note;
  noteField(!!answer().note);
  for (const {details} of sections) details.open=details===items[index].details;
  renderTakes();
  save();
  $("scroll").scrollTop=0;
  items[index].button.scrollIntoView({block:"nearest"});
  $("role").focus({preventScroll:true});
}
function nextMatch(test) {
  for (let k=1;k<=roles.length;k++) {
    const index=(report.cursor+k)%roles.length;
    if (test(report.answers[index])) { navigate(index); return; }
  }
}
$("pending").onclick=()=>nextMatch(a=>a.choice==="again");
$("jump").onchange=()=>navigate(Number($("jump").value));
$("prev").onclick=()=>navigate(report.cursor-1);
$("next").onclick=()=>{
  if (count(report)===roles.length) download();
  else if (report.cursor+1===roles.length) nextMatch(a=>!decided(a));
  else navigate(report.cursor+1);
};

function clip(index) {
  const key=clipIndex[sample];
  return current().voices[index].files[key<0?0:1+reading*scripts.length+key];
}
function paint() {
  const running=player && !player.audio.paused;
  const sequence=running && player.sequence;
  $("sequence").replaceChildren(icon(sequence?"pause":"play"),sequence?"暂停连播":
    player?.sequence && player.audio.paused?"继续连播":"依次播放");
  [...$("list").children].forEach((row,i)=>{
    const isCurrent=player?.index===i;
    const playing=isCurrent && running;
    const button=row.firstElementChild;
    button.setAttribute("aria-label",(playing?"暂停 ":"试听 ")+row.dataset.label);
    button.replaceChildren(icon(playing?"pause":"play"),row.dataset.label);
    row.toggleAttribute("data-active",isCurrent);
    if (!isCurrent) setTime(row,0,Number(row.dataset.duration));
  });
}
function stop() {
  const old=player;
  player=null;
  if (old) {
    old.audio.pause();
    old.audio.removeAttribute("src");
    old.audio.load();
  }
  paint();
}
function level() {
  if (player) player.audio.volume=$("match").checked?clip(player.index).volume:1;
}
function fail(active) {
  if (active!==player) return;
  stop();
  $("notice").textContent="无法播放。请完整解压盲听包，并保留页面旁的 audio 文件夹。";
}
function resume(active) {
  // WebKit rejects a pending play() when Pause arrives before media is ready.
  // Only the current play request may report a failure, even within one clip.
  const request=++active.request;
  active.audio.play().catch(()=>{
    if (request===active.request) fail(active);
  });
  paint();
}
function setTime(row,seconds,duration) {
  const ratio=Math.min(1,Math.max(0,seconds/duration));
  const seek=row.querySelector(".track input");
  seek.value=String(Math.round(ratio*1000));
  seek.setAttribute("aria-valuetext",seconds.toFixed(1)+" 秒，共 "+duration.toFixed(1)+" 秒");
  row.querySelector(".track span").style.width=(100*ratio)+"%";
}
function seekTo(index,ratio) {
  if (player?.index!==index) play(index);
  const active=player;
  active.seek=ratio;
  applySeek(active);
}
function applySeek(active) {
  if (active!==player || active.seek==null || !Number.isFinite(active.audio.duration)) return;
  active.audio.currentTime=active.seek*active.audio.duration;
  active.seek=null;
  setTime($("list").children[active.index],active.audio.currentTime,active.audio.duration);
}
function play(index, sequence=false) {
  if (!current().voices[index]) return;
  if (player?.index===index && (!sequence || player.sequence)) {
    if (player.audio.paused) resume(player);
    else { player.request++; player.audio.pause(); paint(); }
    return;
  }
  stop();
  $("notice").textContent="";
  const audio=new Audio(clip(index).src);
  const active={audio,index,sequence,request:0};
  player=active;
  level();
  const row=$("list").children[index];
  audio.onloadedmetadata=()=>applySeek(active);
  audio.ontimeupdate=()=>{
    if (active===player && Number.isFinite(audio.duration) && audio.duration>0)
      setTime(row,audio.currentTime,audio.duration);
  };
  audio.onended=()=>{
    if (active!==player) return;
    stop();
    if (sequence && index+1<current().voices.length) play(index+1,true);
  };
  audio.onplay=audio.onpause=()=>{if (active===player) paint();};
  audio.onerror=()=>fail(active);
  resume(active);
}
function renderTakes() {
  stop();
  samples.forEach((button,i)=>button.setAttribute("aria-pressed",String(i===sample)));
  $("lane").value=String(reading);
  $("lane").disabled=clipIndex[sample]<0;
  $("script").textContent=scripts[clipIndex[sample]]||current().reference;
  $("list").replaceChildren();
  current().voices.forEach((voice,i)=>{
    const row=document.createElement("div");
    row.className="take";
    row.dataset.label=voice.label;
    row.dataset.duration=String(clip(i).ms/1000);
    const listen=document.createElement("button");
    listen.onclick=()=>play(i);
    const track=document.createElement("div");
    track.className="track";
    const seek=document.createElement("input");
    seek.type="range";
    seek.min="0";
    seek.max="1000";
    seek.step="1";
    seek.value="0";
    seek.setAttribute("aria-label","定位 "+voice.label);
    seek.oninput=()=>seekTo(i,Number(seek.value)/1000);
    track.append(document.createElement("span"),seek);
    const time=document.createElement("time");
    time.textContent=(clip(i).ms/1000).toFixed(1)+" 秒";
    const select=document.createElement("button");
    select.className="outline";
    select.setAttribute("aria-label","选择 "+voice.label);
    select.onclick=()=>choose(voice.label);
    row.append(listen,track,time,select);
    $("list").append(row);
  });
  paint();
  update();
}
$("match").onchange=level;
$("sequence").onclick=()=>play(player?.sequence?player.index:0,true);
$("lane").onchange=()=>{ reading=Number($("lane").value); renderTakes(); };
samples.forEach((button,i)=>button.onclick=()=>{sample=i; renderTakes();});
document.addEventListener("keydown",event=>{
  if (!report || event.repeat || event.isComposing || event.ctrlKey || event.altKey || event.metaKey ||
      event.target.closest("input,textarea,select") || pendingRestore) return;
  if (/^[1-9]$/.test(event.key) && Number(event.key)<=current().voices.length) play(Number(event.key)-1);
  else if (event.key==="ArrowLeft") navigate(report.cursor-1);
  else if (event.key==="ArrowRight") navigate(report.cursor+1);
  else if (event.key===" " && player && !event.target.closest("button,summary")) play(player.index);
  else if (event.key==="Escape") stop();
  else return;
  event.preventDefault();
});
window.addEventListener("pagehide",stop);
