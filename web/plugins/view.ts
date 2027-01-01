import { typedNotice, type ViewDomains } from "../../src/plugin/domain/index.js";
import { createIntent } from "../app/change";
import { RequestError, type App, type Panel, type Scope, type Send } from "../app/contract";
import { explain, explainLine, wasTold } from "../app/errors";
import { h, loading as loadingPart, notice, restFocus } from "../ui";
import "./words";

interface Choice { plugin: string; view: string; title: string }
interface Opened { html: string; tool: {name: string}; result: unknown; state: string[]; reading: string[]; revision: string; title: string; address: string }
/** `project`: the one that it belongs to, also while it says farewell because the user has gone to another one. */
interface Shown extends Opened { project: string }
interface Message { jsonrpc?: unknown; id?: string | number; method?: unknown; params?: Record<string,unknown>; result?: unknown; error?: unknown }

/** Standard names of MCP Apps and the colors of this page that they mean. */
const colors = [["background-primary","bg"],["background-secondary","bg-raised"],["text-primary","text"],["text-secondary","muted"],["border-primary","border"],["border-secondary","border-strong"],
    ["background-info","main"],["text-inverse","on-main"],["ring-primary","focus"],["text-success","green"],["text-warning","yellow"],["text-danger","red"]];
function lookOf(root: HTMLElement) {
    const place = getComputedStyle(root), theme = place.colorScheme.includes("light") ? "light" as const : "dark" as const;
    const variables = Object.fromEntries(colors.map(([name,own]) => ["--color-" + name,place.getPropertyValue("--" + own).trim()]));
    return {theme,styles:{variables:{...variables,"--font-sans":place.fontFamily}}};
}
/** Codes of JSON-RPC. The last one is for everything that CCC or the plugin refused. */
const noMethod = -32601, wrongInput = -32602, refusedCode = -32000;
class Refused extends Error { constructor(readonly code: number, readonly words: string) { super(words); } }
/** Time that a view has to save what was typed before another version takes its place. */
const farewell = 1500, slowFrame = 10000, patience = 60000;
const isLoopback = ({hostname}: URL) => /^((?:.*\.)?localhost\.?|127\.[\d.]+|\[::1?\]|\[::ffff:(?:7f[0-9a-f]{2}:[0-9a-f]{1,4}|0:0|127\.[\d.]+|0\.0\.0\.0)\]|0\.0\.0\.0)$/i.test(hostname);

const pause = (ms: number, signal: AbortSignal) => new Promise<void>(done => {
    if (signal.aborted) return done();
    const stop = () => { clearTimeout(timer); done(); };
    const timer = setTimeout(() => { signal.removeEventListener("abort",stop); done(); },ms);
    signal.addEventListener("abort",stop,{once:true});
});

/** Sends a change once. If its answer is lost, it asks what became of it. It never sends the change again. */
async function changeOnce(send: Send, call: object, signal: AbortSignal): Promise<unknown> {
    try { return await send("pluginChange",call); }
    catch (error) {
        if (!(error instanceof RequestError && error.code === "unconfirmed")) throw error;
        for (const end = Date.now() + patience; Date.now() < end && !signal.aborted; await pause(500,signal)) {
            try { await send("pluginOutcome",call); }
            catch (later) {
                if (later instanceof RequestError && later.code === "cancelled") throw later;
                if (later instanceof RequestError && later.code === "offline") {
                    if (signal.aborted) throw error;
                    continue;
                }
                throw error;
            }
            const done = "플러그인이 요청을 처리했지만 결과를 받지 못했습니다. 지금 상태를 확인하세요.";
            throw new RequestError("unconfirmed",done,undefined,{kind:"unsure",action:"pluginOutcome",original:done});
        }
        throw error;
    }
}

