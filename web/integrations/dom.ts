type Child = Node | string | undefined | false | null;
type Props<K extends keyof HTMLElementTagNameMap> = Partial<Omit<HTMLElementTagNameMap[K],"style">>;
/** Text always becomes a text node. Titles of issues are written by strangers. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props<K> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
    const element = document.createElement(tag);
    Object.assign(element,props as object);
    for (const child of children) if (child) element.append(child);
    return element;
}
export const button = (text: string, onclick: () => void, className = "") => h("button",{type:"button",className,onclick},text);
export const field = (text: string, control: HTMLElement, help?: string) => h("label",{className:"ig-field"},h("span",{},text),control,help ? h("small",{},help) : undefined);
export const input = (value: string, change: (value: string) => void, props: Props<"input"> = {}) =>
    h("input",{type:"text",value,spellcheck:false,oninput:e => change((e.target as HTMLInputElement).value),...props});
export function select<T extends string>(value: T | "", options: [T | "",string][], change: (value: T | "") => void, label?: string) {
    const element = h("select",{onchange:() => change(element.value as T | ""),...(label ? {ariaLabel:label} : {})},
        // A value that no longer exists stays visible instead of silently becoming the first one.
        ...(options.some(([v]) => v === value) ? options : [[value,"없어진 항목"] as [T | "",string],...options]).map(([v,text]) => h("option",{value:v},text)));
    element.value = value;
    return element;
}
export const check = (text: string, checked: boolean, change: (value: boolean) => void) =>
    h("label",{className:"ig-check"},h("input",{type:"checkbox",checked,onchange:e => change((e.target as HTMLInputElement).checked)}),text);
export function link(text: string, address: string) {
    let safe = false;
    try { safe = ["https:","http:"].includes(new URL(address).protocol); } catch { /* shown as text */ }
    return safe ? h("a",{href:address,target:"_blank",rel:"noopener noreferrer"},text) : h("span",{},text);
}

const css = `
.ccc-integrations{height:100%;overflow:auto;padding:16px 20px;box-sizing:border-box;font-size:13px;line-height:1.5;container-type:inline-size}
.ccc-integrations *{box-sizing:border-box}
.ccc-integrations h3{font-size:14px;margin:20px 0 8px}
.ccc-integrations p{margin:6px 0;color:var(--muted,#a2a2a7);overflow-wrap:anywhere}
.ccc-integrations :is(input:not([type=checkbox]),select,textarea){width:100%;min-width:0;padding:6px 8px;border:1px solid var(--border,#414144);border-radius:6px;background:transparent;color:inherit;font:inherit}
.ccc-integrations option{background:#202022;color:#eee}
.ccc-integrations textarea{resize:vertical;font-family:ui-monospace,monospace}
.ccc-integrations button{padding:5px 10px;border:1px solid var(--border,#414144);border-radius:6px;background:#303033;color:#eee;font:inherit;cursor:pointer;white-space:nowrap}
.ccc-integrations button:hover{background:#444448}
.ccc-integrations button:disabled{opacity:.5;cursor:default}
.ccc-integrations button.ig-main{background:#2f5fa8;border-color:#2f5fa8}
.ccc-integrations button.ig-quiet{border-color:transparent;background:transparent;color:var(--muted,#a2a2a7)}
.ccc-integrations :focus-visible{outline:2px solid #8db7fb;outline-offset:1px}
.ccc-integrations a{color:#8db7fb}
.ccc-integrations .ig-tabs{display:flex;gap:4px;border-bottom:1px solid var(--border,#414144);margin-bottom:12px}
.ccc-integrations .ig-tabs button{border:0;border-bottom:2px solid transparent;border-radius:0;background:transparent}
.ccc-integrations .ig-tabs button[aria-selected=true]{border-color:#8db7fb}
.ccc-integrations .ig-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:8px 0}
.ccc-integrations .ig-grid+.ig-field{margin-top:10px}
.ccc-integrations .ig-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px}
.ccc-integrations .ig-field{display:grid;gap:3px;align-content:start}
.ccc-integrations .ig-field>span,.ccc-integrations small{color:var(--muted,#a2a2a7);font-size:12px}
.ccc-integrations .ig-check{display:inline-flex;gap:6px;align-items:center}
.ccc-integrations .ig-check:has([type=number]){white-space:nowrap}
.ccc-integrations .ig-check input[type=number]{width:80px}
.ccc-integrations .ig-card{border:1px solid var(--border,#414144);border-radius:8px;padding:12px;margin:10px 0}
.ccc-integrations .ig-base{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) auto;gap:6px;margin:6px 0}
.ccc-integrations .ig-item{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 12px;padding:10px 0;border-bottom:1px solid var(--border,#414144)}
.ccc-integrations .ig-item .ig-title{overflow-wrap:anywhere}
.ccc-integrations .ig-item .ig-title small{margin-left:8px}
.ccc-integrations .ig-item .ig-actions{display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end}
.ccc-integrations .ig-item .ig-wide{grid-column:1/-1;margin:0}
.ccc-integrations .ig-good{color:var(--green,#7acda2)} .ccc-integrations .ig-wait{color:var(--yellow,#e6be61)} .ccc-integrations .ig-bad{color:var(--red,#ff9185)}
.ccc-integrations details summary{cursor:pointer;color:var(--muted,#a2a2a7);margin:8px 0}
@container (max-width:480px){.ccc-integrations .ig-item{grid-template-columns:1fr}.ccc-integrations .ig-item .ig-actions{justify-content:flex-start}}
`;
let sheet: CSSStyleSheet | undefined;
/** Panels load on demand, so the styles travel with the code. */
export function styles() {
    if (sheet) return;
    sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets,sheet];
}
