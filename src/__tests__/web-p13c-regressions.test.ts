import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = () => new Promise(r => setTimeout(r,20));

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
    vi.stubGlobal("HTMLTextAreaElement",class FakeTextArea {});
    vi.stubGlobal("HTMLButtonElement",StandInElement);
    vi.stubGlobal("HTMLDialogElement",StandInElement);
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => {
        const el = inPage(baseCreate(tag));
        Object.defineProperty(el,"classList",{
            get() {
                const names = () => el.className.split(" ").filter(Boolean);
                return {
                    add:(...more: string[]) => { el.className = [...names(),...more].join(" "); },
                    remove:(...less: string[]) => { el.className = names().filter(n => !less.includes(n)).join(" "); },
                    toggle:(name: string, on: boolean) => { el.className = [...names().filter(n => n !== name),...(on ? [name] : [])].join(" "); },
                    contains:(name: string) => names().includes(name),
                };
            },
            configurable:true,
        });
        (el as unknown as {checkVisibility: () => boolean}).checkVisibility = () => !el.hidden;
        return el as unknown as HTMLElement;
    }) as typeof document.createElement);
    const win = Object.assign(new EventTarget(),{
        setTimeout:(...a: Parameters<typeof setTimeout>) => globalThis.setTimeout(...a),
        clearTimeout:(id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
        innerWidth:1000,
        innerHeight:800,
        navigator:{platform:"Win32"},
        location:{pathname:"/",hash:"",search:""},
    });
    vi.stubGlobal("window",win);
    vi.stubGlobal("navigator",win.navigator);
    return {body};
}

