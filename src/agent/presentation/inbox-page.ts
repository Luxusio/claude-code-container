import { usageMarkup, usageScript, usageStyle } from "./usage-bar.js";
import { settingsMarkup, settingsScript, settingsStyle } from "./settings-view.js";
import { style } from "./inbox-style.js";

export function inboxPage(nonce: string, settings: {showRead: boolean; refreshSeconds: number}) {
    return `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>CCC · Inbox</title><style>${style}${settingsStyle}${usageStyle}</style>
<aside>
<div class="brand"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M20 7 12 2 3 7v10l9 5 8-5M20 12l-8-5-5 3v4l5 3 5-3"/></svg>CCC<small>Local</small></div>
<label id="filter"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg><input id="search" type="search" placeholder="프로젝트 · 세션 검색" aria-label="검색"><kbd>⌘ K</kbd></label>
<button id="inbox"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 13 7 4h10l4 9v7H3zM3 13h6l1 3h4l1-3h6"/></svg>Inbox<span id="count" class="count">0</span></button>
<div class="group">Projects<span id="total"></span></div><div id="tree"></div>
<div class="account-nav"><button id="settings">
<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="12" r="9.5"/><circle cx="12" cy="9" r="3"/><path d="M5.5 19a7 7 0 0 1 13 0"/></svg>
계정 및 설정<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 7h6m4 0h8M3 17h10m4 0h4"/><circle cx="11" cy="7" r="2.5"/><circle cx="15" cy="17" r="2.5"/></svg>
</button></div>
</aside>
<main><header><button id="drawer" aria-label="사이드바">☰</button><button id="back" aria-label="목록으로">←</button><button id="collapse" title="사이드바 접기" aria-label="사이드바 접기"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/></svg></button><strong id="page" class="clip">Inbox</strong><small id="scope" class="clip"></small>
<button id="reload" title="새로고침" aria-label="새로고침"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M20 10a8 8 0 1 0 0 5m0-11v6h-6"/></svg></button>
<nav id="sessionTools" aria-label="세션 도구" hidden>
<button id="openGit" aria-label="Git 변경" title="Git 변경"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M6 3v13m0-2c8 0 12-1 12-6"/><circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="5" r="2.5"/></svg></button>
<button id="files" aria-label="파일 탐색기" title="파일 탐색기"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M2 5h8l2 3h10v12H2z"/></svg></button>
<button id="editTab" aria-label="에디터" title="에디터"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="m4 17 13-13 3 3L7 20l-4 1zM13 20h8"/></svg></button>
<button id="openTerminal" aria-label="터미널" title="터미널"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="m6 9 3 3-3 3m6 0h5"/></svg></button>
<button id="layout" title="배치 초기화" aria-label="배치 초기화"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 15h18M15 4v11"/></svg></button>
</nav></header>
<div id="docks" hidden></div><div id="terminal" hidden></div><div id="git" hidden></div><div id="explorer" hidden></div><div id="editor" hidden></div>
<div id="content"><div id="queue"><nav class="tools"><button id="pending">미확인</button><button id="all">전체</button></nav><div id="rows"></div></div>
<div id="detail"><div id="thread"></div><div id="actions"></div></div></div>
${settingsMarkup}</main>
<footer><span class="line clip"><i class="dot"></i><span id="info" class="clip">연결 중</span></span><span id="status" class="clip" role="status"></span>${usageMarkup}</footer>
<script nonce="${nonce}">
const nodes=new Map(Array.from(document.querySelectorAll("[id]"),n=>[n.id,n]));
const el=id=>nodes.get(id)||document.getElementById(id);
let panels,opening;
const tools=[["openTerminal","terminal"],["openGit","git"],["files","explorer"],["editTab","editor"]];
function panelFocus(id){
 for(const [button,panel] of tools)press(el(button),panel===id);
}
function localTools(){
 return session==="@local" || !!session && data.tree.some(p=>p.key===project&&p.project===data.localRoot&&p.sessions.some(s=>s.id===session));
}
async function enablePanels(){
 if(panels||opening||!localTools())return;
 opening=true;
 const path=location.pathname+"/workbench";
 const link=document.createElement("link");link.rel="stylesheet";link.href=path+".css";
 const ready=new Promise((ok,fail)=>{link.onload=ok;link.onerror=fail});
 document.head.append(link);
 try{
  const [api]=await Promise.all([import(path+".js"),ready]);
  if(!localTools()){link.remove();return}
  el("docks").hidden=false;
  panels=api.mount(el("docks"),nodes,panelFocus,rpc);
  panels.notify();
 }catch{
  link.remove();el("docks").hidden=true;el("docks").after(el("content"));
  status("패널을 열지 못했습니다. 세션을 다시 선택해 주세요.");
 }finally{opening=false;render()}
}
el("layout").onclick=()=>panels?.reset();
el("collapse").onclick=()=>{
 const collapsed=document.body.classList.toggle("compact");
 const button=el("collapse");
 button.title=collapsed?"사이드바 펼치기":"사이드바 접기";
 button.setAttribute("aria-label",button.title)
};
for(const [button,id] of tools)el(button).onclick=()=>{if(localTools())panels?.open(id)};
const labels={input:"입력 필요",conflict:"충돌",limit:"한도 확인",completed:"작업 완료",failed:"실패",cancelled:"취소"};
const states={new:"미확인",read:"확인함",queued:"답변 대기열에 등록됨",closed:"세션 종료"};
const providers={claude:"Claude",codex:"Codex",antigravity:"Antigravity"};
const add=(parent,tag,text,cls="")=>{const n=document.createElement(tag);n.textContent=text;n.className=cls;parent.append(n);return n};
const press=(b,state)=>b.setAttribute("aria-pressed",String(state));
const status=t=>{el("status").textContent=t;el("status").title=t};
const short=path=>path.slice(Math.max(path.lastIndexOf("/"),path.lastIndexOf(String.fromCharCode(92)))+1)||path;
const label=n=>n.text||labels[n.kind];
const time=t=>new Date(t).toLocaleTimeString("ko-KR",{hour:"2-digit",minute:"2-digit",hour12:false});
let showRead=${settings.showRead},preferences=false,project="",session="",selected="",loading=false,active="",posting=false;
let revision=0;
let data={tree:[],rows:[],projects:0,unavailable:0};
const drafts=new Map(),results=new Map();
async function rpc(action,params={}) {
 const response=await fetch(location.pathname,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,...params})});
 if(!response.ok)throw Error();return response.json();
}
function sidebar(){
 const tree=el("tree");tree.replaceChildren();
 const q=el("search").value.trim().toLowerCase();
 el("count").textContent=data.rows.filter(n=>n.status==="new").length;
 const projects=[...data.tree];
 if(data.localRoot&&!projects.some(p=>p.project===data.localRoot))projects.unshift({project:data.localRoot,key:"@root",sessions:[]});
 el("total").textContent=projects.length;
 for(const p of projects){
  const children=new Map(),seen=new Set(),sessions=[];
  for(const s of p.sessions){
   if(!children.has(s.parent))children.set(s.parent,[]);
   children.get(s.parent).push(s)
  }
  function visit(s,depth){
   if(seen.has(s.id))return;seen.add(s.id);
   if((p.project+" "+s.provider+" "+s.id).toLowerCase().includes(q))sessions.push({...s,depth});
   for(const child of children.get(s.id)||[])visit(child,depth+1)
  }
  for(const s of children.get(undefined)||[])visit(s,0);
  for(const s of p.sessions)visit(s,0);
  const local=p.project===data.localRoot&&(p.project+" 로컬 작업").toLowerCase().includes(q);
  if(!local&&!sessions.length&&!p.project.toLowerCase().includes(q))continue;
  const b=add(tree,"button","","project");b.title=p.project;
  b.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="#cab47a" stroke-width="1.6"><path d="M2 6v13h20V7H11L9 4H2z"/></svg>';
  add(b,"span",short(p.project),"clip");add(b,"small",String(p.sessions.length),"count");
  press(b,project===p.key&&!session);b.onclick=()=>choose(p.key,"");
  if(local){
   const t=add(tree,"button","","session");t.id="localSession";t.title=p.project;
   add(t,"i","","dot open");t.append(el("openTerminal").firstElementChild.cloneNode(true));add(t,"span","로컬 작업");
   press(t,session==="@local");t.onclick=()=>choose(p.key,"@local");
  }
  for(const s of sessions){
   const t=add(tree,"button","","session");if(s.depth)t.style.paddingLeft=(24+12*s.depth)+"px";t.title=s.id+" · "+s.phase;
   add(t,"i","","dot "+s.phase);add(t,"i","","logo "+s.provider);add(t,"span",providers[s.provider]);add(t,"code",s.id.slice(0,7));
   press(t,project===p.key&&session===s.id);t.onclick=()=>choose(p.key,s.id);
  }
 }
}
function choose(key,id,settings=false){
 project=key;session=id;selected="";preferences=settings;
 if(id&&id!=="@local")showRead=true;
 document.body.classList.remove("menu","view");
 status("");render();
 if(localTools()){
  if(panels)panels.open("content");else enablePanels();
 }
}
let docked=false,usageScope;
function render(){
 const p=data.tree.find(t=>t.key===project);
 const agent=p?.sessions.find(s=>s.id===session);
 const local=session==="@local";
 const runtime=local?"local":agent?.provider;
 const scope=runtime?project+"/"+session+"/"+runtime:undefined;
 if(scope!==usageScope){usageScope=scope;setSessionUsage(runtime)}
 sidebar();press(el("inbox"),!preferences&&!project);press(el("settings"),preferences);
 const heading=preferences?"계정 및 설정":local?"로컬 작업":agent?providers[agent.provider]+" · "+session.slice(0,7):"Inbox";
 el("page").textContent=heading;document.title="CCC · "+heading;
 el("scope").textContent=preferences?"":local?"/  "+short(data.localRoot):p?"/  "+short(p.project):"/  모든 프로젝트";
 el("reload").hidden=preferences||local;
 el("preferences").hidden=!preferences;el("content").hidden=preferences;
 const enabled=localTools()&&!!panels;
 el("sessionTools").hidden=!enabled;
 if(docked!==enabled){
  docked=enabled;el("docks").hidden=!enabled;
  panels.setVisible(enabled);
  if(!enabled)el("docks").after(el("content"))
 }
 if(preferences)return;
 el("content").classList.toggle("local",local);
 if(local){
  if(active!=="@local"){
   active="@local";
   const thread=el("thread");thread.replaceChildren();el("actions").replaceChildren();
   const w=add(thread,"div","","welcome");
   w.append(el("files").firstElementChild.cloneNode(true));
   add(w,"h2",short(data.localRoot));
   add(w,"p","오른쪽 위에서 Git, 파일 또는 터미널을 열고 탭을 끌어 배치하세요.");
   add(w,"code",data.localRoot);
  }
  return
 }
 const all=data.rows.filter(n=>(!project||n.key===project)&&(!session||n.session===session));
 const pending=all.filter(n=>n.status==="new");
 const rows=showRead?all:pending;
 el("pending").textContent="미확인 "+pending.length;
 press(el("pending"),!showRead);press(el("all"),showRead);
 const current=rows.find(n=>n.id===selected)||rows[0];
 selected=current?.id||"";
 const list=el("rows");list.replaceChildren();
 if(!rows.length)add(list,"p",data.unavailable?"일부 프로젝트가 응답하지 않습니다.":"표시할 알림이 없습니다.","empty");
 for(const n of rows){
  const row=add(list,"button","","row");press(row,n===current);
  const stamp=add(row,"span","","stamp");
  add(stamp,"i","","dot "+(n.status==="new"?n.kind:""));add(stamp,"span",short(n.project),"clip");add(stamp,"time",time(n.at));
  add(row,"span",label(n),"title clip");add(row,"small",providers[n.provider]+" · "+n.session.slice(0,7)+" · "+states[n.status],"clip");
  row.onclick=()=>{selected=n.id;document.body.classList.add("view");render()};
 }
 const key=current?current.id+current.status:"empty"+data.projects;
 if(active===key)return;
 active=key;
 const thread=el("thread"),actions=el("actions");thread.replaceChildren();actions.replaceChildren();
 if(!current){
  const w=add(thread,"div","","welcome");w.append(el("inbox").querySelector("svg").cloneNode(true));
  add(w,"h2",data.projects?"알림을 기다리는 중":"첫 프로젝트 연결");
  add(w,"p",data.projects?"여기에서 작업 결과를 읽거나 세션의 질문에 답할 수 있습니다.":"작업 폴더에서 아래 명령을 실행한 다음 별도 터미널에서 세션을 열어 주세요.");
  if(!data.projects){add(w,"code","ccc agent serve");add(w,"code","ccc agent open claude")}return;
 }
 const n=current;
 const user=add(thread,"div","","user");add(user,"i","","logo "+n.provider);add(user,"b",providers[n.provider]);
 add(user,"code",n.session.slice(0,8));add(user,"time",new Date(n.at).toLocaleString("ko-KR"));
 add(thread,"small",short(n.project)+"  /  "+labels[n.kind]);
 if(n.text)add(thread,"p",n.text,"message");
 else{
  const result=add(thread,"p",results.get(n.id)||"결과를 불러오는 중…","message");
  if(!results.has(n.id))rpc("result",{key:n.key,id:n.session}).then(r=>{
    result.textContent=r.result||"결과 없음";results.set(n.id,result.textContent)
  }).catch(()=>{result.textContent="결과를 불러올 수 없습니다. 세션 연결을 확인하세요.";active=""});
 }
 if(n.status!=="new"){add(actions,"small",states[n.status]);return}
 const form=add(actions,"form","");let field;
 if(n.text){
  field=add(form,"textarea","");field.placeholder=providers[n.provider]+"에 답변 보내기…";field.maxLength=8192;
  field.value=drafts.get(n.id)||"";field.oninput=()=>drafts.set(n.id,field.value);
 }
 const line=add(form,"div","","line");
 const read=add(line,"button","확인","resolve");read.type="button";
 read.onclick=()=>{if(!field?.value||confirm("작성 중인 답변을 지우고 확인할까요?"))act("read")};
 if(field){
  add(line,"small","다음 메시지 조회 시 전달").id="hint";add(line,"button","답변 보내기 ↑","primary");
 }
 form.onsubmit=e=>{e.preventDefault();if(field?.value.trim())act("reply",field.value)};
 async function act(action,reply){
  if(posting)return;posting=true;revision++;
  form.querySelectorAll("button,textarea").forEach(t=>t.disabled=true);
  try{
   const response=await rpc(action,{key:n.key,id:n.id,reply});
   n.status=response.status;drafts.delete(n.id);active="";
   if(selected===n.id)document.body.classList.remove("view");
   status(reply?"답변 대기열에 등록됨":"확인했습니다.");render();
  }catch{status("처리 여부를 확인하지 못했습니다. 새로고침 후 확인하세요.");form.querySelectorAll("button,textarea").forEach(t=>t.disabled=false)}
  finally{posting=false}
 }
}
async function refresh() {
 if(loading||posting)return;loading=true;
 try{
  const before=revision;const snapshot=await rpc("list");if(posting||before!==revision)return;
  data=snapshot;
  el("info").textContent="Local  ·  프로젝트 "+(data.projects-data.unavailable)+"개 연결"+(data.unavailable?"  ·  응답 없음 "+data.unavailable:"");
  document.querySelector("footer i").className="dot "+(data.unavailable?"limit":"open");
  render()
 }catch{status("연결을 확인하세요.")}
 finally{loading=false}
}
el("search").oninput=sidebar;
el("inbox").onclick=()=>choose("","");
el("all").onclick=()=>{showRead=true;render()};el("pending").onclick=()=>{showRead=false;render()};
el("reload").onclick=refresh;
el("drawer").onclick=()=>document.body.classList.toggle("menu");
el("back").onclick=()=>document.body.classList.remove("view");
document.addEventListener("keydown",e=>{
 if(e.isComposing||e.target.closest("#terminal,#editor"))return;
 if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="k"){e.preventDefault();if(document.body.classList.contains("compact"))el("collapse").click();document.body.classList.add("menu");el("search").focus()}
 if(e.key==="Escape")document.body.classList.remove("menu");
});
document.querySelector("main").addEventListener("click",e=>{if(!e.target.closest("#drawer"))document.body.classList.remove("menu")});
let timer;
function schedule(seconds){
 clearInterval(timer);timer=setInterval(()=>{if(!document.hidden)refresh()},seconds*1000)
}
${usageScript}
${settingsScript}
render();refresh();schedule(${settings.refreshSeconds});

</script></html>`;
}
