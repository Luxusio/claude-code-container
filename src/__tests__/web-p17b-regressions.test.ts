import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clipText } from "../../web/app/text.js";
import type { Rows } from "../../web/app/written-rows.js";
import { cut } from "../talk/domain/entry.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

function hasLoneSurrogate(s: string): boolean {
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c >= 0xd800 && c <= 0xdbff) {
            const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
            if (next < 0xdc00 || next > 0xdfff) return true;
            i++;
        } else if (c >= 0xdc00 && c <= 0xdfff) {
            return true;
        }
    }
    return false;
}

interface ObserverRec {
    cb: MutationCallback;
    target?: Node;
    disconnected: boolean;
}

function setupDom() {
    standInPage();
    const body = inPage(document.body);
    const observers: ObserverRec[] = [];
    const docListeners: {type: string; capture: boolean}[] = [];

    const enhance = (el: StandInElement) => {
        Object.defineProperty(el,"tagName",{get() { return el.tag.toUpperCase(); },configurable:true});
        Object.defineProperty(el,"parentElement",{get() { return (el as unknown as {parent?: StandInElement}).parent ?? null; },configurable:true});
        Object.defineProperty(el,"isConnected",{
            get() {
                for (let cur: StandInElement | undefined = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent) {
                    if (cur === body) return true;
                }
                return false;
            },
            set() { /* derived from ancestor chain */ },
            configurable:true,
        });
        const origRemove = el.remove.bind(el);
        el.remove = () => {
            origRemove();
            (el as unknown as {parent?: StandInElement}).parent = undefined;
        };
        Object.defineProperty(el,"childNodes",{get() { return el.children; },configurable:true});
        Object.defineProperty(el,"childElementCount",{get() { return el.children.filter(c => typeof c !== "string").length; },configurable:true});
        Object.defineProperty(el,"firstElementChild",{get() { return el.children.find(c => typeof c !== "string") ?? null; },configurable:true});
        el.style = Object.assign(el.style,{setProperty:() => undefined,removeProperty:() => undefined});
        el.focus = () => { if (!el.isConnected) return; (document as unknown as {activeElement: unknown}).activeElement = el; };
        (el as unknown as {blur: () => void}).blur = () => { if ((document.activeElement as unknown) === el) (document as unknown as {activeElement: unknown}).activeElement = body; };
        (el as unknown as {click: () => void}).click = () => { el.dispatchEvent(new Event("click",{bubbles:true,cancelable:true})); };
        (el as unknown as {scrollIntoView: () => void}).scrollIntoView = () => undefined;
        const origDispatch = el.dispatchEvent.bind(el);
        el.dispatchEvent = (ev: Event) => {
            const orig = origDispatch(ev);
            const prop = (el as unknown as Record<string,unknown>)["on" + ev.type];
            if (typeof prop === "function") (prop as (e: Event) => void)(ev);
            return orig;
        };
        const origMatches = el.matches.bind(el);
        el.matches = (sel: string) => {
            if (sel === ":popover-open") return (el as unknown as {_popoverOpen?: boolean})._popoverOpen === true;
            return origMatches(sel);
        };
        const origQsa = el.querySelectorAll.bind(el);
        el.querySelectorAll = (sel: string) => {
            if (sel === ".ui-menu:popover-open") return el.all.filter(c => c.className.split(" ").includes("ui-menu") && (c as unknown as {_popoverOpen?: boolean})._popoverOpen === true);
            if (sel === ".ui-select") return el.all.filter(c => c.className.split(" ").includes("ui-select"));
            if (sel === '.ui-select[aria-expanded="true"]') return el.all.filter(c => c.className.split(" ").includes("ui-select") && c.getAttribute("aria-expanded") === "true");
            return origQsa(sel);
        };
        el.querySelector = (sel: string) => el.querySelectorAll(sel)[0] ?? null;
        (el as unknown as {showPopover: () => void}).showPopover = () => {
            const before = Object.assign(new Event("beforetoggle",{cancelable:true}),{newState:"open",oldState:"closed"});
            el.dispatchEvent(before);
            if (before.defaultPrevented) return;
            (el as unknown as {_popoverOpen?: boolean})._popoverOpen = true;
            el.dispatchEvent(Object.assign(new Event("toggle"),{newState:"open",oldState:"closed"}));
        };
        (el as unknown as {hidePopover: () => void}).hidePopover = () => {
            if (!(el as unknown as {_popoverOpen?: boolean})._popoverOpen) return;
            (el as unknown as {_popoverOpen?: boolean})._popoverOpen = false;
            el.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"closed",oldState:"open"}));
            el.dispatchEvent(Object.assign(new Event("toggle"),{newState:"closed",oldState:"open"}));
        };
        Object.defineProperty(el,"classList",{
            get() {
                const names = () => el.className.split(" ").filter(Boolean);
                return {
                    add:(...more: string[]) => { el.className = [...names(),...more].join(" "); },
                    remove:(...less: string[]) => { el.className = names().filter(n => !less.includes(n)).join(" "); },
                    toggle:(name: string, on?: boolean) => {
                        const has = names().includes(name), next = on === undefined ? !has : on;
                        el.className = [...names().filter(n => n !== name),...(next ? [name] : [])].join(" ");
                        return next;
                    },
                    contains:(name: string) => names().includes(name),
                };
            },
            configurable:true,
        });
        (el as unknown as {checkVisibility: () => boolean}).checkVisibility = () => {
            if (!el.isConnected) return false;
            for (let cur: StandInElement | null = el; cur; cur = (cur as unknown as {parent?: StandInElement}).parent ?? null) {
                if (cur.hidden) return false;
            }
            return true;
        };
        return el;
    };
    enhance(body);
    const docEvents = new EventTarget();
    const winTarget = new EventTarget();
    const origCreate = document.createElement.bind(document);
    const addDoc = (type: string, listener: EventListenerOrEventListenerObject | null, opts?: boolean | AddEventListenerOptions) => {
        const capture = typeof opts === "boolean" ? opts : !!opts?.capture;
        docListeners.push({type,capture});
        docEvents.addEventListener(type,listener,opts);
    };
    Object.assign(document,{
        activeElement:body,
        hidden:false,
        documentElement:enhance(inPage(document.createElement("html"))),
        querySelector:(sel: string) => body.querySelector(sel),
        querySelectorAll:(sel: string) => body.querySelectorAll(sel),
        createElement:(tag: string) => enhance(origCreate(tag) as unknown as StandInElement),
        addEventListener:addDoc,
        removeEventListener:docEvents.removeEventListener.bind(docEvents),
        dispatchEvent:docEvents.dispatchEvent.bind(docEvents),
    });
    class FakeMutationObserver {
        rec: ObserverRec;
        constructor(cb: MutationCallback) {
            this.rec = {cb,disconnected:false};
            observers.push(this.rec);
        }
        observe(target: Node) { this.rec.target = target; this.rec.disconnected = false; }
        disconnect() { this.rec.disconnected = true; }
    }
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLButtonElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
    vi.stubGlobal("MutationObserver",FakeMutationObserver);
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("getComputedStyle",() => ({colorScheme:"dark",fontFamily:"sans-serif",overflow:"",overflowY:"",overflowX:"",getPropertyValue:() => ""}));
    vi.stubGlobal("requestAnimationFrame",(cb: FrameRequestCallback) => { cb(0); return 0; });
    vi.stubGlobal("cancelAnimationFrame",() => undefined);
    vi.stubGlobal("addEventListener",winTarget.addEventListener.bind(winTarget));
    vi.stubGlobal("removeEventListener",winTarget.removeEventListener.bind(winTarget));
    vi.stubGlobal("window",Object.assign(winTarget,{innerWidth:1280,innerHeight:800,setTimeout:globalThis.setTimeout.bind(globalThis),clearTimeout:globalThis.clearTimeout.bind(globalThis)}));

    const triggerMutations = (records: Partial<MutationRecord>[] = [{}]) => {
        for (const o of [...observers]) {
            if (!o.disconnected) o.cb(records as MutationRecord[],{} as MutationObserver);
        }
    };
    return {body,observers,docListeners,triggerMutations};
}

