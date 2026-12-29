import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import type { Catalog, Choices, Definition, StepDefinition } from "../../web/automation/model.js";
import { namesFrom, pick } from "../../web/automation/names.js";
import { previewView } from "../../web/automation/preview.js";
import { prepare, type PreparedAutomation } from "../../web/automation/prepared.js";
import { share } from "../../web/automation/share.js";
import { askSkill } from "../../web/automation/skills.js";
import { begin, blank } from "../../web/automation/work.js";
import { workHead } from "../../web/automation/head.js";
import { askCondition } from "../../web/automation/condition.js";
import { visualEditor } from "../../web/automation/editor.js";
import { flowView } from "../../web/automation/flow.js";
import { runHistory } from "../../web/automation/history.js";
import { StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = () => new Promise(done => setTimeout(done));

describe("automation UI regressions (Batch 6)",() => {
    beforeEach(() => {
        standInPage();
        vi.stubGlobal("HTMLElement",StandInElement);
        vi.stubGlobal("window",new EventTarget());
        vi.stubGlobal("CSS",{escape:(s: string) => s});
        // Add prepend/focus tracking on StandInElement for unit testing dialog/list helpers.
        const proto = StandInElement.prototype as unknown as {
            prepend?: (...nodes: (StandInElement | string)[]) => void;
            focus: () => void;
            checkVisibility?: () => boolean;
        };
        if (!proto.prepend) proto.prepend = function(this: StandInElement, ...nodes: (StandInElement | string)[]) {
            for (const n of nodes) if (typeof n !== "string") (n as unknown as {parent?: StandInElement}).parent = this;
            this.children.unshift(...nodes);
        };
        proto.focus = function(this: StandInElement) { (document as unknown as {activeElement: unknown}).activeElement = this; };
        proto.checkVisibility = () => true;
        Object.defineProperty(StandInElement.prototype,"classList",{
            configurable:true,
            get(this: StandInElement) {
                const names = () => this.className.split(" ").filter(Boolean);
                return {
                    add:(...more: string[]) => { this.className = [...names(),...more].join(" "); },
                    remove:(...less: string[]) => { this.className = names().filter(n => !less.includes(n)).join(" "); },
                    toggle:(name: string, on: boolean) => { this.className = [...names().filter(n => n !== name),...(on ? [name] : [])].join(" "); },
                    contains:(name: string) => names().includes(name),
                };
            },
        });
    });
    afterEach(() => { vi.unstubAllGlobals(); });

    it("previewView drops out-of-order responses, late rejections, and invalid JSON bumps turn", async () => {
        const resolvers: ((v: unknown) => void)[] = [], rejectors: ((e: unknown) => void)[] = [];
        const failed = vi.fn();
        const app = {request:vi.fn(() => new Promise((res,rej) => { resolvers.push(res); rejectors.push(rej); }))} as unknown as App;
        const w = begin({name:"r",draft:blank()});
        const [fieldBox,actions,result] = previewView(w,app,{title:t => t,ready:() => true,failed}) as unknown as StandInElement[];
        const sample = fieldBox.querySelector("textarea")!;
        const btn = actions.querySelector("button")!;
        btn.press();
        btn.press();
        expect(app.request).toHaveBeenCalledTimes(2);
        // Second response arrives first and renders.
        resolvers[1]({matches:true,steps:[{step:"s2",operation:"delay",effect:"read",state:"ready"}]});
        await settle();
        expect(result.textContent).toContain("s2");
        // First response arrives late and must be ignored.
        resolvers[0]({matches:true,steps:[{step:"s1-stale",operation:"delay",effect:"read",state:"ready"}]});
        await settle();
        expect(result.textContent).toContain("s2");
        expect(result.textContent).not.toContain("s1-stale");
        // Third request started, then invalid JSON bumps turn so 3rd rejection is ignored even while result stays connected.
        btn.press();
        expect(app.request).toHaveBeenCalledTimes(3);
        (sample as unknown as {value: string}).value = "{bad json";
        btn.press();
        expect(app.request).toHaveBeenCalledTimes(3);
        expect(fieldBox.textContent).toContain("올바른 JSON이 아닙니다.");
        expect(result.isConnected).toBe(true);
        rejectors[2](new Error("late failure"));
        await settle();
        expect(failed).not.toHaveBeenCalled();
    });

    it("namesFrom isolates cold-cache keys, handles post-uses rejection backoff, and pick() ignores unmounted updates and respects signal", async () => {
        const pending: {given: Record<string,unknown>; resolve: (v: unknown) => void; reject: (e: unknown) => void}[] = [];
        const app = {request:vi.fn((_a: string, params: {given: Record<string,unknown>}) => new Promise((resolve,reject) => { pending.push({given:params.given,resolve,reject}); }))};
        let clock = 1000;
        const names = namesFrom(app as unknown as App,() => undefined,() => clock);
        const p1 = names.read("slack/channel",{team:"T1",extra:"a"});
        const p2 = names.read("slack/channel",{team:"T2",extra:"b"});
        expect(app.request).toHaveBeenCalledTimes(2);
        pending[0].resolve({uses:["team"],choices:[{value:"C1",label:"chan-1"}]});
        // Reject p2 AFTER p1 populated uses=["team"]: failed entry must move to post-uses key so of() backs off for 60s.
        pending[1].reject(new Error("boom"));
        expect(await p1).toEqual([{value:"C1",label:"chan-1"}]);
        await expect(p2).rejects.toThrow("boom");
        expect(names.cached!("slack/channel",{team:"T1"})).toEqual([{value:"C1",label:"chan-1"}]);
        clock += 5000;
        expect(names.of("slack/channel",{team:"T2",extra:"b"},"C2")).toContain("이름을 찾지 못함");
        expect(app.request).toHaveBeenCalledTimes(2);

        // pick() failing read falls back to names.cached without making a second request.
        const calls = {count:0};
        const failingNames = {
            of:(_f: string, _g: Record<string,unknown>, v: string) => v,
            cached:() => [{value:"C1",label:"cached-chan"}],
            read:vi.fn(async () => { calls.count++; throw new Error("offline"); }),
        };
        const chosen = pick("채널","slack/channel",{team:"T1"},failingNames);
        await settle();
        expect(calls.count).toBe(1);
        const dlg = (document.body as unknown as StandInElement).querySelector("dialog")!;
        expect(dlg.textContent).toContain("cached-chan");
        dlg.close();
        await chosen;

        // pick() ignores late resolve/reject after dialog closes (unmounted) and aborts on signal.
        let resolvePick!: (v: {value: string; label: string}[]) => void;
        let rejectPick!: (e: unknown) => void;
        const slowRead = vi.fn()
            .mockImplementationOnce(() => new Promise<{value: string; label: string}[]>(res => { resolvePick = res; }))
            .mockImplementationOnce(() => new Promise<{value: string; label: string}[]>((_,rej) => { rejectPick = rej; }));
        const slowNames = {of:(_f: string, _g: Record<string,unknown>, v: string) => v,read:slowRead};
        const abort = new AbortController();
        const pUnmounted1 = pick("채널","slack/channel",{team:"T1"},slowNames,abort.signal);
        const dlg1 = (document.body as unknown as StandInElement).querySelector("dialog")!;
        const list1 = dlg1.querySelector(".auto-skills")!;
        abort.abort();
        list1.isConnected = false;
        expect(await pUnmounted1).toBeUndefined();
        const beforeResolve = list1.textContent;
        resolvePick([{value:"LATE",label:"late-option"}]);
        await settle();
        expect(list1.textContent).toBe(beforeResolve);

        const pUnmounted2 = pick("채널","slack/channel",{team:"T1"},slowNames);
        const dlg2 = (document.body as unknown as StandInElement).querySelector("dialog")!;
        const list2 = dlg2.querySelector(".auto-skills")!;
        dlg2.close();
        list2.isConnected = false;
        expect(await pUnmounted2).toBeUndefined();
        const beforeReject = list2.textContent;
        rejectPick(new Error("late-reject"));
        await settle();
        expect(list2.textContent).toBe(beforeReject);
    });

    it("askSkill ignores late rejection after dialog closes", async () => {
        let rejectSkills!: (e: unknown) => void;
        const failed = vi.fn();
        const done = askSkill(() => new Promise((_,rej) => { rejectSkills = rej; }),{plugins:() => undefined,failed});
        const dlg = (document.body as unknown as StandInElement).querySelector("dialog")!;
        const list = dlg.querySelector(".auto-skills")!;
        dlg.close();
        list.isConnected = false;
        await done;
        rejectSkills(new Error("late"));
        await settle();
        expect(failed).not.toHaveBeenCalled();
    });

    it("prepare() guards re-entry, respects abort signal, and renders missing[].title in lacking()", async () => {
        const item: PreparedAutomation = {
            id:"a1",plugin:"alerts",from:"알림",version:"1.0.0",title:"알림 원인",
            blanks:[],definition:blank() as unknown as Record<string,unknown>,
            missing:[{plugin:"slack",title:"슬랙 연동",installed:false,from:"https://git.example/slack.git"}],
        };
        const abort = new AbortController();
        const app = {request:vi.fn(),change:vi.fn(),open:vi.fn()} as unknown as App;
        const ports = {app,projects:[],names:namesFrom(app,() => undefined),choices:async () => ({checkouts:[],repositories:[],profiles:[],accounts:[]}),made:vi.fn(),signal:abort.signal};
        const p1 = prepare(item,ports);
        const p2 = prepare(item,ports);
        expect(await p2).toBe(false);
        const dlg = (document.body as unknown as StandInElement).querySelector("dialog")!;
        expect(dlg.textContent).toContain("슬랙 연동");
        abort.abort();
        await p1;
    });

    it("prepare() aborts cleanly during async setup, updates project fields immediately while focused, clears transitive plugin blanks, and aborts nested pick()", async () => {
        // 1) Abort during async connectionsOf prevents dialog from opening.
        let resolveConn!: (v: unknown) => void;
        const abortEarly = new AbortController();
        const connItem: PreparedAutomation = {
            id:"a-conn",plugin:"p",from:"P",version:"1.0.0",title:"연결 자동화",
            blanks:[{id:"conn",title:"연결",type:"connection"}],
            definition:{trigger:{type:"manual",settings:{connection:"{{blank.conn}}"}},steps:[],limit:1},
            missing:[],
        };
        const app1 = {request:vi.fn(() => new Promise(res => { resolveConn = res; })),change:vi.fn(),open:vi.fn()} as unknown as App;
        const earlyP = prepare(connItem,{app:app1,projects:[],names:namesFrom(app1,() => undefined),choices:async () => ({checkouts:[],repositories:[],profiles:[],accounts:[]}),made:vi.fn(),signal:abortEarly.signal});
        abortEarly.abort();
        resolveConn({connections:[{id:"c1",name:"C1"}]});
        expect(await earlyP).toBe(false);
        expect((document.body as unknown as StandInElement).querySelector("dialog")).toBeNull();

        // 2) Full prepare() with project-dependent checkout + transitive plugin lists (C listed before B before A).
        const transItem: PreparedAutomation = {
            id:"a-trans",plugin:"p",from:"P",version:"1.0.0",title:"연쇄 자동화",
            blanks:[
                {id:"repo",title:"저장소",type:"repository"},
                {id:"c",title:"채널",type:"chat/channel"},
                {id:"b",title:"그룹",type:"chat/group"},
                {id:"a",title:"팀",type:"chat/team"},
            ],
            definition:{trigger:{type:"manual",settings:{}},steps:[{id:"s1",type:"chat.send",input:{repository:"{{blank.repo}}",team:"{{blank.a}}",group:"{{blank.b}}",channel:"{{blank.c}}"}}],limit:1},
            missing:[],
        };
        const optionsByFrom: Record<string,{value: string; label: string}[]> = {
            "chat/team":[{value:"t1",label:"Team 1"},{value:"t2",label:"Team 2"}],
            "chat/group":[{value:"g1",label:"Group 1"}],
            "chat/channel":[{value:"ch1",label:"Chan 1"}],
        };
        const usesByFrom: Record<string,string[]> = {"chat/team":[],"chat/group":["team"],"chat/channel":["group"]};
        const app2 = {
            request:vi.fn(async (_act: string, params: {from: string}) => ({uses:usesByFrom[params.from] ?? [],choices:optionsByFrom[params.from] ?? []})),
            change:vi.fn(),open:vi.fn(),
        } as unknown as App;
        const choices = vi.fn(async (proj?: string) => ({
            checkouts:[],profiles:[],accounts:[],
            repositories:proj === "p2" ? [{id:"r2a",label:"Repo 2A"},{id:"r2b",label:"Repo 2B"}] : [{id:"r1",label:"Repo 1"}],
        }));
        const abort2 = new AbortController();
        const prepP = prepare(transItem,{
            app:app2,projects:[{id:"p1",name:"Proj 1"},{id:"p2",name:"Proj 2"}],project:"p1",
            names:namesFrom(app2,() => undefined),choices,made:vi.fn(),signal:abort2.signal,
        });
        await settle();
        await settle();
        const dlg = (document.body as unknown as StandInElement).querySelector("dialog")!;
        expect(dlg).toBeTruthy();

        // Changing project while project select has focus updates repository options immediately (not frozen by lateDrawing).
        const projSelect = dlg.querySelectorAll("button").find(b => b.dataset.key === "project") as unknown as StandInElement & {value: string; onchange?: (e: Event) => void};
        projSelect.focus();
        projSelect.value = "p2";
        projSelect.onchange?.(new Event("change"));
        await settle();
        expect(dlg.textContent).toContain("Proj 2");
        expect(choices).toHaveBeenCalledWith("p2");

        // Pick A=t1, B=g1, C=ch1, then change A=t2 -> both B and C must be transitively cleared (back to "고르기").
        const pickBlank = async (blankId: string, optionLabel: string) => {
            const btn = dlg.querySelectorAll("button").find(b => b.dataset.key === "blank-" + blankId)!;
            btn.press();
            await settle();
            const pickDlg = (document.body as unknown as StandInElement).querySelectorAll("dialog").at(-1)!;
            const optBtn = pickDlg.querySelectorAll("button").find(b => b.textContent.includes(optionLabel))!;
            optBtn.press();
            await settle();
        };
        await pickBlank("a","Team 1");
        await pickBlank("b","Group 1");
        await pickBlank("c","Chan 1");
        expect(dlg.querySelectorAll("button").find(b => b.dataset.key === "blank-b")!.textContent).toBe("Group 1");
        expect(dlg.querySelectorAll("button").find(b => b.dataset.key === "blank-c")!.textContent).toBe("Chan 1");
        await pickBlank("a","Team 2");
        expect(dlg.querySelectorAll("button").find(b => b.dataset.key === "blank-b")!.textContent).toBe("고르기");
        expect(dlg.querySelectorAll("button").find(b => b.dataset.key === "blank-c")!.textContent).toBe("고르기");

        // Opening nested pick() then aborting ports.signal closes BOTH dialogs cleanly and frees preparing.
        dlg.querySelectorAll("button").find(b => b.dataset.key === "blank-a")!.press();
        await settle();
        expect((document.body as unknown as StandInElement).querySelectorAll("dialog")).toHaveLength(2);
        abort2.abort();
        await prepP;
        expect((document.body as unknown as StandInElement).querySelectorAll("dialog")).toHaveLength(0);
    });

    it("share() guards re-entry and bails when signal aborts before dialog opens", async () => {
        let resolveConn!: (v: unknown) => void;
        const app = {request:vi.fn(() => new Promise(res => { resolveConn = res; }))} as unknown as App;
        const abort = new AbortController();
        const catalog = {operations:[],triggers:[{id:"issue.assigned",title:"이슈",settings:[{key:"connection",title:"연결",type:"connection"}],output:{}}],events:[],codeError:null} as unknown as Catalog;
        const def: Definition = {trigger:{type:"issue.assigned",settings:{connection:"c1"}},steps:[{id:"s",type:"delay",input:{minutes:1}} as StepDefinition],limit:1};
        const choices: Choices = {checkouts:[],repositories:[],profiles:[],accounts:[]};
        const s1 = share(app,{rule:"r",name:"공유",definition:def,catalog,choices,signal:abort.signal});
        const s2 = share(app,{rule:"r",name:"공유",definition:def,catalog,choices,signal:abort.signal});
        await s2;
        expect(app.request).toHaveBeenCalledTimes(1);
        abort.abort();
        resolveConn({connections:[]});
        await s1;
        expect((document.body as unknown as StandInElement).querySelector("dialog")).toBeNull();
    });

    it("workHead.draw() falls back to restFocus(root) when the focused control disappears", () => {
        let hasRule = true;
        const panel = new StandInElement("div") as unknown as HTMLElement;
        const w = begin({rule:{id:"r",name:"규칙",enabled:true,active:1,revision:1,versions:[],reviewed:[],since:0,problems:[],unread:[],definition:blank()} as never,name:"규칙",draft:blank()});
        const head = workHead({panel,now:() => ({work:hasRule ? w : undefined,view:"edit",importing:false,projects:[]}),
            back:() => undefined,moved:() => undefined,renamed:() => undefined,turnTo:() => undefined,runList:() => undefined,
            save:async () => undefined,apply:async () => undefined,enable:async () => undefined,start:async () => undefined,share:() => undefined,remove:() => undefined});
        head.draw();
        const root = head.root as unknown as StandInElement;
        const menuBtn = root.querySelectorAll("button").find(b => b.getAttribute("aria-label") === "자동화 메뉴")!;
        expect(menuBtn).toBeDefined();
        (document as unknown as {activeElement: unknown}).activeElement = menuBtn;
        hasRule = false;
        head.draw();
        expect((document as unknown as {activeElement: unknown}).activeElement).toBe(root);
    });

    it("askCondition preserves numeric enum types and keeps unknown enum values via offered()", async () => {
        const done = askCondition("언제 할까요?",{
            from:[{path:"event.data.level",label:"레벨",schema:{type:"integer",enum:[1,2,3]}}],
            words:{told:v => v,name:p => p,shown:v => v,stored:v => v},
            now:{when:[{value:"{{event.data.level}}",is:"equals",to:99}]},
            about:{},
            advanced:() => undefined,
        });
        const dlg = (document.body as unknown as StandInElement).querySelector("dialog")!;
        // Unknown value 99 is preserved in offered options rather than silently overwritten.
        expect(dlg.textContent).toContain("99");
        // Selecting enum option "2" restores numeric value 2 on submit.
        const selects = dlg.querySelectorAll("button").filter(b => b.className.includes("ui-select"));
        const basisSelect = selects[1] as unknown as StandInElement & {value: string; onchange?: (e: Event) => void};
        expect(basisSelect.value).toBe("99");
        basisSelect.value = "2";
        basisSelect.onchange?.(new Event("change"));
        const submitForm = dlg.querySelector("form") as unknown as {onsubmit?: (e: Event) => void};
        submitForm.onsubmit?.(new Event("submit"));
        expect(await done).toEqual({when:[{value:"{{event.data.level}}",is:"equals",to:2}]});
    });

    it("runHistory resets composing on forget() and flushes deferred popover updates on click/Escape", async () => {
        const body = new StandInElement("div");
        let n = 1;
        const makeRun = (v: number) => ({id:"x",rule:"r",name:"규칙",version:v,createdAt:1,event:{type:"manual",data:{}},status:"answer",
            steps:[{id:"a",type:"approve",title:"질문 " + v,activity:{state:"waiting",attempts:[],input:{},wait:{id:"w1",reason:"answer",question:"답?",fixed:false}}}]});
        const app = {request:vi.fn(async () => makeRun(n)),say:vi.fn(),change:vi.fn()} as unknown as App;
        const hist = runHistory(body as unknown as HTMLElement,{app,title:t => t,startedBy:e => e,named:() => true,again:async () => undefined,open:() => undefined,released:async () => undefined,failed:vi.fn()});
        await hist.draw("r","x",() => true,false);
        expect(body.textContent).toContain("질문 1");
        // Start IME composition, then forget() (navigating away mid-composition) -> composing MUST reset!
        body.dispatchEvent(new Event("compositionstart"));
        hist.forget();
        await hist.draw("r","x",() => true,false);
        n = 2;
        await hist.draw("r","x",() => true,true);
        expect(body.textContent).toContain("질문 2");
        // Open popover trigger inside body -> late draw defers, then closing via click flushes without blur!
        const trigger = new StandInElement("button");
        (trigger as unknown as {ariaExpanded: string}).ariaExpanded = "true";
        body.append(trigger);
        (document as unknown as {activeElement: unknown}).activeElement = trigger;
        n = 3;
        await hist.draw("r","x",() => true,true);
        expect(body.textContent).not.toContain("질문 3");
        (trigger as unknown as {ariaExpanded: string}).ariaExpanded = "false";
        body.dispatchEvent(new Event("click"));
        await settle();
        expect(body.textContent).toContain("질문 3");
    });

    it("visualEditor value-connector resets select to empty on each pick and ignores empty selection", () => {
        const root = new StandInElement("div");
        const catalog: Catalog = {
            triggers:[{id:"manual",title:"직접",settings:[],output:{type:"object",properties:{title:{type:"string",title:"제목"}}}}],
            events:[],
            operations:[{id:"say",title:"알림",effect:"write",input:{type:"object",properties:{text:{type:"string",title:"내용"}}},output:{}}],
            codeError:null,
        };
        const d: Definition = {trigger:{type:"manual",settings:{}},steps:[{id:"s1",type:"say",input:{text:"처음 "}} as StepDefinition],limit:1};
        const ed = visualEditor(root as unknown as HTMLElement,d,{catalog,choices:{checkouts:[],repositories:[],profiles:[],accounts:[]},problems:[],formats:new Map(),changed:vi.fn()});
        const area = root.querySelector("textarea") as unknown as StandInElement & {value: string; selectionStart: number; selectionEnd: number; setRangeText(t: string, s: number, e: number, mode?: string): void; oninput?: (ev: Event) => void};
        area.selectionStart = area.selectionEnd = area.value.length;
        area.setRangeText = (t: string, s: number, e: number) => {
            area.value = area.value.slice(0,s) + t + area.value.slice(e);
            area.selectionStart = area.selectionEnd = s + t.length;
        };
        area.addEventListener("input",() => area.oninput?.({target:area} as unknown as Event));
        const connector = root.querySelectorAll("button").find(b => b.className.includes("auto-connect")) as unknown as StandInElement & {value: string; offered: readonly {value: string; label: string}[]; onchange?: (ev: Event) => void};
        expect(connector).toBeDefined();
        const firstValue = connector.offered.find(o => o.value !== "")?.value;
        expect(firstValue).toBeDefined();
        connector.value = firstValue!;
        connector.onchange?.(new Event("change"));
        expect(connector.value).toBe("");
        connector.value = firstValue!;
        connector.onchange?.(new Event("change"));
        expect(connector.value).toBe("");
        const afterTwo = area.value;
        expect(afterTwo.match(/〔/g)?.length).toBe(2);
        // Selecting empty "" must NOT insert 〔없어진 값〕.
        connector.value = "";
        connector.onchange?.(new Event("change"));
        expect(area.value).toBe(afterTwo);
        expect(area.value).not.toContain("없어진 값");
        ed.dispose();
    });

    it("askSkill, askCondition, and flowView block-picker dialog close cleanly when signal aborts or flow disposes", async () => {
        const sAbort = new AbortController();
        const skillP = askSkill(() => new Promise(() => undefined),{plugins:() => undefined,failed:() => undefined,signal:sAbort.signal});
        expect((document.body as unknown as StandInElement).querySelectorAll("dialog")).toHaveLength(1);
        sAbort.abort();
        expect(await skillP).toBeUndefined();
        expect((document.body as unknown as StandInElement).querySelectorAll("dialog")).toHaveLength(0);

        const cAbort = new AbortController();
        const condP = askCondition("언제 할까요?",{
            from:[{path:"event.data.x",label:"값",schema:{type:"string"}}],
            words:{told:v => v,name:p => p,shown:v => v,stored:v => v},
            about:{},advanced:() => undefined,signal:cAbort.signal,
        });
        expect((document.body as unknown as StandInElement).querySelectorAll("dialog")).toHaveLength(1);
        cAbort.abort();
        expect(await condP).toBeUndefined();
        expect((document.body as unknown as StandInElement).querySelectorAll("dialog")).toHaveLength(0);

        // flowView dispose aborts askCondition/other dialogs spawned from it.
        const w = begin({name:"r",draft:blank()});
        const bar = new StandInElement("div") as unknown as HTMLElement;
        const catalog: Catalog = {triggers:[{id:"manual",title:"직접",settings:[],output:{}}],events:[],operations:[],codeError:null};
        const askAbort = new AbortController();
        const flow = flowView(w,bar,{
            catalog,choices:() => ({checkouts:[],repositories:[],profiles:[],accounts:[]}),projects:[],
            crew:() => ({runtime:"claude",environment:"docker"}),title:t => t,lacks:() => undefined,ran:() => false,
            skills:async () => [],moved:() => undefined,open:() => undefined,advanced:() => undefined,
            history:() => undefined,preview:() => undefined,keep:() => undefined,apply:async () => undefined,
            attempt:async () => undefined,calm:fn => fn(),ask:() => askAbort.signal,failed:() => undefined,
        });
        // Open trigger card and click 조건 추가 -> opens askCondition wired with askSignal().
        const rootEl = flow.root as unknown as StandInElement;
        const whenFace = rootEl.querySelectorAll("button").find(b => b.className.includes("auto-face") && b.textContent.includes("직접"))!;
        whenFace.press();
        const addCondBtn = rootEl.querySelectorAll("button").find(b => b.textContent === "조건 추가")!;
        addCondBtn.press();
        expect((document.body as unknown as StandInElement).querySelectorAll("dialog")).toHaveLength(1);
        flow.dispose();
        await settle();
        expect((document.body as unknown as StandInElement).querySelectorAll("dialog")).toHaveLength(0);
    });

    it("codeView renders a working fallback textarea when the lazy code editor chunk fails to load", async () => {
        vi.resetModules();
        vi.doMock("../../web/editor/index.js",() => { throw new Error("chunk failed"); });
        try {
            const {codeView} = await import("../../web/automation/document.js");
            const w = begin({name:"r",draft:blank()});
            const failed = vi.fn();
            const nodes = codeView(w,{current:() => true,made:() => undefined,failed}) as unknown as StandInElement[];
            const [ , problem, host ] = nodes;
            document.body.append(...nodes as unknown as Node[]);
            for (const n of nodes) n.isConnected = true;
            await vi.waitFor(() => expect(host.querySelector("textarea")).not.toBeNull());
            expect(failed).not.toHaveBeenCalled();
            expect(host.textContent).toContain("코드 편집기를 불러오지 못했습니다");
            const area = host.querySelector("textarea") as unknown as StandInElement & {value: string; oninput?: (ev: Event) => void};
            // Invalid JSON sets w.unread and shows notice.
            area.value = "{bad";
            area.oninput?.({target:area} as unknown as Event);
            expect(w.unread).toBe("{bad");
            expect(problem.textContent).toContain("JSON을 확인하세요");
            // Valid JSON updates w.draft and clears w.unread & notice.
            const updated = {...blank(),limit:7};
            area.value = JSON.stringify(updated);
            area.oninput?.({target:area} as unknown as Event);
            expect(w.unread).toBeUndefined();
            expect(w.draft.limit).toBe(7);
            expect(problem.textContent).toBe("");
        } finally {
            vi.doUnmock("../../web/editor/index.js");
            vi.resetModules();
        }
    });

    it("connects object/array parent fields without mutating child textareas, updates flowView actions/crew on trigger change, and keeps deleted profile offered (Step 4 P2C-1, P2C-3, P2C-5)", () => {
        // P2C-1: connecting parent object & array fields sets {{event.data}} without mutating prefilled child textarea!
        const root = new StandInElement("div");
        const catalog: Catalog = {
            triggers:[
                {id:"manual",title:"직접",settings:[],output:{}},
                {id:"schedule",title:"일정",settings:[],output:{}},
                {id:"issue.assigned",title:"이슈 배정",settings:[],output:{type:"object",properties:{title:{type:"string",title:"제목"}}}},
            ],
            events:[],
            operations:[{
                id:"session.delegate",title:"에이전트 실행",effect:"write",
                input:{
                    type:"object",
                    properties:{
                        skill:{type:"object",title:"스킬",properties:{name:{type:"string",title:"스킬 이름"}}},
                        items:{type:"array",title:"받을 값",items:{type:"string",title:"이름"}},
                        runtime:{type:"string",title:"AI"},
                        environment:{type:"string",title:"실행할 곳"},
                    },
                },
                output:{},
            }],
            codeError:null,
        };
        const d: Definition = {
            trigger:{type:"manual",settings:{}},
            steps:[{id:"s1",type:"session.delegate",input:{skill:{name:"kept-obj"},items:["kept-arr"],runtime:"claude",environment:"docker"}} as StepDefinition],
            limit:1,
        };
        const ed = visualEditor(root as unknown as HTMLElement,d,{catalog,choices:{checkouts:[],repositories:[],profiles:[],accounts:[]},problems:[],formats:new Map(),changed:vi.fn()});
        const labelOf = (el: StandInElement) => (el as unknown as {ariaLabel?: string}).ariaLabel ?? el.getAttribute("aria-label") ?? "";
        const connectors = root.querySelectorAll("button").filter(b => b.className.includes("auto-connect")) as unknown as (StandInElement & {value: string; offered: readonly {value: string; label: string}[]; onchange?: (ev: Event) => void})[];
        const skillConn = connectors.find(c => labelOf(c) === "스킬 연결")!;
        const itemsConn = connectors.find(c => labelOf(c) === "받을 값 연결")!;
        expect(skillConn).toBeDefined();
        expect(itemsConn).toBeDefined();
        skillConn.value = "event.data";
        skillConn.onchange?.(new Event("change"));
        expect((d.steps[0].input as Record<string,unknown>).skill).toBe("{{event.data}}");
        const itemsConn2 = root.querySelectorAll("button").filter(b => b.className.includes("auto-connect")).find(c => labelOf(c) === "받을 값 연결") as unknown as StandInElement & {value: string; onchange?: (ev: Event) => void};
        itemsConn2.value = "event.data";
        itemsConn2.onchange?.(new Event("change"));
        expect((d.steps[0].input as Record<string,unknown>).items).toBe("{{event.data}}");
        ed.dispose();

        // P2C-3 & P2C-5: flowView trigger change updates crew face & top bar actions immediately, and stale profile stays offered even with 1 profile!
        const dFlow: Definition = {
            trigger:{type:"issue.assigned",settings:{}},
            steps:[{id:"s1",type:"session.delegate",input:{runtime:"claude",environment:"docker"}} as StepDefinition],
            profile:"deleted-prof",
            limit:1,
        };
        const w = begin({name:"r",draft:dFlow});
        const barEl = new StandInElement("div");
        const flow = flowView(w,barEl as unknown as HTMLElement,{
            catalog,
            choices:() => ({checkouts:[],repositories:[],profiles:[{id:"default",label:"default"}],accounts:[]}),
            projects:[{id:"p1",name:"가게"}],
            crew:() => ({runtime:"claude",environment:"docker"}),
            title:t => t,lacks:() => undefined,ran:() => false,
            skills:async () => [],moved:() => undefined,open:() => undefined,advanced:() => undefined,
            history:() => undefined,preview:() => undefined,keep:() => undefined,apply:async () => undefined,
            attempt:async () => undefined,calm:fn => fn(),ask:() => new AbortController().signal,failed:() => undefined,
        });
        const rootEl = flow.root as unknown as StandInElement;
        const blockFace = (name: string) => rootEl.all.find(e => e.dataset.block === name)?.all.find(e => e.className.split(" ").includes("auto-face")) ?? null;
        for (const el of [rootEl,...rootEl.all]) {
            const orig = el.querySelector.bind(el);
            el.querySelector = (sel: string) => {
                const m = /^\[data-block="([^"]+)"\] \.auto-face$/.exec(sel);
                return m ? blockFace(m[1]) : orig(sel);
            };
        }
        const crewFace = rootEl.querySelectorAll("button").find(b => labelOf(b).startsWith("맡길 AI와 프로젝트"))!;
        expect(crewFace).toBeDefined();
        crewFace.press();
        const profSelect = rootEl.querySelectorAll("button").find(b => b.className.includes("ui-select") && (b as unknown as {value: string}).value === "deleted-prof");
        expect(profSelect).toBeDefined();
        const whenFace = rootEl.querySelectorAll("button").find(b => b.className.includes("auto-face") && b.textContent.includes("이슈"))!;
        whenFace.press();
        const trigSelect = rootEl.querySelectorAll("button").find(b => b.className.includes("ui-select") && (b as unknown as {value: string}).value === "issue.assigned") as unknown as StandInElement & {value: string; onchange?: (ev: Event) => void};
        expect(trigSelect).toBeDefined();
        trigSelect.value = "schedule";
        trigSelect.onchange?.(new Event("change"));
        const crewFaceNow = rootEl.querySelectorAll("button").find(b => labelOf(b).startsWith("맡길 AI와 프로젝트"))!;
        expect(crewFaceNow.textContent).toContain("프로젝트를 고르세요");
        expect(barEl.textContent).toContain("한 번 실행해 보기");
        const onBtn = barEl.querySelectorAll("button").find(b => b.textContent === "켜기")!;
        expect(onBtn.getAttribute("aria-disabled")).toBe("true");
        flow.dispose();
    });
});
