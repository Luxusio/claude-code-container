export const usageMarkup = `
<button id="usage" hidden popovertarget="quota" aria-controls="quota" title="계정별 잔여량">
<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3 4v16h18M8 16v-5m5 5V5m5 11V8"/></svg>
<span class="clip" id="remaining"></span></button>
<div id="quota" popover="auto" role="region" aria-label="계정별 잔여량"></div>`;

export const usageStyle = `
#usage{flex:none;max-width:60%;height:24px;padding:0 7px;color:#d7d7dc;gap:6px;font-variant-numeric:tabular-nums}
#usage svg{width:14px;height:14px;color:var(--muted)}
#usage:after{content:"";width:5px;height:5px;border:solid var(--muted);border-width:1px 1px 0 0;transform:translateY(1px) rotate(-45deg);flex:none}
#usage:has(+ :popover-open):after{transform:translateY(-2px) rotate(135deg)}
#quota{position:fixed;inset:auto 8px 34px auto;margin:0;width:min(580px,100vw - 16px);max-height:calc(100dvh - 45px);padding:18px;overflow:auto;
 color:#e7e7e8;background:#242426;border:1px solid #424246;border-radius:12px;box-shadow:0 10px 34px #0006;font-size:13px}
#quota .window{grid-template-columns:minmax(0,1fr) minmax(50px,1fr) 55px}
#quota .window small{grid-column:1/-1}
#quota .quota section{margin-top:16px}
@media(max-width:630px){#usage{max-width:82%}footer:has(#usage:not([hidden])) .line{display:none}}
`;

export const usageScript = `
let usageRevision=0,usageTimer,resumeUsage;
document.addEventListener("visibilitychange",()=>{
 if(!document.hidden&&resumeUsage){const update=resumeUsage;resumeUsage=null;update()}
});
function setSessionUsage(provider){
 const revision=++usageRevision;
 clearTimeout(usageTimer);resumeUsage=null;
 const button=el("usage"),details=el("quota");
 if(details.matches(":popover-open"))details.hidePopover();
 details.replaceChildren();
 el("remaining").textContent="";
 button.title="계정별 잔여량";
 button.hidden=!provider;
 if(!provider)return;
 function show(summary){
  el("remaining").textContent=summary;
  button.title="계정별 잔여량 · "+summary;
 }
 show("잔여량 조회 중…");details.textContent="계정별 잔여량 조회 중…";
 async function update(){
  if(revision!==usageRevision)return;
  if(document.hidden){resumeUsage=update;return}
  try{
   const result=await rpc("usage",{provider});
   if(revision!==usageRevision)return;
   show(result.summary);
   details.innerHTML=result.html;
  }catch{
   if(revision!==usageRevision)return;
   show("잔여량 조회 실패");
   details.textContent="잔여량을 조회할 수 없습니다. 1분 후 다시 시도합니다.";
  }
  usageTimer=setTimeout(update,60000);
 }
 update();
}
`;