describe("Pass 17 Wave 2 regressions", () => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

    it("clipText and talk domain cut() never split UTF-16 surrogate pairs", () => {
        expect(clipText("hello",0)).toBe("");
        expect(clipText("hello",-3)).toBe("");
        expect(clipText("hello",10)).toBe("hello");

        // Surrogate pair straddling max boundary: 9 ASCII + 2-unit emoji = 11 units; max 10 must return 9 ASCII chars.
        const straddle = "a".repeat(9) + "😀";
        const clipped = clipText(straddle,10);
        expect(clipped).toBe("a".repeat(9));
        expect(clipped.length).toBeLessThanOrEqual(10);
        expect(hasLoneSurrogate(clipped)).toBe(false);

        // Surrogate pair ending exactly at max boundary: 8 ASCII + 2-unit emoji = 10 units -> preserved intact.
        const exact = "a".repeat(8) + "😀";
        expect(clipText(exact,10)).toBe(exact);
        expect(hasLoneSurrogate(clipText(exact,10))).toBe(false);

        // Emoji-only string with odd limit.
        const emojis = "😀😀😀";
        expect(clipText(emojis,3)).toBe("😀");
        expect(hasLoneSurrogate(clipText(emojis,3))).toBe(false);

        // Talk domain cut() stays surrogate-safe when a surrogate pair straddles index length - 1.
        const talkStraddle = "x".repeat(78) + "😀" + "tail";
        const talkCut = cut(talkStraddle,80);
        expect(talkCut).toBe("x".repeat(78) + "…");
        expect(talkCut.length).toBeLessThanOrEqual(80);
        expect(hasLoneSurrogate(talkCut)).toBe(false);
        const talkFits = "x".repeat(77) + "😀" + "tail";
        expect(cut(talkFits,80)).toBe("x".repeat(77) + "😀…");
    });

    it("ui #2: setButton({label}) on blocked iconButton preserves aria-description even when blocked equals previous label", async () => {
        setupDom();
        const {iconButton,setButton} = await import("../../web/ui/atoms/button.js");
        // Critical bug trigger: blocked === oldLabel ("보내기") used to cause setTip() to wipe aria-description!
        const same = iconButton("up","보내기",() => undefined,{blocked:"보내기"});
        expect(same.getAttribute("aria-label")).toBe("보내기");
        expect(same.getAttribute("aria-description")).toBe("보내기");
        setButton(same,{label:"다시 보내기"});
        expect(same.getAttribute("aria-label")).toBe("다시 보내기");
        expect(same.getAttribute("aria-description")).toBe("보내기");

        const btn = iconButton("up","보내기",() => undefined,{blocked:"먼저 내용을 입력하세요."});
        expect(btn.getAttribute("aria-label")).toBe("보내기");
        expect(btn.getAttribute("aria-description")).toBe("먼저 내용을 입력하세요.");

        setButton(btn,{label:"다시 보내기"});
        expect(btn.getAttribute("aria-label")).toBe("다시 보내기");
        expect(btn.getAttribute("aria-description")).toBe("먼저 내용을 입력하세요.");

        // Clearing blocked still clears aria-description cleanly.
        setButton(btn,{blocked:""});
        expect(btn.getAttribute("aria-description")).toBeNull();

        // Non-blocked iconButton does not invent an aria-description when relabelled.
        const plain = iconButton("up","보내기",() => undefined);
        setButton(plain,{label:"재전송"});
        expect(plain.getAttribute("aria-label")).toBe("재전송");
        expect(plain.getAttribute("aria-description")).toBeNull();
    });

    it("ui #3: menu() blocks direct showPopover() when disabled/busy and auto-closes via MutationObserver when opener hides or detaches", async () => {
        const {body,triggerMutations} = setupDom();
        const {select} = await import("../../web/ui/molecules/select.js");
        const host = document.createElement("div");
        const opener = select([{value:"a",label:"항목 A"},{value:"b",label:"항목 B"}],{value:"a"});
        host.append(opener);
        body.append(inPage(host));
        const list = opener.popoverTargetElement as HTMLElement;

        // Blocked by aria-disabled -> direct showPopover() cancelled by beforetoggle!
        opener.setAttribute("aria-disabled","true");
        list.showPopover();
        expect(list.matches(":popover-open")).toBe(false);
        opener.removeAttribute("aria-disabled");

        // Blocked by aria-busy -> direct showPopover() cancelled by beforetoggle!
        opener.setAttribute("aria-busy","true");
        list.showPopover();
        expect(list.matches(":popover-open")).toBe(false);
        opener.removeAttribute("aria-busy");

        // Normal open succeeds, then hiding ancestor auto-closes & resets aria-expanded.
        list.showPopover();
        expect(list.matches(":popover-open")).toBe(true);
        expect(opener.getAttribute("aria-expanded")).toBe("true");
        host.hidden = true;
        triggerMutations([{target:host as unknown as Node}]);
        expect(list.matches(":popover-open")).toBe(false);
        expect(opener.getAttribute("aria-expanded")).toBe("false");

        // Reopen, then detach opener -> auto-closes & resets aria-expanded.
        host.hidden = false;
        list.showPopover();
        expect(list.matches(":popover-open")).toBe(true);
        opener.remove();
        triggerMutations([{target:host as unknown as Node}]);
        expect(list.matches(":popover-open")).toBe(false);
        expect(opener.getAttribute("aria-expanded")).toBe("false");
    });

    it("ui #1: suggest closes on hidden ancestor, detaches list on field removal, and registers outside pointerdown in bubble phase", async () => {
        const {body,docListeners,triggerMutations} = setupDom();
        const {suggest} = await import("../../web/ui/molecules/suggest.js");
        const host = document.createElement("div");
        const field = document.createElement("input");
        field.value = "";
        host.append(field);
        body.append(inPage(host));

        suggest(field,() => [{value:"alpha",label:"Alpha"}]);
        // Open suggestions via click (input requires isTrusted=true)
        field.click();
        const list = body.querySelector(".ui-menu:popover-open") as HTMLElement | null;
        expect(list).not.toBeNull();
        expect(field.getAttribute("aria-expanded")).toBe("true");

        // Verify outside pointerdown was registered in BUBBLE phase (not capture), preserving dialog.ts backdrop contract!
        const pdListeners = docListeners.filter(l => l.type === "pointerdown");
        expect(pdListeners.length).toBeGreaterThan(0);
        expect(pdListeners.every(l => l.capture === false)).toBe(true);

        // Hiding ancestor closes popover via MutationObserver.
        host.hidden = true;
        triggerMutations([{target:host as unknown as Node}]);
        expect(list!.matches(":popover-open")).toBe(false);
        expect(field.getAttribute("aria-expanded")).toBe("false");

        // Reopen and detach field -> closes popover AND removes orphan list from document.body!
        host.hidden = false;
        field.click();
        expect(list!.matches(":popover-open")).toBe(true);
        field.remove();
        triggerMutations([{target:host as unknown as Node}]);
        expect(list!.matches(":popover-open")).toBe(false);
        expect(list!.isConnected).toBe(false);
    });

    it("closeSelect and closePopoversIn close open popovers and reset aria-expanded synchronously", async () => {
        const {body,observers} = setupDom();
        const {closeSelect,select} = await import("../../web/ui/molecules/select.js");
        const {closePopoversIn} = await import("../../web/ui/molecules/float.js");
        const {suggest} = await import("../../web/ui/molecules/suggest.js");
        const host = document.createElement("div");
        const other = document.createElement("div");
        const s1 = select([{value:"a",label:"A"},{value:"b",label:"B"}],{value:"a"});
        const s2 = select([{value:"x",label:"X"}],{value:"x"});
        const sugField = document.createElement("input");
        sugField.value = "";
        host.append(s1,sugField);
        other.append(s2);
        body.append(inPage(host),inPage(other));
        suggest(sugField,() => [{value:"alpha",label:"Alpha"}]);

        (s1.popoverTargetElement as HTMLElement).showPopover();
        expect(s1.getAttribute("aria-expanded")).toBe("true");
        closeSelect(s1);
        expect((s1.popoverTargetElement as HTMLElement).matches(":popover-open")).toBe(false);
        expect(s1.getAttribute("aria-expanded")).toBe("false");

        // closePopoversIn closes open selects and suggests inside host, cleaning up suggest's MutationObserver & aria-expanded, without touching other!
        (s1.popoverTargetElement as HTMLElement).showPopover();
        (s2.popoverTargetElement as HTMLElement).showPopover();
        sugField.click();
        expect(sugField.getAttribute("aria-expanded")).toBe("true");
        const sugList = [...body.querySelectorAll(".ui-menu:popover-open")].find(el => (el as unknown as HTMLElement).id === sugField.getAttribute("aria-controls")) as unknown as HTMLElement;
        expect(sugList).toBeDefined();
        const sugObs = observers.at(-1)!;
        expect(sugObs.disconnected).toBe(false);
        closePopoversIn(host);
        expect((s1.popoverTargetElement as HTMLElement).matches(":popover-open")).toBe(false);
        expect(s1.getAttribute("aria-expanded")).toBe("false");
        expect(sugList.matches(":popover-open")).toBe(false);
        expect(sugField.getAttribute("aria-expanded")).toBe("false");
        expect(sugObs.disconnected).toBe(true);
        expect((s2.popoverTargetElement as HTMLElement).matches(":popover-open")).toBe(true);
        expect(s2.getAttribute("aria-expanded")).toBe("true");

        // Hide-then-reopen race before browser's async closed toggle event fires:
        // detach() must tear down old handles before allocating new ones, and stale closed toggle must be ignored.
        sugField.click();
        const obs1 = observers.at(-1)!;
        expect(sugList.matches(":popover-open")).toBe(true);
        expect(obs1.disconnected).toBe(false);
        // Simulate external hidePopover() clearing :popover-open synchronously while queuing toggle asynchronously.
        (sugList as unknown as {_popoverOpen?: boolean})._popoverOpen = false;
        sugField.click();
        const obs2 = observers.at(-1)!;
        expect(obs2).not.toBe(obs1);
        expect(obs1.disconnected).toBe(true);
        expect(obs2.disconnected).toBe(false);
        expect(sugList.matches(":popover-open")).toBe(true);
        expect(sugField.getAttribute("aria-expanded")).toBe("true");
        // Now the stale queued closed toggle arrives -> must NOT close the reopened popover or tear down obs2.
        sugList.dispatchEvent(Object.assign(new Event("toggle"),{newState:"closed",oldState:"open"}));
        expect(sugList.matches(":popover-open")).toBe(true);
        expect(sugField.getAttribute("aria-expanded")).toBe("true");
        expect(obs2.disconnected).toBe(false);
        // And subsequent close tears down obs2 cleanly.
        closePopoversIn(host);
        expect(sugList.matches(":popover-open")).toBe(false);
        expect(sugField.getAttribute("aria-expanded")).toBe("false");
        expect(obs2.disconnected).toBe(true);
    });

    it("app #4: drafts onLeft runs follow() before asked-loop so continued old ID moves to new ID instead of claiming under old ID", async () => {
        const disk = new Map<string,{key: string; client: string; at: number; text: string}>();
        const rows: Rows = {
            all:() => Promise.resolve([...disk.values()]),
            put:(client,all) => {
                for (const {key,at,text} of all) {
                    if (text === undefined) disk.delete(key); else disk.set(key,{key,client,at,text});
                }
                return Promise.resolve();
            },
            claim:(client,all) => Promise.resolve(all.filter(w => disk.get(w.key)?.client === w.client).map(w => { disk.set(w.key,{...w,client}); return w; })),
            close() { /* noop */ },
        };
        vi.stubGlobal("navigator",{locks:{query:() => Promise.resolve({held:[{name:"ccc-client-tab2"}]})}});
        const written = await import("../../web/app/written.js");
        const {continued,createDrafts} = await import("../../web/app/drafts.js");
        await written.lookForLeft("tab2",() => Promise.resolve(rows));
        const moved = vi.fn();
        const drafts = createDrafts<{text: string}>({
            fresh:() => ({text:""}),
            written:d => !!d.text,
            join:(a,b) => ({text:a.text + "+" + b.text}),
            moved,
            kept:{name:"talk",out:d => d.text || undefined,in:v => ({text:String(v)})},
        });
        // Component asked known("old") first (adds "old" to `asked` without adding to `all`), then session resumed as "new"!
        expect(drafts.known("old")).toBeUndefined();
        continued("old","new");
        // Now storage arrives with a leftover draft under "old": onLeft must rename "old" -> "new" via follow(), NOT claim under "old"!
        disk.set("k1",{key:"k1",client:"dead",at:1,text:JSON.stringify(["talk old",JSON.stringify("resumed words")])});
        await written.lookForLeft("tab2",() => Promise.resolve(rows));
        expect(drafts.known("old")).toBeUndefined();
        expect(drafts.known("new")?.text).toBe("resumed words");
        expect(moved).not.toHaveBeenCalledWith("old","old");

        // Also verify move(from, to) with !known && shown && !isLeft does NOT silently consume left[to] without calling moved!
        const d2Moved = vi.fn();
        const d2 = createDrafts<{text: string}>({
            fresh:() => ({text:""}),
            written:d => !!d.text,
            join:(a,b) => ({text:b.text ? a.text + "+" + b.text : a.text}),
            moved:d2Moved,
            kept:{name:"talk",out:d => d.text || undefined,in:v => ({text:String(v)})},
        });
        const other = createDrafts<{text: string}>({
            fresh:() => ({text:""}),
            written:d => !!d.text,
            join:(a,b) => ({text:b.text ? a.text + "+" + b.text : a.text}),
            kept:{name:"talk",out:d => d.text || undefined,in:v => ({text:String(v)})},
        });
        d2.of("dst"); // shown = true (all.has("dst"))
        // Populate written.ts `left["talk dst"]` silently without firing tell() via other.end()!
        other.set("dst",{text:"dst words"});
        other.end();
        // move from unknown "src" (no left["src"] -> isLeft === false) to shown "dst" must NOT swallow left["talk dst"]!
        d2.move("src","dst");
        expect(d2Moved).not.toHaveBeenCalled();
        written.notifyLeft();
        expect(d2Moved).toHaveBeenCalledWith("dst","dst");
        expect(d2.known("dst")?.text).toBe("dst words");
        d2.end();
        drafts.end();
    });

    it("files #12: files.css gives top .file-status a bottom hairline instead of top hairline", () => {
        const css = readFileSync(resolve(process.cwd(),"web/files/files.css"),"utf8");
        expect(css).toContain(".editor>.file-status:not(:last-child){border-top:0;border-bottom:1px solid var(--border)}");
    });
});
