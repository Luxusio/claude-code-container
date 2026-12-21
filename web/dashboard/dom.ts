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
export const button = (label: string, onclick: () => void, name = "dash-button") => h("button",{type:"button",class:name,onclick},label);
/** Examples have no real time. */
export const when = (at: number) => !at ? "예시" : new Date(at).toLocaleString("ko-KR",{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"});

/** A modal dialog. `body` gets the way to close it. Resolves with the value it was closed with. */
export function dialog<T>(root: HTMLElement, title: string, body: (close: (value?: T) => void) => Child[]): Promise<T | undefined> {
    return new Promise(done => {
        let value: T | undefined;
        const back = document.activeElement;
        const box = h("dialog",{class:"dash-dialog",ariaLabel:title,onclose:() => {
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
.dash-root{height:100%;min-height:0;display:flex;flex-direction:column;overflow:hidden;container-type:inline-size;color:inherit}
.dash-root *,.dash-dialog *{box-sizing:border-box}
.dash-root [hidden]{display:none!important}
.dash-bar{flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:8px 12px;border-bottom:1px solid var(--border,#323234)}
.dash-bar .dash-rest{display:contents}
.dash-bar .dash-space{margin-left:auto}
.dash-button,.dash-root select,.dash-root input,.dash-root textarea,.dash-dialog select,.dash-dialog input,.dash-dialog textarea{font:inherit;color:inherit;border:1px solid #ffffff1f;background:#262629;border-radius:6px;padding:5px 9px;min-width:0}
.dash-button{cursor:pointer;display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
.dash-button:hover{background:#343438}.dash-button:disabled{opacity:.45;cursor:default}
.dash-button[aria-pressed=true],.dash-button.main{background:#dcdce0;border-color:#dcdce0;color:#19191a}
.dash-button.bad{color:var(--red,#ff9185)}
.dash-root :focus-visible,.dash-dialog :focus-visible{outline:2px solid #8db7fb;outline-offset:1px}
.dash-quiet{color:var(--muted,#a2a2a7);font-size:12px}
.dash-clip{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.dash-main{position:relative;flex:1;min-height:0;overflow:auto;padding:12px}
.dash-note{flex:none;padding:7px 12px;background:#e6be6119;color:var(--yellow,#e6be61);font-size:12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.dash-empty{color:var(--muted,#a2a2a7);padding:14px;margin:0}
.dash-grid{display:grid;grid-template-columns:repeat(var(--columns),minmax(0,1fr));grid-auto-rows:64px;gap:10px;position:relative}
.dash-widget{display:flex;flex-direction:column;min-width:0;min-height:0;background:#202022;border:1px solid var(--border,#323234);border-radius:9px;overflow:hidden;position:relative}
.dash-widget>header{flex:none;display:flex;align-items:center;gap:6px;padding:7px 11px;border:0;font-weight:550;font-size:13px}
.dash-widget>.dash-body{flex:1;min-height:0;overflow:auto;padding:0 6px 6px}
.dash-edit .dash-widget>header{cursor:grab;touch-action:none;user-select:none;background:#ffffff0a}
.dash-edit .dash-widget.dash-moving{opacity:.85;box-shadow:0 0 0 2px #8db7fb;z-index:2}
.dash-widget .dash-handle{position:absolute;right:0;bottom:0;width:20px;height:20px;cursor:nwse-resize;touch-action:none;background:linear-gradient(135deg,transparent 55%,#8a8a90 55%,#8a8a90 62%,transparent 62%,transparent 74%,#8a8a90 74%,#8a8a90 81%,transparent 81%)}
.dash-widget .dash-tool{padding:1px 7px;font-size:12px}
.dash-row{display:flex;align-items:center;gap:8px;width:100%;padding:6px 7px;border:0;border-radius:6px;background:none;color:inherit;font:inherit;text-align:left;text-decoration:none;min-width:0}
button.dash-row,a.dash-row{cursor:pointer}button.dash-row:hover,a.dash-row:hover{background:#ffffff0d}
.dash-row>:last-child:not(:first-child){margin-left:auto;flex:none}.dash-row>.dash-button{flex:none}.dash-row>.dash-button+.dash-quiet{margin-left:0!important;flex:1!important}
.dash-dot{width:8px;height:8px;border-radius:50%;flex:none;background:#87878c}
.dash-dot.running,.dash-dot.succeeded,.dash-dot.completed,.dash-dot.done,.dash-dot.resumed{background:var(--green,#7acda2)}.dash-dot.failed,.dash-dot.lost,.dash-dot.conflict{background:var(--red,#ff9185)}
.dash-dot.unknown,.dash-dot.waiting,.dash-dot.question,.dash-dot.approval,.dash-dot.limit,.dash-dot.unconfirmed,.dash-dot.answer,.dash-dot.paused{background:var(--yellow,#e6be61)}
.dash-meter{display:grid;grid-template-columns:minmax(0,1fr) 72px 40px;gap:8px;align-items:center;padding:3px 7px;font-size:12px}
.dash-meter meter{width:100%;height:8px}
.dash-narrow .dash-grid{display:flex;flex-direction:column}.dash-narrow .dash-widget{min-height:150px;flex:none}.dash-narrow .dash-handle{display:none}.dash-narrow .dash-widget>.dash-body{max-height:60vh}
.dash-code{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px;height:100%}
.dash-code>textarea{width:100%;height:100%;min-height:260px;resize:none;font:12px/1.6 ui-monospace,Menlo,monospace;tab-size:2;white-space:pre;overflow:auto}
.dash-code>div{overflow:auto;min-width:0}
.dash-narrow .dash-code{grid-template-columns:minmax(0,1fr)}
.dash-list{list-style:none;margin:8px 0;padding:0;max-height:42vh;overflow:auto}
.dash-list li{padding:6px 2px;border-bottom:1px solid #ffffff12;overflow-wrap:anywhere;font-size:12.5px}
.dash-list code{font:12px ui-monospace,monospace;color:#c8c8ce}
.dash-error{color:var(--red,#ff9185)}.dash-warning{color:var(--yellow,#e6be61)}
.dash-dialog{color:#e7e7e8;background:#222225;border:1px solid #ffffff24;border-radius:11px;padding:20px;width:min(560px,92vw);max-height:86vh;overflow:auto;font:13px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
.dash-dialog::backdrop{background:#0009}.dash-dialog h2{margin:0 0 10px;font-size:16px}.dash-dialog h3{margin:14px 0 4px;font-size:13px}
.dash-dialog p{margin:6px 0}.dash-sample{zoom:.6;max-height:420px;overflow:auto;border:1px solid #ffffff1a;border-radius:9px;padding:10px}
.dash-field{display:grid;gap:4px;margin:10px 0}.dash-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;margin-top:16px}
.dash-scheme{display:flex;gap:6px;min-height:300px;height:60vh}
.dash-scheme .dash-split{display:flex;gap:6px;min-width:0;min-height:0}.dash-scheme .dash-split[data-split=column]{flex-direction:column}
.dash-group{position:relative;border:1px solid #4a4a4f;border-radius:8px;background:#202022;padding:8px;display:flex;flex-wrap:wrap;align-content:flex-start;gap:6px;min-width:0;min-height:0;overflow:auto}
.dash-group[data-drop]{outline:2px dashed #8db7fb;outline-offset:-3px}
.dash-group[data-drop=left]{box-shadow:inset 40px 0 #8db7fb44}.dash-group[data-drop=right]{box-shadow:inset -40px 0 #8db7fb44}
.dash-group[data-drop=above]{box-shadow:inset 0 40px #8db7fb44}.dash-group[data-drop=below]{box-shadow:inset 0 -40px #8db7fb44}
.dash-chip{touch-action:none;user-select:none;cursor:grab;background:#38383d;border:1px solid #ffffff1c;border-radius:6px;padding:4px 9px;color:inherit;font:inherit}
.dash-chip.missing{opacity:.55;border-style:dashed}
.dash-card{border:1px solid var(--border,#323234);background:#202022;border-radius:9px;padding:12px 14px;margin-bottom:10px;max-width:860px}
.dash-card header{display:flex;align-items:center;gap:8px;margin-bottom:4px;padding:0;border:0}.dash-card h3{margin:0;font-size:13.5px;font-weight:600}
.dash-card .dash-text{white-space:pre-wrap;overflow-wrap:anywhere;margin:8px 0;max-height:300px;overflow:auto;line-height:1.6}
.dash-card textarea{width:100%;min-height:58px;resize:vertical;margin-top:8px}
.dash-card.settled{opacity:.72}
.dash-file{max-width:690px;padding:12px clamp(4px,2vw,36px)}.dash-file .dash-actions{justify-content:flex-start}
.dash-card .dash-actions{justify-content:flex-start;margin-top:10px}
.dash-graph{flex:1;min-height:0;display:flex}.dash-canvas{flex:1;min-width:0;overflow:auto;background:#19191a}
.dash-canvas svg{display:block}
.dash-canvas text{fill:#e7e7e8;font:12.5px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;pointer-events:none}
.dash-canvas text.sub{fill:#a2a2a7;font-size:11px}.dash-canvas text.head{font-weight:600;fill:#bdbdc3}
.dash-canvas .node{cursor:pointer;outline:none}.dash-canvas .node rect{fill:#29292c;stroke:#4b4b51}.dash-canvas .node.checkout rect{fill:#21282d;stroke:#53656f;stroke-dasharray:4 3}
.dash-canvas .node.faint{opacity:.5}.dash-canvas .node:focus-visible rect,.dash-canvas .node.selected rect{stroke:#8db7fb;stroke-width:2}
.dash-canvas .picked .node:not(.near){opacity:.28}.dash-canvas .picked .edge:not(.near){opacity:.07}
.dash-canvas .edge{fill:none;stroke-width:1.4}.dash-canvas .edge.created{stroke:#8e8e96}.dash-canvas .edge.talks{stroke:#c39bf2;stroke-dasharray:6 4}.dash-canvas .edge.talks.silent{stroke-dasharray:2 5;opacity:.6}.dash-canvas .edge.uses{stroke:#6da9c4;stroke-dasharray:2 4;opacity:.55}
.dash-canvas .edge.near{stroke-width:2.2;opacity:1}
.dash-side{flex:none;width:272px;overflow:auto;border-left:1px solid var(--border,#323234);padding:14px}
.dash-side h3{margin:0 0 6px;font-size:14px}.dash-side div>h3{margin:16px 0 4px;font-size:12px}.dash-side dl{display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 10px;margin:10px 0}.dash-side dt{color:var(--muted,#a2a2a7)}.dash-side dd{margin:0;overflow-wrap:anywhere}
.dash-line{display:inline-block;width:20px;border-top:2px solid #8e8e96}.dash-line.talks{border-top:2px dashed #c39bf2}.dash-line.uses{border-top:2px dotted #6da9c4}
.dash-hidden{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
@container (max-width:640px){.dash-graph{flex-direction:column}.dash-side{width:auto;max-height:42%;border-left:0;border-top:1px solid var(--border,#323234)}}
`;
/** Every panel root of this area. The style is added to the page once. */
export function area(root: HTMLElement) {
    if (!document.getElementById("dash-style")) document.head.append(h("style",{id:"dash-style"},css));
    root.classList.add("dash-root");
}