describe("Pass 13 Wave C regressions",() => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("home #1: homes.add recovers on changed error when details.doc matches (no duplicate home), and retries with new ID when doc differs", async () => {
        setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {setPage} = await import("../../web/app/page.js");
        const {homes} = await import("../../web/home/homes.js");

        let currentHome: {id?: string; title?: string; elsewhere: string[]} = {elsewhere:[]};
        const existing = {id:"home-1",revision:1,builtin:false,doc:{schemaVersion:1,id:"home-1",title:"기본",columns:12,widgets:[]}};
        const app = {
            request:vi.fn(async () => ({items:[existing],selected:"home-1"})),
            onEvents:vi.fn(() => () => undefined),
        };
        setPage({app:app as unknown as App,store:{home:() => currentHome,setHome:(h: typeof currentHome) => { currentHome = h; }}} as never);
        const h = homes();

        // Case 1: retrying lost response hits `changed` with identical doc -> recovers via kept(), zero second dashboardSave!
        const savedIds1: string[] = [];
        const send1 = vi.fn(async (action: string, params: Record<string,unknown>) => {
            if (action === "dashboardList") return {items:[existing],selected:"home-1"};
            if (action === "dashboardSave") {
                savedIds1.push(String(params.id));
                throw new RequestError("changed","이미 있음",{revision:1,doc:params.doc});
            }
            return {};
        });
        const keep1 = {id:"home-2"};
        await h.add(send1 as never,"새 홈",{order:[],hidden:[]},keep1);
        expect(savedIds1).toEqual(["home-2"]);
        expect(keep1.id).toBe("home-2");

        // Case 2: genuine ID collision with a different doc -> clears keep.id and retries with a new freeId!
        const savedIds2: string[] = [];
        let calls = 0;
        const send2 = vi.fn(async (action: string, params: Record<string,unknown>) => {
            if (action === "dashboardList") return {items:[existing,{id:"home-3",revision:1,builtin:false,doc:{schemaVersion:1,id:"home-3",title:"남의 홈",columns:12,widgets:[]}}],selected:"home-1"};
            if (action === "dashboardSave") {
                savedIds2.push(String(params.id));
                if (calls++ === 0) throw new RequestError("changed","충돌",{revision:1,doc:{schemaVersion:1,id:"home-3",title:"남의 홈",columns:12,widgets:[]}});
                return {revision:1};
            }
            return {};
        });
        const keep2: {id?: string} = {id:"home-3"};
        await h.add(send2 as never,"내 홈",{order:[],hidden:[]},keep2);
        expect(savedIds2).toHaveLength(2);
        expect(savedIds2[0]).toBe("home-3");
        expect(savedIds2[1]).not.toBe("home-3");
    });

    it("home #3 & #4: editApplet and editBoard close/bail cleanly when AbortSignal fires", async () => {
        const {body} = setupDom();
        const {editApplet} = await import("../../web/applet/edit.js");
        const {editBoard} = await import("../../web/boards/form.js");

        // editApplet closes immediately on abort:
        const ac1 = new AbortController();
        const pApplet = editApplet({} as unknown as App,{name:"요약",icon:"spark",project:"p",runtime:"claude",work:{task:"일"},inputs:[]},{
            title:"앱 설정",about:"a1",action:"저장",signal:ac1.signal,save:async () => undefined,
        });
        const dlg1 = body.all.find(e => e.tag === "dialog")!;
        expect(dlg1.open).toBe(true);
        ac1.abort();
        expect(await pApplet).toBe(false);
        expect(dlg1.open).toBe(false);

        // editBoard aborts during offers() without calling app.failed or opening a dialog:
        const ac2 = new AbortController();
        const failedSpy = vi.fn();
        const appBoard = {
            request:vi.fn((_action: string, _params?: object, signal?: AbortSignal) => new Promise((_r,rej) => {
                signal?.addEventListener("abort",() => rej(new DOMException("Aborted","AbortError")),{once:true});
            })),
            failed:failedSpy,
            confirm:vi.fn(async () => false),
            open:vi.fn(),
        };
        const pBoard = editBoard(appBoard as unknown as App,undefined,"home-1",ac2.signal);
        ac2.abort();
        await pBoard;
        expect(failedSpy).not.toHaveBeenCalled();
        expect(appBoard.confirm).not.toHaveBeenCalled();
    });

    it("tasks #5: taskActions.edit takeOver preserves newly added duplicate-titled steps via multiset diff", async () => {
        const {body} = setupDom();
        const {RequestError} = await import("../../web/app/contract.js");
        const {taskActions} = await import("../../web/tasks/actions.js");

        const initial = {id:"t1",project:"p",revision:1,title:"작업",state:"open",shown:{state:"open"},steps:[{id:"s1",title:"검증",done:false}]};
        const serverAfterAgent = {
            ...initial,revision:2,
            steps:[{id:"s1",title:"검증",done:false},{id:"s2",title:"검증",done:false}],
        };
        let changeAttempts = 0;
        const app = {
            request:vi.fn(async (action: string) => action === "taskRead" ? {task:serverAfterAgent} : {}),
            change:vi.fn(async ({run}: {run: (send: unknown) => Promise<unknown>}) => {
                const value = await run(async () => {
                    changeAttempts++;
                    if (changeAttempts === 1) throw new RequestError("changed","바뀜");
                    return {task:{...serverAfterAgent,revision:3}};
                });
                return {value,told:false};
            }),
            say:vi.fn(),failed:vi.fn(),confirm:vi.fn(async () => true),open:vi.fn(),select:vi.fn(),onEvents:vi.fn(() => () => undefined),
        };
        const acts = taskActions(app as unknown as App,{during:<T>(w: () => Promise<T>) => w(),refresh:async () => true} as never,() => true);
        const editing = acts.edit(initial as never);
        const formEl = body.all.find(e => e.tag === "form")! as StandInElement & {onsubmit?(e: Event): void};
        const stepsTa = body.all.find(e => e.tag === "textarea")! as StandInElement & {value: string};
        expect(stepsTa.value).toBe("검증");

        // Submit once -> hits `changed` -> takeOver() MUST preserve the agent's duplicate-titled second "검증" step!
        formEl.onsubmit?.(new Event("submit",{cancelable:true}));
        await settle();
        expect(stepsTa.value).toBe("검증\n검증");

        // Second submit succeeds and closes dialog:
        formEl.onsubmit?.(new Event("submit",{cancelable:true}));
        await editing;
    });

    it("automation #1 & #3: head clears role=tabpanel & aria-labelledby when leaving tabbed view, and condition clears error on input", async () => {
        const {body} = setupDom();
        const {workHead} = await import("../../web/automation/head.js");
        const {askCondition} = await import("../../web/automation/condition.js");

        const panel = inPage(document.createElement("div"));
        body.append(panel);
        let state: {work?: {name: string; project?: string; rule?: {enabled: boolean; active: number}}; view: "blocks" | "edit"; importing: boolean; projects: {id: string; name: string}[]} = {
            work:{name:"규칙",project:"p",rule:{enabled:false,active:0}},view:"edit",importing:false,projects:[{id:"p",name:"가게"}],
        };
        const head = workHead({
            panel:panel as unknown as HTMLElement,
            now:() => state as never,
            back:vi.fn(),moved:vi.fn(),renamed:vi.fn(),turnTo:vi.fn(),runList:vi.fn(),
            save:async () => undefined,apply:async () => undefined,enable:async () => undefined,start:async () => undefined,share:vi.fn(),remove:vi.fn(),
        });
        body.append(inPage(head.root));
        head.draw();
        expect(panel.getAttribute("role")).toBe("tabpanel");
        expect(panel.getAttribute("aria-labelledby")).toBeTruthy();

        // Switch to blocks -> clears role & aria-labelledby:
        state = {...state,view:"blocks"};
        head.draw();
        expect(panel.getAttribute("role")).toBeNull();
        expect(panel.getAttribute("aria-labelledby")).toBeNull();

        // Back to edit, then to !work (global runs) -> clears again:
        state = {...state,view:"edit"};
        head.draw();
        expect(panel.getAttribute("role")).toBe("tabpanel");
        state = {...state,work:undefined};
        head.draw();
        expect(panel.getAttribute("role")).toBeNull();
        expect(panel.getAttribute("aria-labelledby")).toBeNull();

        // automation #3: empty AI condition phrase sets aria-invalid="true" on submit, typing clears it immediately:
        const ac = new AbortController();
        const condP = askCondition("언제 할까요?",{from:[],words:{name:(s: string) => s} as never,judge:"AI",about:{} as never,advanced:vi.fn(),signal:ac.signal});
        const condDlg = body.all.find(e => e.tag === "dialog")!;
        const phraseInput = condDlg.all.find(e => e.tag === "input" && (e as unknown as {placeholder?: string}).placeholder === "예: 고칠 수 있으면")! as StandInElement & {value: string; oninput?: (e: Event) => void};
        const condForm = condDlg.all.find(e => e.tag === "form")! as StandInElement & {onsubmit?(e: Event): void};
        condForm.onsubmit?.(new Event("submit",{cancelable:true}));
        expect(phraseInput.getAttribute("aria-invalid")).toBe("true");
        phraseInput.value = "고칠 수 있으면";
        phraseInput.oninput?.({target:phraseInput} as unknown as Event);
        expect(phraseInput.getAttribute("aria-invalid")).toBeNull();
        ac.abort();
        await condP;
    });

    it("automation #2 (Cold-Eyes): choicesFrom.loadAccounts drops stale out-of-order accountList after forgetAccounts", async () => {
        const {choicesFrom} = await import("../../web/automation/choices.js");
        const resolvers: ((v: unknown) => void)[] = [];
        const rejectors: ((e: unknown) => void)[] = [];
        const app = {
            request:vi.fn((action: string) => {
                if (action === "accountList") return new Promise((res,rej) => { resolvers.push(res); rejectors.push(rej); });
                return Promise.resolve({checkouts:[],repositories:[],profiles:[]});
            }),
        };
        const offers = choicesFrom(app as unknown as App);

        // Start call 1 (stale), then account.changed calls forgetAccounts(), then start call 2 (fresh):
        const p1 = offers.loadAccounts();
        offers.forgetAccounts();
        const p2 = offers.loadAccounts();
        expect(resolvers).toHaveLength(2);

        // Call 2 resolves FIRST with fresh account "fresh-a":
        resolvers[1]({accounts:[{id:"fresh-a",alias:"최신",runtime:"claude"}],profiles:[]});
        expect(await p2).toBe(true);
        expect((await offers.of()).accounts.map(a => a.id)).toEqual(["fresh-a"]);

        // Call 1 resolves LATE with stale account "stale-a" -> MUST be ignored!
        resolvers[0]({accounts:[{id:"stale-a",alias:"낡음",runtime:"claude"}],profiles:[]});
        expect(await p1).toBe(false);
        expect((await offers.of()).accounts.map(a => a.id)).toEqual(["fresh-a"]);

        // Also: stale rejection after newer success must NOT clear `known`!
        offers.forgetAccounts();
        const p3 = offers.loadAccounts();
        offers.forgetAccounts();
        const p4 = offers.loadAccounts();
        resolvers[3]({accounts:[{id:"fresh-b",alias:"더최신",runtime:"claude"}],profiles:[]});
        expect(await p4).toBe(true);
        rejectors[2](new Error("late failure"));
        expect(await p3).toBe(false);
        // Because `known` stayed true, calling loadAccounts() again does NOT issue a spurious 5th request:
        expect(await offers.loadAccounts()).toBe(false);
        expect(resolvers).toHaveLength(4);
    });
});
