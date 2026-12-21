type Props<K extends keyof HTMLElementTagNameMap> = Partial<Omit<HTMLElementTagNameMap[K],"style">> & {class?: string; data?: Record<string,string>; attrs?: Record<string,string>};
export type Child = Node | string | undefined | false | null;

/** Builds elements from data. Text always becomes a text node, never HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props<K> = {}, ...children: Child[]) {
    const element = document.createElement(tag);
    const {class:name,data,attrs,...rest} = props;
    if (name) element.className = name;
    if (data) Object.assign(element.dataset,data);
    for (const [key,value] of Object.entries(attrs ?? {})) element.setAttribute(key,value);
    Object.assign(element,rest);
    for (const child of children) if (child) element.append(child);
    return element;
}
export const button = (label: string, onclick: () => void, name = "g-button") => h("button",{type:"button",class:name,onclick},label);
/** Examples have no real time. */
export const when = (at: number) => !at ? "예시" : new Date(at).toLocaleString("ko-KR",{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"});

/** A modal dialog. `body` gets the way to close it. Resolves with the value it was closed with. */
export function dialog<T>(root: HTMLElement, title: string, body: (close: (value?: T) => void) => Child[]): Promise<T | undefined> {
    return new Promise(done => {
        let value: T | undefined;
        const back = document.activeElement;
        const box = h("dialog",{class:"g-dialog",ariaLabel:title,onclose:() => {
            box.remove();
            if (back instanceof HTMLElement && back.isConnected) back.focus();
            done(value);
        }},h("h2",{},title));
        box.append(...body(result => { value = result; box.close(); }).filter((c): c is Node | string => Boolean(c)));
        // Enter and Escape belong to the input method while a syllable is being composed.
        box.addEventListener("keydown",event => { event.stopPropagation(); });
        root.append(box);
        box.showModal();
    });
}
export function save(name: string, value: unknown) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(value,null,2) + "\n"],{type:"application/json"}));
    h("a",{href:url,download:name}).click();
    setTimeout(() => URL.revokeObjectURL(url),1000);
}
export const message = (error: unknown) => {
    const {message:text,code} = error as {message?: string; code?: string};
    return text && /[가-힣]/.test(text) ? text : "요청을 처리하지 못했습니다." + (code ? " (" + code + ")" : "");
};

