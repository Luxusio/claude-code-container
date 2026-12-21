export function add<K extends keyof HTMLElementTagNameMap>(parent: Node, tag: K, cls = "", text = "") {
    const item = document.createElement(tag);
    if (cls) item.className = cls;
    if (text) item.textContent = text;
    parent.appendChild(item);
    return item;
}
export function button(parent: Node, text: string, act: () => unknown, cls = "") {
    const item = add(parent,"button",cls,text);
    item.type = "button";
    item.onclick = () => void act();
    return item;
}
export function select(parent: Node, label: string, options: {id: string; label: string}[], value: string, change: (value: string) => void) {
    const item = add(parent,"select");
    item.setAttribute("aria-label",label);
    // A value that is no longer offered stays visible instead of silently becoming another one.
    for (const o of options.some(o => o.id === value) ? options : [{id:value,label:value || "선택"},...options]) { const option = add(item,"option","",o.label); option.value = o.id; }
    item.value = value;
    item.onchange = () => change(item.value);
    return item;
}
export function input(parent: Node, label: string, value: string, change: (value: string) => void, type = "text") {
    const item = add(parent,"input");
    item.type = type;
    item.value = value;
    item.setAttribute("aria-label",label);
    item.oninput = () => change(item.value);
    return item;
}
export function area(parent: Node, label: string, value: string, change: (value: string) => void, rows = 3) {
    const item = add(parent,"textarea");
    item.rows = rows;
    item.value = value;
    item.spellcheck = false;
    item.setAttribute("aria-label",label);
    item.oninput = () => change(item.value);
    return item;
}
export const time = (at: number) => new Date(at).toLocaleString("ko-KR",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit"});

export const css = `
.auto{display:grid;grid-template-columns:minmax(170px,250px) minmax(0,1fr);height:100%;width:100%;overflow:hidden;container-type:inline-size;color:#d9d9dd;background:#19191a;font-size:13px}
.auto :is(button,input,select,textarea){font:inherit;color:inherit;background:#26262a;border:1px solid #414146;border-radius:5px;padding:5px 8px;max-width:100%;box-sizing:border-box}
.auto button{cursor:pointer}.auto button:hover{background:#34343a}.auto button:disabled{opacity:.45;cursor:default}
.auto .primary{background:#2c4a7c;border-color:#3d619c}.auto .danger{color:#f29c9e}
.auto textarea{width:100%;font:12px/1.5 ui-monospace,monospace;resize:vertical}
.auto-list{overflow:auto;border-right:1px solid #38383b;padding:8px}
.auto-list .auto-rule{display:block;width:100%;text-align:left;background:none;border-color:transparent;margin-top:4px}
.auto-list .auto-rule[aria-pressed=true]{background:#31343b}
.auto-rule small,.auto-muted{color:#a4a4ad;display:block;overflow-wrap:anywhere}
.auto-main{overflow:auto;padding:12px 16px;min-width:0}
.auto-bar{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:10px}
.auto h3{font-size:13px;margin:16px 0 6px}
.auto-card{border:1px solid #38383b;border-radius:7px;padding:10px;margin:8px 0;background:#1f1f22}
.auto-card>header{display:flex;gap:6px;align-items:center;margin-bottom:8px}.auto-card>header strong{flex:1;overflow-wrap:anywhere}
.auto-field{display:grid;grid-template-columns:minmax(80px,130px) minmax(0,1fr) auto;gap:6px;align-items:start;margin:6px 0}
.auto-field>span{padding-top:6px;color:#b7b7c0}
.auto-field :is(input,select):not([type=checkbox]){width:100%}
.auto-field>select.auto-connect{width:92px}
.auto-link{display:flex;gap:6px;align-items:center;border:1px solid #3d619c;border-radius:5px;padding:4px 8px;color:#9fbaec;overflow-wrap:anywhere}
.auto-link button{margin-left:auto;padding:0 6px}
.auto-nested{border-left:2px solid #38383b;padding-left:10px}
.auto-test{display:flex;flex-wrap:wrap;gap:6px;margin:5px 0}.auto-test input{flex:1;min-width:90px}
.auto-problem{color:#e6be61;margin:4px 0;overflow-wrap:anywhere}.auto-error{color:#f29c9e}
.auto pre{white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.5 ui-monospace,monospace;background:#151517;padding:8px;border-radius:5px;margin:4px 0;max-height:240px;overflow:auto}
.auto-code{height:260px;border:1px solid #38383b;overflow:hidden}.auto-code .cm-editor{height:100%}
.auto-state{padding:1px 7px;border-radius:9px;background:#33333a;white-space:nowrap}
.auto-state[data-state=failed]{background:#4b2a2e;color:#f1acb4}.auto-state[data-state=done]{background:#1f3a2d;color:#a0dfba}
.auto-state:is([data-state=answer],[data-state=approval],[data-state=unconfirmed]){background:#463b1d;color:#f0d38a}
.auto-runs button{display:flex;gap:8px;align-items:center;width:100%;text-align:left;margin:4px 0}
.auto-runs span:nth-child(2){flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@container (max-width:560px){.auto-field{grid-template-columns:minmax(0,1fr) auto}.auto-field>span{grid-column:1/-1;padding:0}}
@media (max-width:640px){.auto{grid-template-columns:minmax(0,1fr);grid-template-rows:30% minmax(0,1fr)}.auto-list{border-right:0;border-bottom:1px solid #38383b}}
`;
