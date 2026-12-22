import "../app/work-tokens.css";

/** Everything is inside of the panel, so nothing here restyles the page. The page styles plain elements and a few short
 *  names, therefore the display of buttons, the size of drawings and the space around empty cells are set here too. */
export const css = `
.git-panel2{position:relative;display:flex;flex-direction:column;height:100%;width:100%;min-width:0;overflow:hidden;container:git/inline-size;background:var(--group);color:var(--text);font-size:13px;
*{box-sizing:border-box}
button{font:inherit;color:inherit;background:var(--bg-raised);border:1px solid var(--border-control);border-radius:5px;padding:3px 9px;white-space:nowrap;cursor:pointer;display:inline-block;text-align:center}
button:hover:not(:disabled){background:var(--tab-shown)}button:disabled{opacity:.45;cursor:default}
button.primary{min-height:var(--target)}button.primary,button.primary:hover:not(:disabled){background:var(--main);border-color:var(--main);color:var(--on-main)}button.danger,button.danger:hover:not(:disabled){background:var(--danger);border-color:var(--danger);color:var(--on-danger);font-weight:550}
:is(input,select,textarea){font:inherit;color:inherit;background:var(--bg-field);border:1px solid var(--border-field);border-radius:5px;padding:4px 7px;min-width:0}
:focus-visible{outline:2px solid var(--focus);outline-offset:-2px}button:is(.primary,.danger):not([role=menuitem]):focus-visible{outline-offset:1px}
[hidden]{display:none!important}
:is(h3,h4,p,ul,pre){margin:0}
.git-line{display:flex;align-items:center;gap:7px;flex-wrap:wrap}.git-line.end{justify-content:flex-end}
.git-bar{padding:7px 9px;border-bottom:1px solid var(--border)}.git-bar select{flex:0 1 210px}.git-bar .git-branch{overflow:hidden;text-overflow:ellipsis;max-width:240px;color:var(--blue)}
.git-space{flex:1}.git-sides mark{background:var(--yellow-soft);color:inherit}
.git-op{padding:7px 9px;background:var(--yellow-soft);border-bottom:1px solid var(--yellow-line)}.git-op b{color:var(--yellow)}.git-op span{flex:1 1 150px;min-width:0;overflow-wrap:anywhere}
.git-unread{padding:7px 9px}
.git-notice{padding:7px 9px;background:var(--info);border-bottom:1px solid var(--info-line);max-height:35%;overflow:auto}.git-notice.error{background:var(--alert);border-color:var(--alert-line);color:var(--on-alert)}.git-notice span{flex:1;overflow-wrap:anywhere}
.git-notice pre,.git-message pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:160px;overflow:auto;background:var(--bg-code);color:var(--text);padding:7px;margin-top:6px;font:12px/1.5 ui-monospace,monospace;flex-basis:100%}
.git-tabs{display:none;border-bottom:1px solid var(--border)}.git-tabs button{flex:1;border:0;border-radius:0;background:none;padding:7px 2px}.git-tabs button[aria-selected=true]{box-shadow:inset 0 -2px var(--focus);color:var(--text-strong)}
.git-main{flex:1;min-height:0;display:grid;grid-template-columns:minmax(150px,210px) minmax(0,1fr) minmax(250px,320px);grid-template-rows:minmax(0,55%) minmax(0,45%)}
.git-main.nofile{grid-template-rows:minmax(0,1fr) 0}.git-main.nofile>.git-diff{display:none}
.git-main>section{min-width:0;min-height:0;display:flex;flex-direction:column;overflow:hidden;border-right:1px solid var(--border)}
.git-main>.git-diff{grid-column:1/-1;border-top:1px solid var(--border);border-right:0}
.git-main:not(.chosen)>.git-chosen,.git-main.chosen>.git-work{display:none}
.git-head{padding:5px 8px;border-bottom:1px solid var(--border);min-height:35px}.git-head input{flex:1 1 90px}.git-head strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:0 1 auto;min-width:0}
.git-head button[aria-pressed=true]{background:var(--selected)}
.git-list{position:relative;flex:1;min-height:0;overflow:auto}.git-sizer{position:relative}
.git-row{position:absolute;left:0;right:0;display:flex;align-items:center;gap:7px;padding:0 8px;white-space:nowrap;overflow:hidden}
.git-row.current{background:var(--hover)}.git-row[aria-selected=true]{background:var(--selected)}
.git-row .subject,.git-row .name{flex:1;overflow:hidden;text-overflow:ellipsis}.git-row .more{padding:0 7px;border:0;background:none;visibility:hidden}.git-row:is(:hover,.current,:focus-within) .more{visibility:visible}
.git-row .sub{color:var(--muted);overflow:hidden;text-overflow:ellipsis;flex:0 1 auto}
.git-group{color:var(--text-soft);font-size:12px;cursor:default}.git-group .name{font-weight:600}.git-group button{padding:0 8px;line-height:20px}
.git-row b[data-code]{width:12px;color:var(--yellow);font:12px ui-monospace,monospace}.git-row b[data-code="?"],.git-row b[data-code=A]{color:var(--green)}.git-row b[data-code=D],.git-row b[data-code=U]{color:var(--red)}
.git-graph .git-row{padding-left:0;cursor:default}.git-graph .lanes{flex:none;overflow:hidden;height:100%;display:block}.git-graph svg{display:block}
.git-graph .author{flex:0 0 90px;overflow:hidden;text-overflow:ellipsis;color:var(--muted)}.git-graph .when{flex:none;color:var(--muted);font-size:12px}.git-graph code{color:var(--muted);font-size:11px}
.git-graph .ref{flex:0 1 auto;max-width:130px;overflow:hidden;text-overflow:ellipsis;border:1px solid;border-radius:4px;padding:0 5px;font-size:11px;line-height:17px;color:var(--lane-1);min-width:26px}
.git-graph .ref.now{background:var(--main);border-color:var(--main);color:var(--on-main)}.git-graph .ref.remote{color:var(--lane-2)}.git-graph .ref.tag{color:var(--lane-3)}.git-graph .ref.stash{color:var(--lane-4)}
.git-graph .loading{color:var(--muted);padding-left:12px}.git-graph .changes .subject{color:var(--yellow)}
.git-commit{border-top:1px solid var(--border);padding:8px;display:flex;flex-direction:column;gap:6px}.git-commit textarea{resize:vertical;min-height:54px;height:70px;width:100%}
.git-detail{padding:8px;max-height:45%;overflow:auto;border-bottom:1px solid var(--border);display:flex;flex-direction:column;gap:4px}.git-detail p,.git-detail pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}.git-detail code{font-size:11px;color:var(--muted);overflow-wrap:anywhere}
.git-body{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.git-code{font:12px/20px ui-monospace,monospace;tab-size:4}.git-code .git-row{padding:0;gap:0;overflow:visible}.git-code .text{white-space:pre}
.git-code .cell{display:flex;flex:1;min-width:0;height:20px}.git-code.split .cell{flex:0 0 50%;overflow:hidden;border-right:1px solid var(--border)}
.git-code .gutter{flex:none;display:flex;color:var(--muted);background:var(--bg-bar);user-select:none}.git-code .gutter i{font-style:normal;width:44px;text-align:right;padding-right:7px}.git-code .gutter.can{cursor:pointer}.git-code .gutter.can:hover{background:var(--selected);color:var(--text-strong)}
.git-code .cell>b{flex:none;width:16px;text-align:center;font-weight:400}.git-code .plus{background:var(--diff-added);color:var(--on-diff-added)}.git-code .minus{background:var(--diff-removed);color:var(--on-diff-removed)}.git-code .empty{background:var(--diff-none);padding:0}
.git-code .chosen .gutter{background:var(--selected);color:var(--text-strong)}.git-code .chosen{box-shadow:inset 3px 0 var(--focus)}.git-code .git-row.current{outline:1px solid var(--border-control);outline-offset:-1px;background:none}
.git-code .hunk{background:var(--info)!important;color:var(--on-info);gap:12px;padding:0 9px}.git-code .hunk button{padding:0 7px;font-size:11px;line-height:16px;position:sticky;right:9px}.git-code .note{color:var(--muted);padding-left:104px}
.note{color:var(--muted)}.bad{color:var(--red)}.good{color:var(--green)}.warn{color:var(--yellow)}
.git-conflict{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:7px;padding:8px}.git-sides{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px;flex:1 0 130px;min-height:130px}
.git-sides .side{display:flex;flex-direction:column;min-width:0;min-height:0;gap:4px}.git-sides h4{font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.git-sides pre{flex:1;overflow:auto;background:var(--bg-code);padding:6px;font:12px/18px ui-monospace,monospace;min-height:70px;max-height:260px}
.git-conflict textarea{font:12px/18px ui-monospace,monospace;flex:1 0 150px;resize:vertical;white-space:pre;width:100%}.git-blocks{max-height:110px;overflow:auto;display:flex;flex-direction:column;gap:3px;flex:none}
.git-menu{position:absolute;z-index:6;display:flex;flex-direction:column;background:var(--bg-raised);border:1px solid var(--border-strong);border-radius:7px;padding:4px;box-shadow:var(--shadow-small);max-width:95%}.git-menu button{border:0;background:none;text-align:left;padding:5px 10px}.git-menu button.danger{color:var(--red);background:none}.git-menu button.danger:hover:not(:disabled){background:var(--active)}
.git-sheet{position:absolute;inset:0;z-index:7;background:var(--backdrop);display:flex;align-items:flex-start;justify-content:center;padding:5% 10px;overflow:auto}
.git-sheet form{width:min(560px,100%);max-height:100%;display:flex;flex-direction:column;gap:10px;background:var(--bg-raised);border:1px solid var(--border-strong);border-radius:9px;padding:14px}
.git-sheet-body{overflow:auto;display:flex;flex-direction:column;gap:6px;min-height:0}.git-sheet label{display:flex;gap:7px;align-items:center;flex-wrap:wrap}.git-sheet label>:is(input:not([type=checkbox],[type=radio]),select,textarea){flex:1 1 170px}.git-sheet textarea{min-height:80px}
.git-fact{display:flex;gap:9px}.git-fact span{flex:0 0 112px;color:var(--muted)}.git-fact b{font-weight:500;overflow-wrap:anywhere;min-width:0}.git-facts ul{max-height:170px;overflow:auto;padding:5px 0 0 14px;list-style:none;font:12px/1.6 ui-monospace,monospace}.git-facts li{white-space:pre;overflow:hidden;text-overflow:ellipsis}
.git-change pre{font:12px/18px ui-monospace,monospace;background:var(--bg-code);max-height:200px;overflow:auto;padding:6px;margin-top:4px}.git-change .plus{color:var(--on-diff-added)}.git-change .minus{color:var(--on-diff-removed)}
.git-shape{font:12px/1.6 ui-monospace,monospace;background:var(--bg-code);padding:8px;overflow:auto}.git-news{background:var(--yellow-soft);border:1px solid var(--yellow-line);border-radius:6px;padding:8px;overflow-wrap:anywhere}.git-confirm{background:var(--alert);color:var(--on-alert);padding:8px;border-radius:6px;flex-wrap:nowrap!important}
.git-message:empty{display:none}.git-message{color:var(--red)}
.git-pad{padding:10px;overflow:auto;display:flex;flex-direction:column;gap:9px}
.git-card{border:1px solid var(--border);border-radius:7px;padding:9px;display:flex;flex-direction:column;gap:5px}
@container git (max-width:760px){
.git-tabs{display:flex}.git-main,.git-main.nofile{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr)}.git-main>section{border-right:0}
.git-main>.git-diff{grid-column:auto}
.git-main[data-tab=refs]>:not(.git-refs),.git-main[data-tab=graph]>:not(.git-history),.git-main[data-tab=work]>:not(.git-work):not(.git-diff){display:none}
.git-main[data-tab=work]>.git-work{display:flex}
.git-main.chosen[data-tab=graph]>.git-chosen{display:flex;border-top:1px solid var(--border-strong)}
.git-main.chosen[data-tab=graph][data-shown=commit]:not(.nofile)>.git-diff{display:flex}
.git-main[data-tab=work][data-shown=commit]>.git-diff{display:none}
.git-main[data-tab=work][data-shown=row]:not(.nofile){grid-template-rows:minmax(0,45%) minmax(0,55%)}
.git-main.chosen[data-tab=graph][data-shown=commit]:not(.nofile) .git-detail{display:none}
.git-main.chosen[data-tab=graph]{grid-template-rows:minmax(0,1fr) minmax(0,1fr)}
.git-main.chosen[data-tab=graph][data-shown=commit]:not(.nofile){grid-template-rows:minmax(0,3fr) minmax(0,3fr) minmax(0,4fr)}
.git-graph .author,.git-graph .when,.git-graph code{display:none}.git-sides{grid-template-columns:minmax(0,1fr);flex:none}.git-sides pre{max-height:130px}.git-fact span{flex-basis:84px}
.git-bar select{flex:1 1 120px}.git-bar .git-space{display:none}
}
}
`;
