import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import type { Ask } from "../../src/agent/application/asks.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = () => new Promise(r => setTimeout(r,20));
async function waitUntil(fn: () => void, ms = 2000) {
    const end = performance.now() + ms;
    for (;;) {
        try { fn(); return; }
        catch (err) { if (performance.now() >= end) throw err; await new Promise(r => setTimeout(r,15)); }
    }
}

function setupDom() {
    standInPage();
    const docEvents = new EventTarget();
    const body = inPage(document.body);
    const htmlEl = inPage(document.createElement("html"));
    Object.assign(document,{
        documentElement:htmlEl,
        addEventListener:docEvents.addEventListener.bind(docEvents),
        removeEventListener:docEvents.removeEventListener.bind(docEvents),
        dispatchEvent:docEvents.dispatchEvent.bind(docEvents),
        querySelector:(sel: string) => body.querySelector(sel),
        querySelectorAll:(sel: string) => body.querySelectorAll(sel),
        activeElement:body,
        hidden:false,
    });
    vi.stubGlobal("getComputedStyle",() => ({getPropertyValue:() => "",colorScheme:"dark",fontFamily:"sans-serif"}));
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
    vi.stubGlobal("HTMLButtonElement",StandInElement);
    vi.stubGlobal("HTMLDialogElement",StandInElement);
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("MutationObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    const win = Object.assign(new EventTarget(),{
        setTimeout:(...a: Parameters<typeof setTimeout>) => globalThis.setTimeout(...a),
        clearTimeout:(id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
        innerWidth:1000,
        innerHeight:800,
    });
    vi.stubGlobal("window",win);
    vi.stubGlobal("addEventListener",win.addEventListener.bind(win));
    vi.stubGlobal("removeEventListener",win.removeEventListener.bind(win));
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => { cb(); return 1; });
    vi.stubGlobal("cancelAnimationFrame",vi.fn());

    const enhance = (el: StandInElement): StandInElement => {
        Object.defineProperty(el,"classList",{get() {
            const names = () => (el.className || "").split(/\s+/).filter(Boolean);
            return {
                contains:(n: string) => names().includes(n),
                add:(...m: string[]) => { el.className = [...new Set([...names(),...m])].join(" "); },
                remove:(...l: string[]) => { el.className = names().filter(n => !l.includes(n)).join(" "); },
                toggle:(name: string, on?: boolean) => {
                    const has = names().includes(name), next = on === undefined ? !has : on;
                    el.className = [...names().filter(n => n !== name),...(next ? [name] : [])].join(" ");
                },
            };
        },configurable:true});
        Object.defineProperty(el,"isConnected",{
            get() {
                let cur: StandInElement | undefined = el;
                while (cur) { if (cur === body) return true; cur = (cur as unknown as {parent?: StandInElement}).parent; }
                return false;
            },
            set() {},
            configurable:true,
        });
        Object.defineProperty(el,"parentNode",{get:() => (el as unknown as {parent?: StandInElement}).parent ?? null,configurable:true});
        Object.defineProperty(el,"parentElement",{get:() => (el as unknown as {parent?: StandInElement}).parent ?? null,configurable:true});
        Object.defineProperty(el,"childNodes",{get:() => el.children,configurable:true});
        Object.defineProperty(el,"lastChild",{get:() => el.children.at(-1) ?? null,configurable:true});
        el.remove = () => {
            const p = (el as unknown as {parent?: StandInElement}).parent;
            if (p) {
                p.children = p.children.filter(c => c !== el);
                (el as unknown as {parent?: StandInElement}).parent = undefined;
            }
        };
        Object.assign(el.style,{
            setProperty:(k: string, v: string) => { el.style[k] = v; },
            removeProperty:(k: string) => { delete el.style[k]; },
        });
        (el as unknown as {scrollHeight: number}).scrollHeight = 500;
        (el as unknown as {clientHeight: number}).clientHeight = 200;
        (el as unknown as {scrollTop: number}).scrollTop = 300;
        (el as unknown as {value: string}).value = "";
        (el as unknown as {scrollIntoView: () => void}).scrollIntoView = () => undefined;
        el.focus = () => { (document as unknown as {activeElement: StandInElement}).activeElement = el; };
        return el;
    };
    enhance(body);
    enhance(htmlEl);
    const origCreate = document.createElement.bind(document);
    document.createElement = ((tag: string) => enhance(inPage(origCreate(tag)))) as typeof document.createElement;
    document.createElementNS = ((_ns: string, tag: string) => enhance(inPage(origCreate(tag)))) as typeof document.createElementNS;
    return {body,win};
}

