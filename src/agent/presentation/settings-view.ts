export const settingsStyle = `
#preferences{overflow:auto;padding:28px clamp(18px,4vw,64px)}
#preferences>div{max-width:650px}
#preferences h2{margin:4px 0 7px}
#preferences p{color:var(--muted);line-height:1.6;margin-bottom:18px}
#preferences label,#diff>div{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 0;border-bottom:1px solid #ffffff12}
#preferences input[type=number],#preferences select{border:1px solid #ffffff24;color:inherit;background:#262627;font:inherit;border-radius:6px;padding:6px 8px;width:128px}
#preferences input[type=checkbox]{width:17px;height:17px;accent-color:#bbb}
#preferences .line{margin:20px 0;flex-wrap:wrap}
#changes{margin-top:24px}#changes b{font-weight:500}
#settingsMessage{color:var(--yellow)}
`;

export const settingsMarkup = `
<div id="preferences" hidden><div>
<h2>기본 설정</h2>
<p>이 컴퓨터에서 사용하는 CCC 설정입니다. 기본 도구는 새 세션부터 적용됩니다.</p>
<label>기본 도구<select id="tool"><option value="claude">Claude</option><option value="codex">Codex</option><option value="agy">Antigravity</option><option value="opencode">OpenCode</option></select></label>
<label>Inbox에서 확인한 알림도 표시<input id="includeRead" type="checkbox"></label>
<label>알림 갱신 주기 (초)<input id="seconds" type="number" min="3" max="300" required></label>
<label>잔여 사용량 경고 기준 (%)<input id="warning" type="number" min="0" max="100" required></label>
<div class="line"><button id="review" class="primary">변경 검토</button>
<button id="upload" class="resolve">파일 가져오기</button>
<input id="file" type="file" accept=".json,application/json" hidden>
<button id="download" class="resolve">파일 내보내기</button></div>
<p>내보낸 JSON 파일에는 저장된 네 가지 설정만 포함됩니다.</p>
<section id="changes" hidden><h2>변경 내용</h2><div id="diff"></div>
<div class="line"><button id="apply" class="primary">적용</button><button id="discard">취소</button></div></section>
<p id="settingsMessage" role="status"></p>
</div></div>`;

export const settingsScript = `
let preview, saved;
const controls=["tool","includeRead","seconds","warning","review","upload","download","apply","discard"];
function busy(value){for(const id of controls)el(id).disabled=value}
function resetReview(message=""){
 if(preview&&el("preferences").scrollTop)el("preferences").scrollTop=0;
 preview=null;el("changes").hidden=true;el("settingsMessage").textContent=message;
 if(message)el("settingsMessage").scrollIntoView({block:"nearest"})
}
function fill(value){
 el("tool").value=value.defaultTool;el("includeRead").checked=value.inbox.showRead;
 el("seconds").value=value.inbox.refreshSeconds;el("warning").value=value.usage.warningPercent
}
async function loadSettings(){
 busy(true);
 try{saved=await rpc("settings");fill(saved);resetReview()}
 catch{resetReview("설정을 읽을 수 없습니다. 설정을 다시 열어 주세요.")}
 finally{busy(!saved)}
}
el("settings").onclick=()=>{
 choose("","",true);
 if(!saved)loadSettings()
};
el("preferences").oninput=e=>{if(e.target!==el("file"))resetReview()};
el("discard").onclick=()=>{fill(saved);resetReview()};
el("download").onclick=async()=>{
 try{
  const current=await rpc("settings");
  const url=URL.createObjectURL(new Blob([JSON.stringify(current,null,2)],{type:"application/json"}));
  const a=document.createElement("a");a.href=url;a.download="ccc-settings.json";a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000)
 }catch{el("settingsMessage").textContent="내보내기에 실패했습니다. 연결을 확인하세요."}
};
async function review(candidate){
 resetReview();busy(true);
 try{
  preview=await rpc("previewSettings",{candidate});
  const {current:a,incoming:b}=preview;saved=a;fill(b);
  const diff=el("diff");diff.replaceChildren();
  function row(title,x,y){
   if(x===y)return;
   const line=add(diff,"div","");add(line,"span",title);add(line,"b",x+" → "+y)
  }
  const yes=v=>v?"표시":"숨김";
  row("기본 도구",a.defaultTool,b.defaultTool);
  row("확인한 알림",yes(a.inbox.showRead),yes(b.inbox.showRead));
  row("갱신 주기",a.inbox.refreshSeconds+"초",b.inbox.refreshSeconds+"초");
  row("잔여량 경고",a.usage.warningPercent+"%",b.usage.warningPercent+"%");
  if(diff.childElementCount){
   el("changes").hidden=false;el("changes").scrollIntoView({block:"nearest"})
  }
  else resetReview("저장된 설정과 같습니다.")
 }catch{resetReview("설정 형식이나 값이 올바르지 않습니다. 파일과 연결을 확인하세요.")}
 finally{busy(false)}
}
el("upload").onclick=()=>el("file").click();
el("file").onchange=async()=>{
 const file=el("file").files[0];if(!file)return;el("file").value="";resetReview();
 if(file.size>32768)return resetReview("32 KB 이하의 JSON 파일을 선택하세요.");
 busy(true);
 try{await review(JSON.parse(await file.text()))}
 catch{busy(false);resetReview("JSON 파일을 읽을 수 없습니다.")}
};
el("review").onclick=()=>{
 if(!el("seconds").reportValidity()||!el("warning").reportValidity())return;
 review({version:1,defaultTool:el("tool").value,inbox:{showRead:el("includeRead").checked,refreshSeconds:el("seconds").valueAsNumber},usage:{warningPercent:el("warning").valueAsNumber}})
};
el("apply").onclick=async()=>{
 if(!preview)return;
 busy(true);
 try{
  saved=await rpc("applySettings",{candidate:preview.incoming,expected:preview.current});
  showRead=saved.inbox.showRead;schedule(saved.inbox.refreshSeconds);fill(saved);resetReview("설정을 적용했습니다.");render()
 }catch{resetReview("설정이 바뀌었거나 저장을 확인할 수 없습니다. 변경 검토로 최신 값과 비교하세요.")}
 finally{busy(false)}
};
`;