const css = `
.g-root{height:100%;min-height:0;display:flex;flex-direction:column;overflow:hidden;container-type:inline-size;color:inherit}
.g-root *,.g-dialog *{box-sizing:border-box}
.g-root [hidden]{display:none!important}
.g-bar{flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:8px 12px;border-bottom:1px solid var(--border,#323234)}
.g-bar .g-rest{display:contents}
.g-bar .g-space{margin-left:auto}
.g-button,.g-root select,.g-root input,.g-root textarea,.g-dialog select,.g-dialog input,.g-dialog textarea{font:inherit;color:inherit;border:1px solid #ffffff1f;background:#262629;border-radius:6px;padding:5px 9px;min-width:0}
.g-button{cursor:pointer;display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
.g-button:hover{background:#343438}.g-button:disabled{opacity:.45;cursor:default}
.g-button[aria-pressed=true],.g-button.main{background:#dcdce0;border-color:#dcdce0;color:#19191a}
.g-button.bad{color:var(--red,#ff9185)}
.g-root :focus-visible,.g-dialog :focus-visible{outline:2px solid #8db7fb;outline-offset:1px}
.g-quiet{color:var(--muted,#a2a2a7);font-size:12px}
.g-clip{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.g-main{position:relative;flex:1;min-height:0;overflow:auto;padding:12px}
.g-note{flex:none;padding:7px 12px;background:#e6be6119;color:var(--yellow,#e6be61);font-size:12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.g-empty{color:var(--muted,#a2a2a7);padding:14px;margin:0}
.g-grid{display:grid;grid-template-columns:repeat(var(--columns),minmax(0,1fr));grid-auto-rows:64px;gap:10px;position:relative}
.g-widget{display:flex;flex-direction:column;min-width:0;min-height:0;background:#202022;border:1px solid var(--border,#323234);border-radius:9px;overflow:hidden;position:relative}
.g-widget>header{flex:none;display:flex;align-items:center;gap:6px;padding:7px 11px;font-weight:550;font-size:13px}
.g-widget>.g-body{flex:1;min-height:0;overflow:auto;padding:0 6px 6px}
.g-edit .g-widget>header{cursor:grab;touch-action:none;user-select:none;background:#ffffff0a}
.g-edit .g-widget.g-moving{opacity:.85;box-shadow:0 0 0 2px #8db7fb;z-index:2}
.g-widget .g-handle{position:absolute;right:0;bottom:0;width:20px;height:20px;cursor:nwse-resize;touch-action:none;background:linear-gradient(135deg,transparent 55%,#8a8a90 55%,#8a8a90 62%,transparent 62%,transparent 74%,#8a8a90 74%,#8a8a90 81%,transparent 81%)}
.g-widget .g-tool{padding:1px 7px;font-size:12px}
.g-row{display:flex;align-items:center;gap:8px;width:100%;padding:6px 7px;border:0;border-radius:6px;background:none;color:inherit;font:inherit;text-align:left;text-decoration:none;min-width:0}
button.g-row,a.g-row{cursor:pointer}button.g-row:hover,a.g-row:hover{background:#ffffff0d}
.g-row>:last-child:not(:first-child){margin-left:auto;flex:none}.g-row>.g-button{flex:none}.g-row>.g-button+.g-quiet{margin-left:0!important;flex:1!important}
.g-dot{width:8px;height:8px;border-radius:50%;flex:none;background:#87878c}
.g-dot.running,.g-dot.succeeded,.g-dot.completed,.g-dot.done,.g-dot.resumed{background:var(--green,#7acda2)}.g-dot.failed,.g-dot.lost,.g-dot.conflict{background:var(--red,#ff9185)}
.g-dot.unknown,.g-dot.waiting,.g-dot.question,.g-dot.approval,.g-dot.limit,.g-dot.unconfirmed,.g-dot.answer,.g-dot.paused{background:var(--yellow,#e6be61)}
.g-meter{display:grid;grid-template-columns:minmax(0,1fr) 72px 40px;gap:8px;align-items:center;padding:3px 7px;font-size:12px}
.g-meter meter{width:100%;height:8px}
.g-narrow .g-grid{display:flex;flex-direction:column}.g-narrow .g-widget{min-height:150px;flex:none}.g-narrow .g-handle{display:none}.g-narrow .g-widget>.g-body{max-height:60vh}
.g-code{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px;height:100%}
.g-code>textarea{width:100%;height:100%;min-height:260px;resize:none;font:12px/1.6 ui-monospace,Menlo,monospace;tab-size:2;white-space:pre;overflow:auto}
.g-code>div{overflow:auto;min-width:0}
.g-narrow .g-code{grid-template-columns:minmax(0,1fr)}
.g-list{list-style:none;margin:8px 0;padding:0;max-height:42vh;overflow:auto}
.g-list li{padding:6px 2px;border-bottom:1px solid #ffffff12;overflow-wrap:anywhere;font-size:12.5px}
.g-list code{font:12px ui-monospace,monospace;color:#c8c8ce}
.g-error{color:var(--red,#ff9185)}.g-warning{color:var(--yellow,#e6be61)}
.g-dialog{color:#e7e7e8;background:#222225;border:1px solid #ffffff24;border-radius:11px;padding:20px;width:min(560px,92vw);max-height:86vh;overflow:auto;font:13px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
.g-dialog::backdrop{background:#0009}.g-dialog h2{margin:0 0 10px;font-size:16px}.g-dialog h3{margin:14px 0 4px;font-size:13px}
.g-dialog p{margin:6px 0}.g-sample{zoom:.6;max-height:420px;overflow:auto;border:1px solid #ffffff1a;border-radius:9px;padding:10px}
.g-field{display:grid;gap:4px;margin:10px 0}.g-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;margin-top:16px}
.g-scheme{display:flex;gap:6px;min-height:300px;height:60vh}
.g-scheme .g-split{display:flex;gap:6px;min-width:0;min-height:0}.g-scheme .g-split[data-split=column]{flex-direction:column}
.g-group{position:relative;border:1px solid #4a4a4f;border-radius:8px;background:#202022;padding:8px;display:flex;flex-wrap:wrap;align-content:flex-start;gap:6px;min-width:0;min-height:0;overflow:auto}
.g-group[data-drop]{outline:2px dashed #8db7fb;outline-offset:-3px}
.g-group[data-drop=left]{box-shadow:inset 40px 0 #8db7fb44}.g-group[data-drop=right]{box-shadow:inset -40px 0 #8db7fb44}
.g-group[data-drop=above]{box-shadow:inset 0 40px #8db7fb44}.g-group[data-drop=below]{box-shadow:inset 0 -40px #8db7fb44}
.g-chip{touch-action:none;user-select:none;cursor:grab;background:#38383d;border:1px solid #ffffff1c;border-radius:6px;padding:4px 9px;color:inherit;font:inherit}
.g-chip.missing{opacity:.55;border-style:dashed}
.g-card{border:1px solid var(--border,#323234);background:#202022;border-radius:9px;padding:12px 14px;margin-bottom:10px;max-width:860px}
.g-card header{display:flex;align-items:center;gap:8px;margin-bottom:4px}.g-card h3{margin:0;font-size:13.5px;font-weight:600}
.g-card .g-text{white-space:pre-wrap;overflow-wrap:anywhere;margin:8px 0;max-height:300px;overflow:auto;line-height:1.6}
.g-card textarea{width:100%;min-height:58px;resize:vertical;margin-top:8px}
.g-card.settled{opacity:.72}
.g-card .g-actions{justify-content:flex-start;margin-top:10px}
.g-graph{flex:1;min-height:0;display:flex}.g-canvas{flex:1;min-width:0;overflow:auto;background:#19191a}
.g-canvas svg{display:block}
.g-canvas text{fill:#e7e7e8;font:12.5px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;pointer-events:none}
.g-canvas text.sub{fill:#a2a2a7;font-size:11px}.g-canvas text.head{font-weight:600;fill:#bdbdc3}
.g-canvas .node{cursor:pointer;outline:none}.g-canvas .node rect{fill:#29292c;stroke:#4b4b51}.g-canvas .node.checkout rect{fill:#21282d;stroke:#53656f;stroke-dasharray:4 3}
.g-canvas .node.faint{opacity:.5}.g-canvas .node:focus-visible rect,.g-canvas .node.selected rect{stroke:#8db7fb;stroke-width:2}
.g-canvas .picked .node:not(.near){opacity:.28}.g-canvas .picked .edge:not(.near){opacity:.07}
.g-canvas .edge{fill:none;stroke-width:1.4}.edge.created{stroke:#8e8e96}.edge.talks{stroke:#c39bf2;stroke-dasharray:6 4}.edge.talks.silent{stroke-dasharray:2 5;opacity:.6}.edge.uses{stroke:#6da9c4;stroke-dasharray:2 4;opacity:.55}
.g-canvas .edge.near{stroke-width:2.2;opacity:1}
.g-side{flex:none;width:272px;overflow:auto;border-left:1px solid var(--border,#323234);padding:14px}
.g-side h3{margin:0 0 6px;font-size:14px}.g-side div>h3{margin:16px 0 4px;font-size:12px}.g-side dl{display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 10px;margin:10px 0}.g-side dt{color:var(--muted,#a2a2a7)}.g-side dd{margin:0;overflow-wrap:anywhere}
.g-line{display:inline-block;width:20px;border-top:2px solid #8e8e96}.g-line.talks{border-top:2px dashed #c39bf2}.g-line.uses{border-top:2px dotted #6da9c4}
.g-hidden{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
@container (max-width:640px){.g-graph{flex-direction:column}.g-side{width:auto;max-height:42%;border-left:0;border-top:1px solid var(--border,#323234)}}
`;
/** Every panel root of this area. The style is added to the page once. */
export function area(root: HTMLElement) {
    if (!document.getElementById("g-style")) document.head.append(h("style",{id:"g-style"},css));
    root.classList.add("g-root");
}
