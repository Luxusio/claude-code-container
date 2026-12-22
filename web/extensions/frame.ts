import { RequestError, type App, type Panel, type Scope } from "../app/contract";
import { explain } from "../app/errors";
import { button, h, loading as loadingPart, notice } from "../ui";
import "./words";

interface Page { html: string; revision: string; name: string; queries: string[] }
export type PageChoice = {
    extension: string;
    scope?: Scope;
    /** Settings of this widget in the layout. Never secrets. */
    settings?: Record<string, unknown>;
} & ({/** File name from the `page` of a widget. */ page: string} | {/** Full ID. Every version names the file of a panel itself. */ panel: string});

/** Colors of the page that an extension may use, as `--ccc-<name>`. Named in doc/extension/GUIDE__extensions.md. */
const colors = ["bg","bg-raised","text","muted","border","border-strong","main","on-main","focus","green","yellow","red"];
/** The look of the place where the frame is. A widget can lie in a dark part of a light page. */
function lookOf(root: HTMLElement) {
    const place = getComputedStyle(root), scheme = place.colorScheme.includes("light") ? "light" : "dark";
    const values = colors.map(name => "--ccc-" + name + ":" + place.getPropertyValue("--" + name).trim());
    return {scheme,css:":root{color-scheme:" + scheme + ";color:var(--ccc-text);" + values.join(";") + "}"};
}

// Runs first inside the frame, right behind the style with the look. The page only ever sees this port.
// While CCC moves the frame, the browser does not draw it for a moment. If the frame notices that, it takes the focus from
// the field in it, and nobody outside can see or undo that. A field that is left in any other way is left while the page is
// drawn. A new observer reports as soon as the page has a size again. The path names the field also inside a web component.
const bridge = `(()=>{const look=document.currentScript.previousElementSibling;
let port,next=0;const waiting=new Map(),queued=[],listeners=new Set();let context={scope:{},settings:{}};
const send=m=>port?port.postMessage(m):queued.push(m);
const fire=()=>{for(const l of listeners)l(context)};
addEventListener("message",function init(e){if(port||e.source!==parent||!e.ports[0])return;
port=e.ports[0];context=e.data.context;look.textContent=e.data.look;removeEventListener("message",init);
port.onmessage=({data})=>{if(data.n){const w=waiting.get(data.n);waiting.delete(data.n);
if(w)data.error?w.no(Object.assign(new Error(data.error.message),{code:data.error.code})):w.ok(data.value)}
else if(data.look)look.textContent=data.look;else{context=data.context;fire()}};
for(const m of queued.splice(0))port.postMessage(m);fire()});
addEventListener("input",()=>send({typed:true}),{once:true,capture:true});
const root=document.documentElement;
addEventListener("focusout",e=>{if(root.checkVisibility())return;const field=e.composedPath()[0];
new ResizeObserver((_,shown)=>{shown.disconnect();
if(document.hasFocus()&&document.activeElement===document.body)field.focus({preventScroll:true})}).observe(root)},true);
window.ccc=Object.freeze({query:(name,parameters)=>new Promise((ok,no)=>{const n=++next;waiting.set(n,{ok,no});send({n,name,parameters})}),
onRefresh:l=>{listeners.add(l);return()=>listeners.delete(l)},get scope(){return context.scope},get settings(){return context.settings}})})()`;

function documentOf(html: string, look: string) {
    // DOMParser runs nothing. The frame inherits the policy of this page, so its scripts need the same nonce.
    const page = new DOMParser().parseFromString(html,"text/html");
    const random = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),b => b.toString(16)).join("");
    const nonce = document.querySelector<HTMLScriptElement>("script[nonce]")?.nonce || random();
    // The page can read its nonce. This second policy allows inline scripts only, so the nonce loads nothing from elsewhere.
    const policy = h("meta",{httpEquiv:"Content-Security-Policy",
        content:"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:"});
    page.head.prepend(policy,h("style",{textContent:look}),h("script",{textContent:bridge}));
    for (const script of page.querySelectorAll("script")) script.setAttribute("nonce",nonce);
    const bytes = new TextEncoder().encode("<!doctype html>" + page.documentElement.outerHTML);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i,i + 32768));
    // A data address has an origin of its own and, unlike srcdoc, does not reveal the private address of this page.
    return "data:text/html;charset=utf-8;base64," + btoa(binary);
}

