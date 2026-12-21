export const style = `
*{box-sizing:border-box}
:root{color-scheme:dark;--border:#323234;--muted:#a2a2a7;--green:#7acda2;--yellow:#e6be61;--red:#ff9185}
body{margin:0;display:grid;grid-template-columns:242px minmax(0,1fr);grid-template-rows:1fr 28px;height:100dvh;background:#181819;color:#e7e7e8;font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
[hidden]{display:none!important}button,input,textarea{font:inherit;color:inherit;border:0;background:none;min-width:0}
button{padding:6px 9px;cursor:pointer;border-radius:6px;display:flex;align-items:center;gap:9px;text-align:left}
button:hover{background:#ffffff0e}button:disabled{opacity:.5;cursor:default}
:focus-visible{outline:1px solid #999;outline-offset:-1px}svg{width:16px;height:16px;flex:none}
small,time,.quiet,footer{font-size:12px;color:var(--muted)}
h2,h3,p{margin:0}h2{font-size:16px;letter-spacing:-.3px}h3{font-size:13px;font-weight:550}
code{font:12px ui-monospace,monospace;color:#bcbcc1}
aside,main,#detail,#queue{min-height:0;min-width:0}
aside{display:flex;flex-direction:column;overflow:auto;background:#262627;border-right:1px solid #343436;padding:0 10px}
aside>*{flex:none}
#tree{flex:1 1 auto;min-height:0;overflow:auto;padding-bottom:10px}
.account-nav{border-top:1px solid #ffffff12;padding:8px 0}
#settings{height:38px;font-weight:500}
#settings svg:first-child{width:22px;height:22px}
#settings svg:last-child{margin-left:auto;color:var(--muted)}
.brand,header,footer,.line,.tools,.stamp,.user{display:flex;align-items:center;gap:9px}
.brand{height:49px;flex:none;font-weight:650;font-size:15px;padding:0 9px}
.brand svg{width:21px;height:21px}.brand small{margin-left:auto;font-size:11px}
#filter{display:flex;align-items:center;gap:6px;padding:5px 8px;border:1px solid #3c3c3e;background:#303032;border-radius:6px;color:var(--muted);margin-bottom:12px}
#filter input{width:100%;outline:none;color:#eee}#filter:focus-within{border-color:#aaa}
kbd{font:11px system-ui;color:#aaa;white-space:nowrap}
aside button{width:100%;height:32px;color:#ceced1}
aside button[aria-pressed=true]{background:#ffffff17;color:#fff}
aside button span:nth-child(2),.clip{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.count{font-size:11px;background:#ffffff10;color:#ccc;padding:0 6px;border-radius:5px;margin-left:auto}
.group{margin:26px 8px 6px;color:#aaa;font-size:12px;font-weight:550;display:flex;align-items:center;justify-content:space-between}
#tree button{gap:7px;font-size:12px}#tree .project{font-size:13px}
#tree .session{padding-left:24px;height:29px}#tree code{font-size:10px;margin-left:auto}
#tree p{padding:8px;line-height:1.8}
.dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:#87878c;flex:none}
.running,.open,.completed{background:var(--green)}.input,.limit{background:var(--yellow)}.failed,.conflict{background:var(--red)}
.logo{font-style:normal;display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;flex:none}
.claude:after{content:"✳";color:#e19577;font:20px/1 system-ui}.codex:after{content:"⬡";color:#c6dce9;font:18px/1 system-ui}
.agy:after,.antigravity:after{content:"✦";color:#a6affb;font-size:18px}
main{display:grid;grid-template-rows:45px minmax(0,1fr);grid-template-columns:minmax(0,1fr)}
#sessionTools{display:flex;align-items:center;gap:2px;margin-left:auto;flex:none}
header button{padding:7px;color:#c6c6cc}
header button[aria-pressed=true]{color:#fff;background:#ffffff17}
header:has(#sessionTools:not([hidden])) #reload{margin-left:0}
#sessionTools #layout{margin-left:4px;color:var(--muted)}
#content.local,#docks #content.local{display:block}
#content.local #queue{display:none}
#content.local #detail{display:flex;height:100%}
#content.local .welcome{margin-top:clamp(10px,17vh,180px)}
@media(min-width:831px){body.compact{grid-template-columns:minmax(0,1fr)}body.compact aside{display:none}}
@media(max-width:830px){#collapse{display:none}}
@media(max-width:520px){header:has(#sessionTools:not([hidden])) #scope{display:none}header button{padding:6px}}
header{padding:0 14px;border-bottom:1px solid var(--border)}
header strong{font-weight:550;white-space:nowrap}header small{font-size:12px}#reload{margin-left:auto;flex:none}
#content{display:grid;grid-template-columns:minmax(260px,32%) minmax(0,1fr);min-height:0}
#queue{border-right:1px solid var(--border);background:#1b1b1c;overflow:auto}
.tools{height:48px;gap:3px;padding:9px 12px;position:sticky;top:0;background:#1b1b1c;z-index:1}
.tools button{font-size:12px;color:#aaa;padding:4px 10px}
.tools [aria-pressed=true]{background:#353537;color:white}
.row{display:block;width:calc(100% - 14px);margin:0 7px 3px;padding:11px 10px;border:1px solid transparent}
.row[aria-pressed=true]{background:#ffffff10;border-color:#414143}
.stamp{font-size:12px;gap:7px;color:#c2c2c6}
time{margin-left:auto;font-size:11px;white-space:nowrap}
.row .title{display:block;margin:6px 0 4px;font-weight:500}.row small{display:block}
#detail{display:flex;flex-direction:column;overflow:auto}
#thread{flex:1;overflow:auto;padding:24px clamp(16px,3vw,48px);overflow-wrap:anywhere}
.user{padding-bottom:14px;border-bottom:1px solid var(--border);margin-bottom:22px}
.user b{font-size:14px}.user code{font-size:11px}
.message{margin:16px 0;white-space:pre-wrap;font-size:14px;line-height:1.8}
#actions{margin:0 clamp(14px,2.6vw,40px) 18px}
#actions .line{justify-content:space-between;flex-wrap:wrap}
form{background:#212122;border:1px solid #39393c;border-radius:12px;padding:11px;box-shadow:0 3px 10px #0002}
form:focus-within{border-color:#68686c}textarea{display:block;width:100%;min-height:60px;resize:vertical;outline:none!important}
.primary{color:#151515;background:#e4e4e6;font-weight:550;padding:5px 11px}.primary:hover{background:white}
form small{font-size:11px}.resolve{border:1px solid #404042}#notice{color:var(--yellow);margin-bottom:9px}
footer{grid-column:1/-1;justify-content:space-between;gap:10px;padding:0 14px;border-top:1px solid var(--border);font-size:11px;background:#202021}
.empty{padding:26px 18px;color:var(--muted);font-size:13px}
.welcome{max-width:440px;margin:12vh auto 0}.welcome svg{width:32px;height:32px;color:#96969c}
.welcome h2{margin:16px 0 8px}.welcome p{line-height:1.8;color:var(--muted)}.welcome code{display:block;margin-top:14px;background:#232325;padding:10px 14px;border-radius:6px}
#quota{overflow:auto;padding:28px clamp(18px,4vw,64px)}
.quota{max-width:1000px;margin:auto}.quota h2{margin-bottom:4px}
.quota section{margin-top:28px}.quota h3{display:flex;gap:9px;align-items:center;font-size:14px;padding-bottom:10px;border-bottom:1px solid var(--border)}
.account{display:grid;grid-template-columns:17% 1fr;align-items:start;padding:12px 0;border-bottom:1px solid #ffffff0c}
.account code{margin:6px 0;overflow-wrap:anywhere}
.window{display:grid;align-items:center;grid-template-columns:minmax(85px,1fr) minmax(80px,2fr) 55px minmax(160px,1fr);gap:10px;padding:4px 0}
.window b{text-align:right;font-weight:500;font-variant-numeric:tabular-nums}.window small{text-align:right}
meter{width:100%;height:7px;appearance:none;background:#353538;border-radius:5px}
meter::-webkit-meter-bar{background:#353538;border:none;height:7px}meter::-webkit-meter-optimum-value{background:#9dc7b1;border-radius:5px}
meter.low::-webkit-meter-optimum-value{background:var(--yellow)}
#drawer,#back{display:none}
@media(max-width:970px){body{grid-template-columns:205px minmax(0,1fr)}.window{grid-template-columns:1fr 1fr 55px}.window small{grid-column:1/-1}}
@media(max-width:830px){body{grid-template-columns:minmax(0,1fr)}#drawer{display:flex}aside{display:none;position:fixed;inset:0 auto 28px 0;z-index:3;width:255px;box-shadow:20px 0 80px #0009}body.menu aside{display:flex}}
@media(max-width:630px){#content{display:block;overflow:auto}#detail,#queue{height:100%}#queue{border:0}#detail{display:none}.view #queue{display:none}.view #detail,.view #back{display:flex}header{gap:4px;padding:0 7px}.account{grid-template-columns:1fr}.window small{text-align:left}#hint{display:none}.brand small{display:none}footer{padding:0 8px}}
`;
