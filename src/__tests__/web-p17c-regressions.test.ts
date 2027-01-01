import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { fromSkill } from "../../web/applet/make.js";
import { detailOf, lookOf } from "../../web/automation/blockview.js";
import { titleOf, type Catalog } from "../../web/automation/model.js";
import { nameOf } from "../../web/automation/wish.js";
import { startRule } from "../../web/boards/rule.js";
import { limits } from "../task/domain/index.js";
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

function setupDom() {
    standInPage();
    const body = inPage(document.body);
    const enhance = (el: StandInElement) => {
        Object.defineProperty(el,"tagName",{get() { return el.tag.toUpperCase(); },configurable:true});
        Object.defineProperty(el,"parentElement",{get() { return (el as unknown as {parent?: StandInElement}).parent ?? null; },configurable:true});
        Object.defineProperty(el,"childNodes",{get() { return el.children; },configurable:true});
        Object.defineProperty(el,"firstElementChild",{get() { return el.children.find(c => typeof c !== "string") ?? null; },configurable:true});
        el.focus = () => { if (!el.isConnected) return; (document as unknown as {activeElement: unknown}).activeElement = el; };
        (el as unknown as {click: () => void}).click = () => { el.dispatchEvent(new Event("click",{bubbles:true,cancelable:true})); };
        const origDispatch = el.dispatchEvent.bind(el);
        el.dispatchEvent = (ev: Event) => {
            const orig = origDispatch(ev);
            const prop = (el as unknown as Record<string,unknown>)["on" + ev.type];
            if (typeof prop === "function") (prop as (e: Event) => void)(ev);
            return orig;
        };
        if (el.tag === "dialog") {
            const dlg = el as StandInElement & {open: boolean; returnValue: string; showModal: () => void; close: (v?: string) => void};
            dlg.open = false;
            dlg.returnValue = "";
            dlg.showModal = () => { dlg.open = true; dlg.setAttribute("open",""); };
            dlg.close = (v?: string) => {
                if (v !== undefined) dlg.returnValue = v;
                dlg.open = false;
                dlg.removeAttribute("open");
                dlg.dispatchEvent(new Event("close"));
            };
        }
        return el;
    };
    enhance(body);
    const origCreate = document.createElement.bind(document);
    const docEvents = new EventTarget();
    Object.assign(document,{
        activeElement:body,
        hidden:false,
        documentElement:enhance(inPage(document.createElement("html"))),
        querySelector:(sel: string) => body.querySelector(sel),
        querySelectorAll:(sel: string) => body.querySelectorAll(sel),
        createElement:(tag: string) => enhance(origCreate(tag) as unknown as StandInElement),
        addEventListener:docEvents.addEventListener.bind(docEvents),
        removeEventListener:docEvents.removeEventListener.bind(docEvents),
        dispatchEvent:docEvents.dispatchEvent.bind(docEvents),
    });
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLButtonElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("MutationObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("requestAnimationFrame",(cb: FrameRequestCallback) => { cb(0); return 0; });
    vi.stubGlobal("cancelAnimationFrame",() => undefined);
    vi.stubGlobal("window",Object.assign(new EventTarget(),{innerWidth:1280,innerHeight:800,setTimeout:globalThis.setTimeout.bind(globalThis),clearTimeout:globalThis.clearTimeout.bind(globalThis)}));
    return {body};
}

describe("Pass 17 Wave 3A regressions", () => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

    it("applet, boards, and automation clip helpers preserve UTF-16 surrogate pairs", () => {
        const skillDraft = fromSkill({plugin:"p",skill:"s",command:"c".repeat(59) + "😀",description:"d",callable:true},"proj");
        expect(skillDraft.name.length).toBeLessThanOrEqual(60);
        expect(hasLoneSurrogate(skillDraft.name)).toBe(false);

        const boardRule = startRule({project:{id:"p",name:"n".repeat(199) + "😀"},runtime:"claude",environment:"docker",prompt:"go"},[]);
        expect(boardRule.name.length).toBeLessThanOrEqual(200);
        expect(hasLoneSurrogate(boardRule.name)).toBe(false);

        const catalog: Catalog = {operations:[],triggers:[],events:[],codeError:null};
        const stepTitle = titleOf(catalog,{id:"s1",type:"session.delegate",input:{prompt:"p".repeat(58) + "😀" + "tail"}});
        expect(hasLoneSurrogate(stepTitle)).toBe(false);
        expect(stepTitle.endsWith("…")).toBe(true);

        const wishName = nameOf("w".repeat(38) + "😀" + "끝까지");
        expect(hasLoneSurrogate(wishName)).toBe(false);
        expect(wishName.endsWith("…")).toBe(true);

        const look = lookOf({trigger:{type:"manual",settings:{}},limit:1,steps:[]},[],catalog,[]);
        const detail = detailOf({id:"a1",type:"ask",input:{question:"q".repeat(68) + "😀" + "more"}},look);
        expect(hasLoneSurrogate(detail)).toBe(false);
        expect(detail.endsWith("…")).toBe(true);
    });

    it("tasks #1: stepsField error message stays surrogate-safe and edit onSaved fires even if signal aborts after server commit", async () => {
        const {body} = setupDom();
        const {stepsField,taskActions} = await import("../../web/tasks/actions.js");
        const ta = document.createElement("textarea") as unknown as HTMLTextAreaElement;
        const sf = stepsField(ta,"힌트");
        body.append(inPage(sf.root));
        ta.value = "s".repeat(39) + "😀" + "x".repeat(limits.title);
        expect(() => sf.read()).toThrow();
        const errText = (sf.root as unknown as StandInElement).textContent;
        expect(errText).toContain("한 단계는");
        expect(hasLoneSurrogate(errText)).toBe(false);

        // Now verify taskActions.edit invokes onSaved even if signal aborts while taskChange is committing on server!
        const ac = new AbortController();
        let resolveSave!: (v: unknown) => void;
        const app = {
            request:vi.fn(),
            change:vi.fn(async ({run}: {run: (s: (a: string, p?: unknown) => Promise<unknown>) => Promise<unknown>}) => {
                const value = await run(() => new Promise(res => { resolveSave = res; }));
                return {value,told:false};
            }),
            failed:vi.fn(),
            confirm:vi.fn(),
        } as unknown as App;
        const actions = taskActions(app,{during:async fn => fn(),refresh:async () => true});
        const onSaved = vi.fn();
        const taskRow = {
            id:"t1",project:"p1",title:"원래 제목",revision:1,state:"todo",created:1,changed:1,
            steps:[{id:"st1",title:"하나",done:false}],shown:{state:"todo"},
        } as unknown as Parameters<typeof actions.edit>[0];

        const editPromise = actions.edit(taskRow,{signal:ac.signal,onSaved});
        await new Promise(r => setTimeout(r,20));
        const formEl = body.querySelector("form") as unknown as StandInElement;
        expect(formEl).not.toBeNull();
        formEl.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
        await new Promise(r => setTimeout(r,20));
        // Abort modal signal (e.g. hiding panel) while server request is already in flight!
        ac.abort();
        resolveSave({task:{...taskRow,revision:2,title:"원래 제목"}});
        await editPromise;
        expect(onSaved).toHaveBeenCalledTimes(1);
        expect(onSaved).toHaveBeenCalledWith(1,expect.objectContaining({revision:2}));
    });

    it("threads, home tiles, and automation CSS guard hover, narrow screen-reader status, and auto-connect label padding", () => {
        const threadsCss = readFileSync(resolve(process.cwd(),"web/threads/view.css"),"utf8");
        expect(threadsCss).toContain(".thread-row:has(>.ui-button):is(:hover,:focus-within,:has(>[aria-expanded=true]))");
        expect(threadsCss).toContain(".thread-row:has(>.ui-button) .thread-main-button{padding-right:44px}");

        const tilesCss = readFileSync(resolve(process.cwd(),"web/home/tiles.css"),"utf8");
        expect(tilesCss).not.toContain(".tiles-said,.tiles-bar strong{display:none}");
        expect(tilesCss).toContain(".tiles-said{position:absolute;left:0;top:0;width:1px;height:1px;");

        const autoCss = readFileSync(resolve(process.cwd(),"web/automation/panel.css"),"utf8");
        expect(autoCss).toContain(".auto-value:has(>.auto-connect)>.ui-field>label");
    });
});