/** Shows a view of a plugin (MCP Apps). It runs under another address and reaches the tools of its own plugin only through here. */
export function mountPluginView(root: HTMLElement, app: App, {plugin,view,title}: Choice, first: Scope): Panel {
    let scope = first, leaving: Promise<void> | undefined, isMoving = false, visible = false, disposed = false, loading = false, again = false, ready = false, proxyReady = false, typed = false, asking = false, running = 0, asked = 0;
    const isLeaving = () => leaving !== undefined;
    let current: Shown | undefined, frame: HTMLIFrameElement | undefined, slow = 0, stopEvents: (() => void) | undefined;
    let lifetime = new AbortController(), looking = new AbortController(), recent: number[] = [];
    const ending = new AbortController();
    const answers = new Map<number,() => void>();

    const post = (message: object) => {
        if (frame && current) frame.contentWindow?.postMessage({jsonrpc:"2.0",...message},new URL(current.address).origin);
    };
    const tell = (method: string, params: object) => { if (ready) post({method,params}); };

    async function confirmLink(value: unknown, signal: AbortSignal) {
        const url = typeof value === "string" && URL.canParse(value) ? new URL(value) : undefined;
        if (!url || !/^https?:$/.test(url.protocol)) throw new Refused(wrongInput,"열 수 없는 주소입니다.");
        if (isLoopback(url)) {
            app.say("이 링크는 작업 컴퓨터에서만 열립니다: " + url.href,"error");
            throw new Refused(refusedCode,"작업 컴퓨터에서만 열립니다.");
        }
        if (isLeaving() || isMoving) throw new Refused(refusedCode,"숨은 화면은 요청할 수 없습니다.");
        // A second question would take the key that was meant for the first.
        if (asking) throw new Refused(refusedCode,"다른 링크를 열지 묻고 있습니다. 답한 뒤 다시 시도하세요.");
        asking = true;
        try {
            if (!await app.confirm({title:"링크를 열까요?",text:title + " 화면이 열려는 주소입니다.\n" + url.href,action:"열기",
                sudden:document.activeElement !== frame,signal:AbortSignal.any([signal,looking.signal])})) throw new Refused(refusedCode,"사용자가 열지 않았습니다.");
        } finally { asking = false; }
        window.open(url,"_blank","noopener,noreferrer");
        return {};
    }
    function callTool(shown: Shown, {name,arguments:input = {}}: Record<string,unknown>, signal: AbortSignal) {
        if (typeof name !== "string" || input === null || typeof input !== "object" || Array.isArray(input)) throw new Refused(wrongInput,"도구 이름과 입력을 확인하세요.");
        // A view that is about to be replaced saves its draft with the version that is there now.
        const {project} = shown, call = {project,plugin,...(isLeaving() ? {} : {revision:shown.revision}),tool:name,input};
        if (shown.reading.includes(name)) return app.request("pluginAsk",call,signal);
        return app.change({about:title,of:{project},shown:() => !signal.aborted,done:() => undefined,
            why:error => error instanceof RequestError && error.action === "pluginOutcome" ? error.original : undefined,
            run:send => createIntent().run("",requestId => changeOnce(send,{...call,requestId},ending.signal))}).then(({value}) => value);
    }
    async function limited<T>(work: () => Promise<T>): Promise<T> {
        const now = Date.now(), {signal} = lifetime;
        recent = recent.filter(at => now - at < 1000);
        // One that is asked to save what was typed may be out of sight already.
        if (!visible && !isLeaving()) throw new Refused(refusedCode,"숨은 화면은 요청할 수 없습니다.");
        if (running >= 8 || recent.length >= 30) throw new Refused(refusedCode,"요청이 너무 많습니다. 잠시 후 다시 시도하세요.");
        recent.push(now);
        running++;
        try { return await work(); }
        finally { if (!signal.aborted) running--; }
    }
    /** Everything a view may ask for. */
    function answer(shown: Shown, method: unknown, params: Record<string,unknown>): Promise<unknown> | object {
        const {signal} = lifetime;
        switch (method) {
            case "ping": return {};
            case "ui/initialize": return {protocolVersion:"2026-01-26",hostInfo:{name:"ccc",version:"0.1"},
                hostCapabilities:{openLinks:{},serverTools:{},serverResources:{}},
                hostContext:{...lookOf(root),...connected(),...size(),toolInfo:{tool:shown.tool},displayMode:"inline",availableDisplayModes:["inline"],locale:document.documentElement.lang || "ko",
                    timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,platform:"web",userAgent:"ccc"}};
            case "ui/open-link": return limited(() => confirmLink(params.url,signal));
            case "tools/call": return limited(async () => callTool(shown,params,signal));
            case "resources/read": return limited(() => {
                if (typeof params.uri !== "string" || !params.uri || params.uri.length > 1000) throw new Refused(wrongInput,"리소스 주소를 확인하세요.");
                return app.request("pluginRead",{project:shown.project,plugin,...(isLeaving() ? {} : {revision:shown.revision}),uri:params.uri},signal);
            });
            default: throw new Refused(noMethod,"CCC가 지원하지 않는 요청입니다.");
        }
    }
    async function respond(shown: Shown, {id,method,params}: Message) {
        const {signal} = lifetime;
        try {
            if (params !== undefined && (params === null || typeof params !== "object" || Array.isArray(params)))
                throw new Refused(wrongInput,"요청 형식을 확인하세요.");
            const result = await answer(shown,method,params ?? {});
            if (!signal.aborted) post({id,result});
        } catch (error) {
            if (signal.aborted) return;
            if (error instanceof Refused) {
                post({id,error:{code:error.code,message:error.words}});
                return;
            }
            if (error instanceof RequestError && error.code === "plugin-replaced" && !loading && !isLeaving()) void load();
            const explained = wasTold(error)
                ? (error instanceof RequestError
                    ? explain(new RequestError(error.code,error.original,error.details,{
                        kind:error.kind,incident:error.incident,uncertain:error.uncertain,action:error.action,about:error.about,original:error.original,
                    }))
                    : error instanceof DOMException && error.name === "AbortError"
                        ? undefined
                        : {title:"CCC 내부 오류",text:"화면에서 오류가 났습니다. 사용자의 잘못이 아닙니다. 계속되면 페이지를 새로고침하세요."})
                : explain(error);
            const words = explained ? explainLine(explained) : "취소했습니다.";
            post({id,error:{code:refusedCode,message:words,data:{code:(error as {code?: string}).code}}});
        }
    }
    function receive({source,origin,data}: MessageEvent<Message | null>) {
        if (!frame || !current || source !== frame.contentWindow || origin !== new URL(current.address).origin || !data || data.jsonrpc !== "2.0") return;
        const {id,method} = data;
        if (method === "ui/notifications/sandbox-proxy-ready") {
            // Also after the page moved the frame, which loads it anew.
            proxyReady = true;
            ready = false;
            clearTimeout(slow);
            tellLoss(true);
            post({method:"ui/notifications/sandbox-resource-ready",params:{html:current.html}});
        } else if (method === "ui/notifications/initialized") {
            proxyReady = true;
            ready = true;
            clearTimeout(slow);
            tell("ui/notifications/tool-input",{arguments:{}});
            tell("ui/notifications/tool-result",current.result as object);
        } else if (method === typedNotice) typed = true;
        else if (id !== undefined && method === undefined) answers.get(Number(id))?.();
        else if (id !== undefined) void respond(current,data);
    }
    window.addEventListener("message",receive);
    const isOffline = () => document.documentElement.hasAttribute("data-offline");
    const size = () => ({containerDimensions:{width:root.clientWidth,height:root.clientHeight}});
    const connected = () => ({"io.github.luxusio.ccc/online":!isOffline()});
    /** The last state stays readable without a connection, but nobody should take it for the present one. */
    const dim = () => { if (frame) frame.style.opacity = isOffline() ? "0.55" : ""; };
    const page = new MutationObserver(() => {
        dim();
        tell("ui/notifications/host-context-changed",{...lookOf(root),...connected()});
    });
    page.observe(document.documentElement,{attributes:true,attributeFilter:["data-theme","data-offline"]});

    const sizes = new ResizeObserver(() => { if (visible) tell("ui/notifications/host-context-changed",size()); });
    sizes.observe(root);

    /** Lets the view save what was typed. It gets an answer to calls that it makes meanwhile. */
    function sayFarewell() {
        if (leaving) return leaving;
        if (!ready) return Promise.resolve();
        const id = --asked;
        return leaving = new Promise<void>(done => {
            const end = () => { clearTimeout(timer); answers.delete(id); done(); };
            const timer = setTimeout(end,farewell);
            answers.set(id,end);
            post({id,method:"ui/resource-teardown",params:{reason:"replaced"}});
        }).finally(() => { leaving = undefined; });
    }
    /** Only the view knows whether it saved what was typed. `isBack`: it is there again, so the user can look. */
    function tellLoss(isBack: boolean) {
        if (typed && !disposed) app.say("‘" + title + "’ 화면" + (isBack ? "을 다시 불러왔습니다. 입력하던 내용이 남아 있는지 확인하세요." : "이 닫혔습니다. 입력하던 내용이 저장되지 않았을 수 있습니다."));
        typed = false;
    }
    function clear(isBack = false) {
        tellLoss(isBack);
        lifetime.abort();
        lifetime = new AbortController();
        clearTimeout(slow);
        ready = false;
        proxyReady = false;
        running = 0;
        current = frame = undefined;
    }
    function showNotice(node: HTMLElement) {
        const active = document.activeElement;
        const inRoot = active instanceof HTMLElement && root.contains(active);
        const focusLabel = inRoot && active.tagName === "BUTTON" ? active.textContent?.trim() : undefined;
        root.replaceChildren(node);
        if (inRoot && visible) {
            const buttons = [...root.querySelectorAll<HTMLButtonElement>("button")];
            const target = (focusLabel ? buttons.find(b => b.textContent?.trim() === focusLabel) : undefined) ?? buttons[0];
            if (target) target.focus({preventScroll:true});
            else restFocus(root);
        }
    }
    function failed(error: unknown) {
        const shown = explain(error);
        if (!shown) return;
        const next = shown.next && {label:shown.next.label,run:() => app.open(shown.next!.panel,shown.next!.scope)};
        clear();
        // Whoever opens a view has entered nothing. What is wrong stands in the files of the plugin.
        const own = shown.kind === "input" ? {...shown,kind:"outside" as const,title:"플러그인 화면을 열지 못했습니다"} : shown;
        showNotice(h("div",{class:"panel-failed"},notice(own,{again:load,check:load,next})));
    }
    function armSlow() {
        clearTimeout(slow);
        if (!visible || disposed || ready || proxyReady || !frame) return;
        slow = window.setTimeout(() => {
            clear();
            showNotice(h("div",{class:"panel-failed"},notice({kind:"outside",title:"플러그인 화면을 열지 못했습니다",text:"다시 시도하거나 페이지를 새로고침하세요. CCC 서버가 다시 시작되면서 화면의 주소가 바뀌었을 수 있습니다."},{again:load})));
        },slowFrame);
    }
    function show(next: Shown) {
        const inRoot = root.contains(document.activeElement);
        clear(true);
        current = next;
        frame = document.createElement("iframe");
        // The frame has an address of its own. The view inside of it has none.
        frame.setAttribute("sandbox","allow-scripts allow-same-origin allow-forms");
        frame.referrerPolicy = "no-referrer";
        frame.title = next.title;
        frame.style.cssText = "display:block;width:100%;height:100%;border:0;background:transparent";
        frame.src = next.address;
        armSlow();
        dim();
        root.replaceChildren(frame);
        if (inRoot && visible) restFocus(root);
    }
    /** The plugin as it was when this was opened, without what only tells how it goes. */
    let known: {version: string; state?: string; crashed: boolean} | undefined, viewEpoch = 0, checkSeq = 0, appliedSeq = 0;
    let looked: Promise<unknown> = Promise.resolve();
    /** The server counts how often a plugin could not start. Only the user, or another version, takes one more of these attempts. */
    let stopped = false;
    async function installed() {
        const own = (await app.request<{plugins: {id: string; state?: string; active?: string; versions?: {approved?: boolean}[]; problem?: {code?: string; revision?: string}}[]}>("pluginList")).plugins.find(p => p.id === plugin);
        const {problem,output:_output,inUse:_inUse,state,waiting:_waiting,omitted:_omitted,doubtful:_doubtful,follow:_follow,versions,...rest} = own as Record<string,unknown> ?? {};
        const approvedVersions = Array.isArray(versions) ? versions.filter(v => (v as {approved?: boolean} | null)?.approved !== false) : versions;
        const config = approvedVersions === undefined ? rest : {...rest,versions:approvedVersions};
        const p = problem && typeof problem === "object" ? problem as {code?: unknown; revision?: unknown} : undefined;
        const crashed = !!own && own.state !== "disabled" && !!p
            && ["activation-failed","crashed"].includes(String(p.code))
            && (!p.revision || !own.active || p.revision === own.active);
        return {version:JSON.stringify(config),state:typeof state === "string" ? state : undefined,crashed};
    }
    /** Opening starts the server of the plugin, and a failed start is a change of the plugin too. Opened again for that, it would use up
     *  its attempts at once. So only another version, other settings or a switch count. */
    async function renew() {
        const epoch = viewEpoch, seq = ++checkSeq;
        // What it was before has to be known first, or the first failure looks like a change.
        await looked;
        if (disposed || !visible || epoch !== viewEpoch || seq !== checkSeq) return;
        const now = await installed().catch(() => undefined);
        if (now === undefined || disposed || !visible || epoch !== viewEpoch || seq !== checkSeq || seq < appliedSeq) return;
        appliedSeq = seq;
        if (!known) {
            known = now;
            if (!now.crashed) void load();
            return;
        }
        const sameConfig = now.version === known.version;
        const sameState = now.state === known.state;
        const sameCrashed = now.crashed === known.crashed;
        const justFailed = sameConfig && known.state !== "disabled" && now.crashed;
        known = {version:now.version,state:now.state,crashed:now.crashed};
        if (sameConfig && sameState && sameCrashed || justFailed) return;
        void load();
    }
    async function load() {
        // Something changed during a request, so its answer may be old already.
        again = loading;
        if (loading || isMoving || disposed || !visible) return;
        const {project} = scope;
        if (project === undefined) return;
        loading = true;
        if (!root.hasChildNodes()) root.replaceChildren(loadingPart());
        try {
            const next = await app.request<Opened>("pluginOpen",{project,plugin,view});
            stopped = false;
            if (known) known = {...known,crashed:false};
            if (disposed || again || !visible || isMoving || project !== scope.project) return;
            const isSame = current && next.revision === current.revision && next.address === current.address && next.html === current.html;
            if (isSame) {
                current!.result = next.result;
                tell("ui/notifications/tool-result",next.result as object);
                return;
            }
            looking.abort();
            if (visible && !disposed) looking = new AbortController();
            await sayFarewell();
            // What changed meanwhile is read again afterwards. Waiting for quiet could ask the old view forever.
            if (!disposed && !again && !isMoving && visible && project === scope.project) show({...next,project});
        } catch (error) {
            // A lost connection is no reason to take away what the user reads or types. The page says that it is lost.
            if (!disposed && !again && visible && project === scope.project) {
                stopped = error instanceof RequestError && ["activation-failed","crashed"].includes(error.code);
            }
            const isLost = error instanceof RequestError && error.code === "offline";
            if (!disposed && !again && visible && project === scope.project && !(isLost && current)) failed(error);
        } finally {
            loading = false;
            if (again) void load();
        }
    }
    /** The user has gone to another project. The view of the earlier one is out of sight at once, but saves what was typed as it does for
     *  another version. */
    async function move() {
        stopped = false;
        again = loading;
        if (isMoving) return;
        isMoving = true;
        looking.abort();
        if (visible && !disposed) looking = new AbortController();
        const hadFocus = root.contains(document.activeElement);
        if (frame) {
            frame.style.display = "none";
            root.append(loadingPart());
            if (hadFocus && visible) restFocus(root);
        }
        await sayFarewell();
        isMoving = false;
        if (disposed) return;
        const inRoot = root.contains(document.activeElement);
        clear();
        if (visible && scope.project !== undefined) root.replaceChildren(loadingPart());
        else root.replaceChildren();
        if ((inRoot || hadFocus && document.activeElement === document.body) && visible) restFocus(root);
        void load();
    }
    return {
        setVisible(next) {
            if (next === visible || disposed) return;
            visible = next;
            stopEvents?.();
            stopEvents = undefined;
            if (!visible) { viewEpoch++; clearTimeout(slow); return looking.abort(); }
            looking = new AbortController();
            armSlow();
            stopEvents = app.onEvents(["plugin.state","plugin.changed"],(events,gap) => {
                if (gap) return void (stopped ? renew() : load());
                if (events.some(e => e.type === "plugin.changed" && (e.data?.plugin === undefined || e.data.plugin === plugin))) void renew();
                const uris = new Set(events.filter(e => e.type === "plugin.state" && e.data?.plugin === plugin).map(e => String(e.data?.uri)));
                for (const uri of uris) if (current?.state.includes(uri)) tell("io.github.luxusio.ccc/notifications/state-changed",{uri});
            });
            // Something may have changed while nobody looked.
            if (stopped) return void renew();
            const epoch = viewEpoch, seq = ++checkSeq;
            looked = installed().then(now => {
                if (disposed || !visible || epoch !== viewEpoch || seq < appliedSeq) return;
                appliedSeq = seq;
                known = now;
            },() => undefined);
            void load();
        },
        setScope(next) {
            const isOther = next.project !== scope.project;
            scope = next;
            if (isOther) void move();
        },
        dispose() {
            // Best effort: the page takes the frame away at once.
            if (ready) post({id:--asked,method:"ui/resource-teardown",params:{reason:"closed"}});
            disposed = true;
            viewEpoch++;
            ending.abort();
            looking.abort();
            for (const end of [...answers.values()]) end();
            window.removeEventListener("message",receive);
            page.disconnect();
            sizes.disconnect();
            stopEvents?.();
            clear();
            root.replaceChildren();
        },
    };
}
