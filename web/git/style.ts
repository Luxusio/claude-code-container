/** Everything is inside of the panel, so nothing here restyles the page. The page styles plain elements and a few short
 *  names, therefore the display of buttons, the size of drawings and the space around empty cells are set here too. */
export const css = `
.git-panel2{position:relative;display:flex;flex-direction:column;height:100%;width:100%;min-width:0;overflow:hidden;container:git/inline-size;background:#19191a;color:#d9d9dd;font-size:13px;
*{box-sizing:border-box}
button{font:inherit;color:inherit;background:#2a2a2d;border:1px solid #414146;border-radius:5px;padding:3px 9px;white-space:nowrap;cursor:pointer;display:inline-block;text-align:center}
button:hover:not(:disabled){background:#38383d}button:disabled{opacity:.45;cursor:default}
button.primary{background:#2d5186;border-color:#4a74b3}button.danger{background:#5b2b30;border-color:#91474e}
:is(input,select,textarea){font:inherit;color:inherit;background:#111113;border:1px solid #414146;border-radius:5px;padding:4px 7px;min-width:0}
:focus-visible{outline:2px solid #8db7fb;outline-offset:-2px}
[hidden]{display:none!important}
:is(h3,h4,p,ul,pre){margin:0}
.g-line{display:flex;align-items:center;gap:7px;flex-wrap:wrap}.g-line.end{justify-content:flex-end}
.g-bar{padding:7px 9px;border-bottom:1px solid #38383b}.g-bar select{flex:0 1 210px}.g-bar .g-branch{overflow:hidden;text-overflow:ellipsis;max-width:240px;color:#9fbaec}
.g-space{flex:1}.g-sides mark{background:#4a4120;color:inherit}
.g-op{padding:7px 9px;background:#40351c;border-bottom:1px solid #6b592b}.g-op b{color:#f0cf83}.g-op span{flex:1 1 150px;min-width:0;overflow-wrap:anywhere}
.g-notice{padding:7px 9px;background:#202d42;border-bottom:1px solid #38507a;max-height:35%;overflow:auto}.g-notice.error{background:#432529;border-color:#7a3f46}.g-notice span{flex:1;overflow-wrap:anywhere}
.g-notice pre,.g-message pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:160px;overflow:auto;background:#111113;padding:7px;margin-top:6px;font:12px/1.5 ui-monospace,monospace;flex-basis:100%}
.g-tabs{display:none;border-bottom:1px solid #38383b}.g-tabs button{flex:1;border:0;border-radius:0;background:none;padding:7px 2px}.g-tabs button[aria-selected=true]{box-shadow:inset 0 -2px #8db7fb;color:#fff}
.g-main{flex:1;min-height:0;display:grid;grid-template-columns:minmax(150px,210px) minmax(0,1fr) minmax(250px,320px);grid-template-rows:minmax(0,55%) minmax(0,45%)}
.g-main.nofile{grid-template-rows:minmax(0,1fr) 0}.g-main.nofile>.g-diff{display:none}
.g-main>section{min-width:0;min-height:0;display:flex;flex-direction:column;overflow:hidden;border-right:1px solid #38383b}
.g-main>.g-diff{grid-column:1/-1;border-top:1px solid #38383b;border-right:0}
.g-head{padding:5px 8px;border-bottom:1px solid #2d2d30;min-height:35px}.g-head input{flex:1 1 90px}.g-head strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:0 1 auto;min-width:0}
.g-head button[aria-pressed=true]{background:#31425f}
.g-list{position:relative;flex:1;min-height:0;overflow:auto}.g-sizer{position:relative}
.g-row{position:absolute;left:0;right:0;display:flex;align-items:center;gap:7px;padding:0 8px;white-space:nowrap;overflow:hidden}
.g-row.current{background:#26282d}.g-row[aria-selected=true]{background:#31405a}
.g-row .subject,.g-row .name{flex:1;overflow:hidden;text-overflow:ellipsis}.g-row .more{padding:0 7px;border:0;background:none;visibility:hidden}.g-row:is(:hover,.current,:focus-within) .more{visibility:visible}
.g-row .sub{color:#94949d;overflow:hidden;text-overflow:ellipsis;flex:0 1 auto}
.g-group{color:#aeaeb5;font-size:12px;cursor:default}.g-group .name{font-weight:600}.g-group button{padding:0 8px;line-height:20px}
.g-row b[data-code]{width:12px;color:#e6be61;font:12px ui-monospace,monospace}.g-row b[data-code="?"],.g-row b[data-code=A]{color:#83cba4}.g-row b[data-code=D],.g-row b[data-code=U]{color:#f29c9e}
.g-graph .g-row{padding-left:0;cursor:default}.g-graph .lanes{flex:none;overflow:hidden;height:100%;display:block}.g-graph svg{display:block}
.g-graph .author{flex:0 0 90px;overflow:hidden;text-overflow:ellipsis;color:#a8a8b0}.g-graph .when{flex:none;color:#94949d;font-size:12px}.g-graph code{color:#7f7f88;font-size:11px}
.g-graph .ref{flex:0 1 auto;max-width:130px;overflow:hidden;text-overflow:ellipsis;border:1px solid #4b5f82;border-radius:4px;padding:0 5px;font-size:11px;line-height:17px;color:#b9cdf0;min-width:26px}
.g-graph .ref.now{background:#2d5186;color:#fff}.g-graph .ref.remote{border-color:#4b6b5a;color:#a7d6bd}.g-graph .ref.tag{border-color:#7a6a3c;color:#e6cf90}.g-graph .ref.stash{border-color:#6d5480;color:#d3b5e8}
.g-graph .loading{color:#77777f;padding-left:12px}.g-graph .changes .subject{color:#e6be61}
.g-commit{border-top:1px solid #38383b;padding:8px;display:flex;flex-direction:column;gap:6px}.g-commit textarea{resize:vertical;min-height:54px;height:70px;width:100%}
.g-detail{padding:8px;max-height:45%;overflow:auto;border-bottom:1px solid #2d2d30;display:flex;flex-direction:column;gap:4px}.g-detail p,.g-detail pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}.g-detail code{font-size:11px;color:#94949d;overflow-wrap:anywhere}
.g-body{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.g-code{font:12px/20px ui-monospace,monospace;tab-size:4}.g-code .g-row{padding:0;gap:0;overflow:visible}.g-code .text{white-space:pre}
.g-code .cell{display:flex;flex:1;min-width:0;height:20px}.g-code.split .cell{flex:0 0 50%;overflow:hidden;border-right:1px solid #2d2d30}
.g-code .gutter{flex:none;display:flex;color:#6d6d76;background:#1f1f21;user-select:none}.g-code .gutter i{font-style:normal;width:44px;text-align:right;padding-right:7px}.g-code .gutter.can{cursor:pointer}.g-code .gutter.can:hover{background:#38507a;color:#fff}
.g-code .cell>b{flex:none;width:16px;text-align:center;font-weight:400}.g-code .plus{background:#1b3229;color:#a0dfba}.g-code .minus{background:#3a252a;color:#f1acb4}.g-code .empty{background:#161617;padding:0}
.g-code .chosen .gutter{background:#2d5186;color:#fff}.g-code .chosen{box-shadow:inset 3px 0 #8db7fb}.g-code .g-row.current{outline:1px solid #55585f;outline-offset:-1px;background:none}
.g-code .hunk{background:#202d42!important;color:#95bfee;gap:12px;padding:0 9px}.g-code .hunk button{padding:0 7px;font-size:11px;line-height:16px;position:sticky;right:9px}.g-code .note{color:#94949d;padding-left:104px}
.note{color:#94949d}.bad{color:#f2a5aa}.good{color:#8fd1ad}.warn{color:#e6c474}
.g-conflict{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:7px;padding:8px}.g-sides{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px;flex:1 0 130px;min-height:130px}
.g-sides .side{display:flex;flex-direction:column;min-width:0;min-height:0;gap:4px}.g-sides h4{font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.g-sides pre{flex:1;overflow:auto;background:#111113;padding:6px;font:12px/18px ui-monospace,monospace;min-height:70px;max-height:260px}
.g-conflict textarea{font:12px/18px ui-monospace,monospace;flex:1 0 150px;resize:vertical;white-space:pre;width:100%}.g-blocks{max-height:110px;overflow:auto;display:flex;flex-direction:column;gap:3px;flex:none}
.g-menu{position:absolute;z-index:6;display:flex;flex-direction:column;background:#27272a;border:1px solid #4a4a50;border-radius:7px;padding:4px;box-shadow:0 8px 26px #0009;max-width:95%}.g-menu button{border:0;background:none;text-align:left;padding:5px 10px}.g-menu button.danger{color:#f29c9e;background:none}
.g-sheet{position:absolute;inset:0;z-index:7;background:#0009;display:flex;align-items:flex-start;justify-content:center;padding:5% 10px;overflow:auto}
.g-sheet form{width:min(560px,100%);max-height:100%;display:flex;flex-direction:column;gap:10px;background:#222225;border:1px solid #4a4a50;border-radius:9px;padding:14px}
.g-sheet-body{overflow:auto;display:flex;flex-direction:column;gap:6px;min-height:0}.g-sheet label{display:flex;gap:7px;align-items:center;flex-wrap:wrap}.g-sheet label>:is(input:not([type=checkbox],[type=radio]),select,textarea){flex:1 1 170px}.g-sheet textarea{min-height:80px}
.g-fact{display:flex;gap:9px}.g-fact span{flex:0 0 112px;color:#94949d}.g-fact b{font-weight:500;overflow-wrap:anywhere;min-width:0}.g-facts ul{max-height:170px;overflow:auto;padding:5px 0 0 14px;list-style:none;font:12px/1.6 ui-monospace,monospace}.g-facts li{white-space:pre;overflow:hidden;text-overflow:ellipsis}
.g-change pre{font:12px/18px ui-monospace,monospace;background:#111113;max-height:200px;overflow:auto;padding:6px;margin-top:4px}.g-change .plus{color:#a0dfba}.g-change .minus{color:#f1acb4}
.g-shape{font:12px/1.6 ui-monospace,monospace;background:#111113;padding:8px;overflow:auto}.g-news{background:#40351c;border:1px solid #6b592b;border-radius:6px;padding:8px;overflow-wrap:anywhere}.g-confirm{background:#432529;padding:8px;border-radius:6px;flex-wrap:nowrap!important}
.g-message:empty{display:none}.g-message{color:#f2a5aa}
.g-pad{padding:10px;overflow:auto;display:flex;flex-direction:column;gap:9px}
.g-card{border:1px solid #38383b;border-radius:7px;padding:9px;display:flex;flex-direction:column;gap:5px}
@container git (max-width:760px){
.g-tabs{display:flex}.g-main,.g-main.nofile{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr)}.g-main>section{border-right:0}
.g-main>.g-diff{grid-column:auto}
.g-main[data-tab=refs]>:not(.g-refs),.g-main[data-tab=graph]>:not(.g-history),.g-main[data-tab=work]>:not(.g-work):not(.g-diff){display:none}
.g-main[data-tab=work]:not(.nofile){grid-template-rows:minmax(0,45%) minmax(0,55%)}
.g-graph .author,.g-graph .when,.g-graph code{display:none}.g-sides{grid-template-columns:minmax(0,1fr);flex:none}.g-sides pre{max-height:130px}.g-fact span{flex-basis:84px}
.g-bar select{flex:1 1 120px}.g-bar .g-space{display:none}
}
}
`;