/** Shows a page of an extension. It gets answers to declared read queries and nothing else. */
export function mountExtensionPage(root: HTMLElement, app: App, choice: PageChoice): Panel {
    const {extension} = choice, wanted = "panel" in choice ? {panel:choice.panel} : {page:choice.page};
    let scope = choice.scope ?? {}, visible = false, disposed = false, loading = false, again = false, typed = false, running = 0;
    let current: Page | undefined, port: MessagePort | undefined, stopEvents: (() => void) | undefined, lifetime = new AbortController();
    let recent: number[] = [], shownLook = "";
    const context = () => ({scope:{...scope},settings:{...choice.settings}});

    function clear() {
        lifetime.abort();
        lifetime = new AbortController();
        port?.close();
        port = undefined;
        current = undefined;
        running = 0;
        if (typed && !disposed) app.say("확장 화면을 다시 불러왔습니다. 그 화면에 입력하던 내용은 남지 않습니다.");
        typed = false;
    }
    /** In place of the page. */
    function instead(...content: Node[]) {
        clear();
        root.replaceChildren(h("div",{class:"panel-failed"},...content));
    }
    function failed(error: unknown) {
        const shown = explain(error);
        if (!shown) return;
        const next = shown.next && {label:shown.next.label,run:() => app.open(shown.next!.panel,shown.next!.scope)};
        instead(notice(shown,{again:load,check:load,next}));
    }
    /** The look changed while the page stays. Its own input must not be lost, so it does not load anew. */
    function recolor() {
        const frame = root.querySelector("iframe"), {scheme,css} = lookOf(root);
        if (!frame || css === shownLook) return;
        shownLook = css;
        frame.style.colorScheme = scheme;
        port?.postMessage({look:css});
    }
    // The page says its theme here. A setting, the system or another tab may change it.
    const themes = new MutationObserver(recolor);
    themes.observe(document.documentElement,{attributes:true,attributeFilter:["data-theme"]});
    /** The words of the extension itself, if it is no failure of CCC. */
    function wordsOf(error: unknown) {
        const own = error instanceof RequestError && error.kind !== "defect" ? error.original : "";
        return own || (explain(error)?.text ?? "");
    }
    async function answer(target: MessagePort, shown: Page, signal: AbortSignal, data: unknown) {
        const {n,name,parameters} = (data ?? {}) as {n?: unknown; name?: unknown; parameters?: unknown};
        if (typeof n !== "number") return;
        const refuse = (code: string, text: string) => target.postMessage({n,error:{code,message:text}});
        if (typeof name !== "string" || !shown.queries.includes(name)) return refuse("permission-denied","이 화면에 허용되지 않은 조회입니다.");
        const now = Date.now();
        recent = recent.filter(at => now - at < 1000);
        if (running >= 8 || recent.length >= 30) return refuse("busy","조회가 너무 많습니다. 잠시 후 다시 시도하세요.");
        recent.push(now);
        running++;
        try {
            const {value} = await app.request<{value: unknown}>("extensionQuery",{extension,revision:shown.revision,query:name,...(parameters === undefined ? {} : {parameters})},signal);
            if (!signal.aborted) target.postMessage({n,value});
        } catch (error) {
            if (signal.aborted) return;
            const code = error instanceof RequestError ? error.code : "failed";
            if (code === "extension-replaced") return void load();
            refuse(code,wordsOf(error));
        } finally { if (!signal.aborted) running--; }
    }
    function show(next: Page) {
        clear();
        current = next;
        const frame = document.createElement("iframe"), {scheme,css} = lookOf(root);
        shownLook = css;
        frame.setAttribute("sandbox","allow-scripts");
        frame.referrerPolicy = "no-referrer";
        frame.title = next.name;
        frame.style.cssText = "display:block;width:100%;height:100%;border:0;background:transparent;color-scheme:" + scheme;
        let place: Window | null = null;
        frame.onload = () => {
            // A second load in the same place means that the page left its own document. A frame that was put in
            // another place of the page starts there anew: a new window, with the document it was given.
            if (frame.contentWindow === place) return instead(notice({kind:"state",title:"확장 화면을 닫았습니다",text:"화면이 다른 주소로 이동하려고 했습니다."}),
                h("div",{class:"ui-actions"},button("다시 열기",load)));
            if (place) {
                clear();
                current = next;
            }
            place = frame.contentWindow;
            const channel = new MessageChannel(), {signal} = lifetime;
            port = channel.port1;
            port.onmessage = ({data}: MessageEvent<{n?: number; typed?: boolean} | undefined>) => {
                if (data?.typed) typed = true;
                else if (visible) void answer(channel.port1,next,signal,data);
                else channel.port1.postMessage({n:data?.n,error:{code:"hidden",message:"숨은 화면은 조회할 수 없습니다."}});
            };
            frame.contentWindow!.postMessage({context:context(),look:shownLook},"*",[channel.port2]);
        };
        frame.src = documentOf(next.html,css);
        root.replaceChildren(frame);
    }
    async function load() {
        // Something changed during a request, so its answer may be old already.
        again = loading;
        if (loading || disposed) return;
        loading = true;
        if (!root.hasChildNodes()) root.replaceChildren(loadingPart());
        try {
            const next = await app.request<Page>("extensionPage",{extension,...wanted});
            if (disposed || again) return;
            if (next.revision === current?.revision) port?.postMessage({context:context()});
            else show(next);
        } catch (error) {
            if (!disposed && !again) failed(error);
        } finally {
            loading = false;
            if (again) void load();
        }
    }
    return {
        setVisible(next) {
            if (next === visible || disposed) return;
            visible = next;
            stopEvents?.();
            stopEvents = undefined;
            if (!visible) return;
            stopEvents = app.onEvents(["extension.changed","session.started","session.ended"],(events,gap) => {
                if (gap || events.some(e => e.type === "extension.changed" && e.data?.extension === extension)) void load();
                else if (events.some(e => e.type !== "extension.changed")) port?.postMessage({context:context()});
            });
            void load(); // Something may have changed while nobody looked.
        },
        setScope(next) { scope = next; if (visible) port?.postMessage({context:context()}); },
        dispose() {
            disposed = true;
            themes.disconnect();
            stopEvents?.();
            clear();
            root.replaceChildren();
        },
    };
}