describe("Pass 11 Wave B regressions", () => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("talk #1: reloaded definitively-failed message deletes locally offline without matching new transcript entries, while interrupted message stays unsure across double reload", async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        const written = await import("../../web/app/written.js");

        const persisted = new Map<string,unknown>();
        vi.spyOn(written,"take").mockImplementation(name => persisted.has(name) ? [persisted.get(name)] : []);
        vi.spyOn(written,"keep").mockImplementation((name,val) => {
            if (val === undefined) persisted.delete(name); else persisted.set(name,val);
        });
        vi.spyOn(written,"leave").mockImplementation(name => {
            const v = persisted.get(name);
            return v === undefined ? undefined : JSON.stringify(v);
        });
        vi.spyOn(written,"settled").mockResolvedValue(undefined);

        // Seed persisted room as if a previous tab had BOTH:
        //  (a) a definitively-failed message ("continue", at: 1000, failed: "...", no unsure)
        //  (b) an interrupted in-flight message ("in-flight", at: 1000, sent: false, no failed, no unsure)
        persisted.set("talk s1",{
            draft:"",
            files:[],
            own:[
                {id:"def-1",text:"continue",at:1000,sent:false,failed:"보내지 못했습니다. 명령입니다.",session:"s1"},
                {id:"mid-1",text:"in-flight",at:1000,sent:false,session:"s1"},
            ],
        });

        const unsayCalls: string[] = [];
        const s1 = {id:"s1",project:"p1",title:"S1",state:"running",source:"ccc",refs:{runtime:"claude"}};
        const app: App = {
            request:vi.fn((action: string, params?: {wait?: number}, signal?: AbortSignal) => {
                if (action === "talkRead") {
                    if (params?.wait && params.wait > 0) return new Promise((_res,rej) => { signal?.addEventListener("abort",() => rej(new RequestError("aborted","aborted"))); });
                    // Transcript already contains an identical "continue" entry at t=2000 -> def-1 MUST NOT falsely match or vanish!
                    return Promise.resolve({state:"v1",entries:[{id:"e-b",at:2000,kind:"user",text:"continue"}],listens:true,busy:false,said:[],entered:[]});
                }
                return Promise.resolve({});
            }) as App["request"],
            change:vi.fn(async ({run}) => ({value:await run(async (action: string, params?: {requestId?: string}) => {
                if (action === "talkUnsay") {
                    unsayCalls.push(params?.requestId ?? "");
                    throw new RequestError("offline","끊김",undefined,{kind:"outside"});
                }
                return {};
            }),told:false})) as App["change"],
            onEvents:() => () => undefined,
            say:vi.fn(),
            failed:vi.fn(),
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn(),
        };
        setPage({app,store:{session:() => s1,listed:() => "read",on:() => () => undefined},connection:{online:() => true,onChange:() => () => undefined}} as never);

        const {createTalk} = await import("../../web/talk/view.js");
        const talk = createTalk(app,{terminal:vi.fn(),changed:vi.fn()});
        body.append(inPage(talk.root));
        talk.show(s1 as never,true,false);

        // def-1 MUST still be rendered with 지우기 (not falsely consumed by transcript's "continue" at t=2000)!
        const ownCards = () => inPage(talk.root).all.filter(e => e.className.split(" ").includes("talk-own"));
        await waitUntil(() => {
            const texts = ownCards().map(e => e.textContent);
            expect(texts.some(t => t.includes("continue") && t.includes("명령입니다"))).toBe(true);
            expect(texts.some(t => t.includes("in-flight") && t.includes("CCC가 닫혀"))).toBe(true);
        });

        // Clicking 지우기 on def-1 deletes it locally WITHOUT calling talkUnsay (works offline)!
        const defCard = ownCards().find(e => e.textContent.includes("continue"))!;
        const delBtn = defCard.querySelectorAll("button").find(b => b.textContent === "지우기")!;
        delBtn.press();
        await waitUntil(() => {
            expect(ownCards().some(e => e.textContent.includes("continue"))).toBe(false);
        });
        expect(unsayCalls).toEqual([]);

        // Verify persisted roomOut for mid-1 now has unsure:true so a SECOND reload STILL treats mid-1 as unsure (never definitely failed)!
        const savedAfter = persisted.get("talk s1") as {own?: Array<{id: string; unsure?: boolean; failed?: string}>};
        const savedMid = savedAfter?.own?.find(o => o.id === "mid-1");
        expect(savedMid?.unsure).toBe(true);
        expect(savedMid?.failed).toContain("CCC가 닫혀");

        talk.dispose();
    });

    it("talk #2: retrying a reloaded interrupted message preserves original at and unsure:true even when retry fails offline", async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        const written = await import("../../web/app/written.js");

        const persisted = new Map<string,unknown>();
        vi.spyOn(written,"take").mockImplementation(name => persisted.has(name) ? [persisted.get(name)] : []);
        vi.spyOn(written,"keep").mockImplementation((name,val) => {
            if (val === undefined) persisted.delete(name); else persisted.set(name,val);
        });
        vi.spyOn(written,"leave").mockImplementation(name => {
            const v = persisted.get(name);
            return v === undefined ? undefined : JSON.stringify(v);
        });
        vi.spyOn(written,"settled").mockResolvedValue(undefined);

        // Reloaded interrupted message originally sent at t=1000
        persisted.set("talk s1",{
            draft:"",
            files:[],
            own:[{id:"m1",text:"hello",at:1000,sent:false,session:"s1"}],
        });

        const s1 = {id:"s1",project:"p1",title:"S1",state:"running",source:"ccc",refs:{runtime:"claude"}};
        const app: App = {
            request:vi.fn((action: string, params?: {wait?: number}, signal?: AbortSignal) => {
                if (action === "talkRead") {
                    if (params?.wait && params.wait > 0) return new Promise((_res,rej) => { signal?.addEventListener("abort",() => rej(new RequestError("aborted","aborted"))); });
                    return Promise.resolve({state:"v1",entries:[],listens:true,busy:false,said:[],entered:[]});
                }
                return Promise.resolve({});
            }) as App["request"],
            change:vi.fn(async ({run}) => ({value:await run(async (action: string) => {
                if (action === "talkSay") throw new RequestError("offline","끊김",undefined,{kind:"outside"});
                return {};
            }),told:false})) as App["change"],
            onEvents:() => () => undefined,
            say:vi.fn(),
            failed:vi.fn(),
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn(),
        };
        setPage({app,store:{session:() => s1,listed:() => "read",on:() => () => undefined},connection:{online:() => true,onChange:() => () => undefined}} as never);

        const {createTalk} = await import("../../web/talk/view.js");
        const talk = createTalk(app,{terminal:vi.fn(),changed:vi.fn()});
        body.append(inPage(talk.root));
        talk.show(s1 as never,true,false);

        await waitUntil(() => {
            expect(inPage(talk.root).querySelectorAll("button").some(b => b.textContent === "다시 보내기")).toBe(true);
        });
        const retryBtn = inPage(talk.root).querySelectorAll("button").find(b => b.textContent === "다시 보내기")!;
        retryBtn.press();
        await waitUntil(() => {
            const saved = persisted.get("talk s1") as {own?: Array<{id: string; at: number; unsure?: boolean; failed?: string}>};
            const m1 = saved?.own?.find(o => o.id === "m1");
            expect(m1?.failed).toContain("보내지 못했습니다");
            expect(m1?.at).toBe(1000);
            expect(m1?.unsure).toBe(true);
        });
        talk.dispose();
    });

    it("talk #3: disposing one createTalk instance preserves shared attachment blob URLs for sibling instances and revokes on final dispose without post-dispose leak", async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");

        let seq = 0;
        const created: string[] = [], revoked: string[] = [];
        vi.spyOn(URL,"createObjectURL").mockImplementation(() => { const u = "blob:pic-" + (++seq); created.push(u); return u; });
        vi.spyOn(URL,"revokeObjectURL").mockImplementation(u => { revoked.push(u); });

        const uploadResolvers: Array<(v: {path: string}) => void> = [];
        const s1 = {id:"s1",project:"p1",title:"S1",state:"running",source:"ccc",refs:{runtime:"claude"}};
        const app: App = {
            request:vi.fn((action: string, params?: {wait?: number}, signal?: AbortSignal) => {
                if (action === "talkRead") {
                    if (params?.wait && params.wait > 0) return new Promise((_res,rej) => { signal?.addEventListener("abort",() => rej(new RequestError("aborted","aborted"))); });
                    return Promise.resolve({state:"v1",entries:[],listens:true,busy:false,said:[],entered:[]});
                }
                return Promise.resolve({});
            }) as App["request"],
            change:vi.fn(),
            onEvents:() => () => undefined,
            say:vi.fn(),
            failed:vi.fn(),
            confirm:vi.fn(async () => true),
            select:vi.fn(),
            open:vi.fn(),
        };
        setPage({app,store:{session:() => s1,listed:() => "read",on:() => () => undefined},connection:{
            online:() => true,
            onChange:() => () => undefined,
            file:vi.fn(() => new Promise<{path: string}>(res => { uploadResolvers.push(res); })),
        }} as never);

        const {createTalk} = await import("../../web/talk/view.js");
        const viewA = createTalk(app,{terminal:vi.fn(),changed:vi.fn()});
        const viewB = createTalk(app,{terminal:vi.fn(),changed:vi.fn()});
        body.append(inPage(viewA.root),inPage(viewB.root));
        viewA.show(s1 as never,true,false);
        viewB.show(s1 as never,true,false);

        // Attach 2 images via viewA's drop handler:
        //   pic-1 finishes uploading BEFORE viewA disposes
        //   pic-2 finishes uploading AFTER viewA disposes (while viewB is still alive)
        const img1 = new File(["a"],"a.png",{type:"image/png"});
        const img2 = new File(["b"],"b.png",{type:"image/png"});
        inPage(viewA.root).dispatchEvent(Object.assign(new Event("drop",{bubbles:true,cancelable:true}),{dataTransfer:{files:[img1,img2]}}));
        expect(created).toEqual(["blob:pic-1","blob:pic-2"]);
        expect(uploadResolvers).toHaveLength(2);

        // Complete upload 1, then dispose viewA while viewB stays alive:
        uploadResolvers[0]({path:"/tmp/1/a.png"});
        await settle();
        viewA.dispose();
        await settle();
        // Neither blob URL may be revoked while viewB still holds the shared room!
        expect(revoked).toEqual([]);

        // Complete upload 2 AFTER viewA disposed (viewB still alive) -> registers into shared conversations.pictures!
        uploadResolvers[1]({path:"/tmp/2/b.png"});
        await settle();
        expect(revoked).toEqual([]);

        // Now dispose last instance viewB -> BOTH blob URLs are revoked cleanly with ZERO leak!
        viewB.dispose();
        await settle();
        expect(revoked.sort()).toEqual(["blob:pic-1","blob:pic-2"]);
    });

    it("talk #4 + bonus: askCard clears stale aside on draft fill and merges c.many picked options on IME compositionend", async () => {
        const {body} = setupDom();
        const written = await import("../../web/app/written.js");
        let onLeftCb: (() => void) | undefined;
        const leftData = new Map<string,unknown[]>();
        vi.spyOn(written,"onLeft").mockImplementation(fn => { onLeftCb = fn; return () => undefined; });
        vi.spyOn(written,"take").mockImplementation(name => {
            const list = leftData.get(name) ?? [];
            leftData.delete(name);
            return list;
        });
        vi.spyOn(written,"keep").mockImplementation(() => undefined);

        const {askCard} = await import("../../web/talk/ask.js");

        // 1) Single-choice: typing "custom", clicking "A", receiving cross-tab fill {picked:["B"], own:""}, then deselecting "B" must NOT resurrect "custom"!
        const ask1: Ask = {
            id:"ask-single",
            tool:"AskUserQuestion",
            about:{},
            choices:[{question:"어느 것?",many:false,options:[{label:"A"},{label:"B"}]}],
        } as Ask;
        const card1 = askCard(ask1,{decide:async () => true,terminal:vi.fn()});
        body.append(inPage(card1));
        const optionsOf = (card: HTMLElement) => inPage(card).all.filter(e => e.className.split(" ").includes("talk-option"));
        const input1 = inPage(card1).querySelector("input")! as StandInElement & {value: string};
        const btnA = optionsOf(card1).find(b => b.dataset.option === "A")!;
        const btnB = optionsOf(card1).find(b => b.dataset.option === "B")!;

        input1.value = "custom";
        input1.dispatchEvent(new Event("input"));
        btnA.press();
        expect(input1.value).toBe("");

        // Simulate cross-tab draft arrival triggering fill() while aside holds "custom"
        leftData.set("ask ask-single",[[["어느 것?",{picked:["B"],own:""}]]]);
        onLeftCb?.();
        // Local later pick ("A") wins in drafts.join(earlier, later), while fill() clears stale aside
        expect(btnA.getAttribute("aria-pressed")).toBe("true");
        expect(input1.value).toBe("");

        // Deselect A -> input1 MUST stay "" (never resurrect stale "custom")!
        btnA.press();
        expect(btnA.getAttribute("aria-pressed")).toBe("false");
        expect(input1.value).toBe("");

        // Also verify compositionend with pendingFill clears stale aside even when IME is cancelled (empty value)
        input1.value = "stale-ime";
        input1.dispatchEvent(new Event("input"));
        btnA.press();
        expect(input1.value).toBe("");
        input1.dispatchEvent(new Event("compositionstart"));
        leftData.set("ask ask-single",[[["어느 것?",{picked:["B"],own:""}]]]);
        onLeftCb?.();
        input1.dispatchEvent(new Event("compositionend"));
        expect(btnA.getAttribute("aria-pressed")).toBe("true");
        btnA.press();
        expect(input1.value).toBe("");

        // 2) Multi-choice (c.many: true): start IME composition, receive cross-tab draft picking "B", commit Korean text -> both "한글" and "B" stay!
        const ask2: Ask = {
            id:"ask-many",
            tool:"AskUserQuestion",
            about:{},
            choices:[{question:"여러 개?",many:true,options:[{label:"A"},{label:"B"}]}],
        } as Ask;
        const card2 = askCard(ask2,{decide:async () => true,terminal:vi.fn()});
        body.append(inPage(card2));
        const input2 = inPage(card2).querySelector("input")! as StandInElement & {value: string};
        const manyB = optionsOf(card2).find(b => b.dataset.option === "B")!;

        input2.dispatchEvent(new Event("compositionstart"));
        input2.value = "한글";
        input2.dispatchEvent(new Event("input"));
        leftData.set("ask ask-many",[[["여러 개?",{picked:["B"],own:"다른탭"}]]]);
        onLeftCb?.();
        input2.dispatchEvent(new Event("compositionend"));

        expect(input2.value).toBe("한글");
        expect(manyB.getAttribute("aria-pressed")).toBe("true");
    });
});
