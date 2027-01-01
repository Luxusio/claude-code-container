import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RequestError, type App } from "../../web/app/contract.js";
import * as blocks from "../../web/automation/blocks.js";
import { flowView } from "../../web/automation/flow.js";
import type { Catalog, Definition, StepDefinition } from "../../web/automation/model.js";
import { mount as mountAutomation } from "../../web/automation/panel.js";
import { begin, unreadIn } from "../../web/automation/work.js";
import { mount as mountEnvironments } from "../../web/environments/panel.js";
import { mappingView } from "../../web/integrations/mapping.js";
import type { Mapping, State as IntegrationState } from "../../web/integrations/model.js";
import { mount as mountIntegrations, type Host } from "../../web/integrations/panel.js";
import { addPlugin } from "../../web/plugins/add.js";
import type { List as PluginList, Plugin } from "../../web/plugins/model.js";
import { mount as mountPlugins } from "../../web/plugins/panel.js";
import { mount as mountRepositories } from "../../web/repositories/panel.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

function setupDom() {
    standInPage();
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
    vi.stubGlobal("Node",Object.assign(StandInElement,{DOCUMENT_POSITION_FOLLOWING:4}));
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("window",Object.assign(new EventTarget(),{setTimeout,clearTimeout,innerWidth:1000,innerHeight:800}));
    vi.stubGlobal("addEventListener",vi.fn());
    vi.stubGlobal("removeEventListener",vi.fn());
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => { cb(); return 1; });
    vi.stubGlobal("cancelAnimationFrame",vi.fn());
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("history",{state:null,replaceState:vi.fn(),pushState:vi.fn()});
    vi.stubGlobal("location",{hash:"#v/automation"});
    Object.assign(document,{hidden:false,activeElement:null,removeEventListener:vi.fn(),querySelector:() => null,querySelectorAll:() => []});
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => {
        const node = baseCreate(tag) as unknown as StandInElement & {
            value?: string;
            type?: string;
            validity?: {badInput: boolean};
            scrollIntoView?: (opts?: unknown) => void;
            checkVisibility?: () => boolean;
            setSelectionRange?: () => void;
        };
        const origSetAttr = node.setAttribute.bind(node);
        node.setAttribute = (name: string, value: string) => {
            origSetAttr(name,value);
            if (name === "class") node.className = value;
            else if (name.startsWith("data-")) node.dataset[name.slice(5).replace(/-([a-z])/g,(_,c: string) => c.toUpperCase())] = value;
        };
        Object.defineProperty(node,"childNodes",{get:() => node.children,configurable:true});
        Object.defineProperty(node,"parentElement",{get:() => (node as unknown as {parent?: StandInElement}).parent ?? null,configurable:true});
        Object.defineProperty(node,"tagName",{get:() => node.tag.toUpperCase(),configurable:true});
        Object.defineProperty(node,"classList",{get:() => {
            const names = () => node.className.split(" ").filter(Boolean);
            return {
                contains:(n: string) => names().includes(n),
                add:(...more: string[]) => { node.className = [...names(),...more].join(" "); },
                remove:(...less: string[]) => { node.className = names().filter(n => !less.includes(n)).join(" "); },
                toggle:(name: string, on: boolean) => { node.className = [...names().filter(n => n !== name),...(on ? [name] : [])].join(" "); },
            };
        },configurable:true});
        (node.style as unknown as {setProperty: () => void}).setProperty = () => undefined;
        node.value = "";
        node.validity = {badInput:false};
        node.scrollIntoView = vi.fn();
        node.checkVisibility = () => !node.hidden;
        node.setSelectionRange = () => undefined;
        (node as unknown as {compareDocumentPosition: () => number}).compareDocumentPosition = () => 4;
        const origClosest = node.closest.bind(node);
        node.closest = (sel: string): StandInElement | null => {
            if (sel.startsWith(".")) {
                let cur: StandInElement | undefined = node;
                while (cur) {
                    if (cur.className.split(" ").includes(sel.slice(1))) return cur;
                    cur = (cur as unknown as {parent?: StandInElement}).parent;
                }
                return null;
            }
            return origClosest(sel);
        };
        Object.defineProperty(node,"isConnected",{get:() => inPage(document.body).contains(node),set() {},configurable:true});
        node.focus = () => { (document as unknown as {activeElement?: unknown}).activeElement = node; };
        const origMatches = node.matches.bind(node);
        node.matches = (sel?: string) => {
            if (!sel) return false;
            if (sel.includes("input") && node.tag === "input") return true;
            if (sel.includes("textarea") && node.tag === "textarea") return true;
            if (sel.includes("select") && node.tag === "select") return true;
            if (sel.includes("summary") && node.tag === "summary") return true;
            return origMatches(sel);
        };
        const origQsa = node.querySelectorAll.bind(node);
        node.querySelectorAll = (sel: string) => {
            if (sel.includes(",")) {
                const parts = sel.split(",").map(s => s.trim());
                return node.all.filter(el => parts.some(p => matchSimple(el,p)));
            }
            if (sel.startsWith(".") || sel.includes("[") || sel.includes(":scope")) {
                return node.all.filter(el => matchSimple(el,sel));
            }
            return origQsa(sel);
        };
        const origQs = node.querySelector.bind(node);
        node.querySelector = (sel: string) => {
            if (sel.includes(",") || sel.includes("[") || sel.includes(":") || sel.includes(" ") || sel.includes(".")) {
                return node.all.find(el => matchSimple(el,sel)) ?? null;
            }
            return origQs(sel);
        };
        return node as unknown as HTMLElement;
    }) as typeof document.createElement);
}

function matchSimple(el: StandInElement, sel: string): boolean {
    const clean = sel.replace(/^:scope\s*>\s*/,"").trim();
    if (clean === ".ui-menu:popover-open") return false;
    if (clean === "input:checked") return el.tag === "input" && Boolean((el as unknown as {checked?: boolean}).checked);
    if (clean === 'input[type="number"]') return el.tag === "input" && (el as unknown as {type?: string}).type === "number";
    const dataId = /^\[data-id="?([^"\]]+)"?\]$/.exec(clean);
    if (dataId) return el.dataset.id === dataId[1];
    const dataKey = /^\[data-key="?([^"\]]+)"?\]$/.exec(clean);
    if (dataKey) return el.dataset.key === dataKey[1];
    if (clean === "button.ui-row-main") return el.tag === "button" && el.className.split(" ").includes("ui-row-main");
    if (clean === ".ui-button") return el.className.split(" ").includes("ui-button");
    if (clean.startsWith(".")) return el.className.split(" ").includes(clean.slice(1));
    return el.tag === clean;
}

const minimalCatalog: Catalog = {
    triggers:[
        {id:"manual",title:"직접 실행",settings:[],output:{type:"object",properties:{}}},
        {id:"webhook",title:"웹훅",settings:[],output:{type:"object",properties:{text:{type:"string",title:"글"}}}},
    ],
    events:[],
    operations:[
        {id:"session.delegate",title:"AI 작업",effect:"write",input:{type:"object",properties:{prompt:{type:"string",title:"맡길 작업"},runtime:{type:"string"},environment:{type:"string"}},required:["prompt"]},output:{type:"object",properties:{answer:{type:"string",title:"답변"},fields:{type:"object"}}}},
        {id:"delay",title:"기다리기",effect:"read",input:{type:"object",properties:{minutes:{type:"number",title:"분"}},required:["minutes"]},output:{type:"object",properties:{}}},
        {id:"code",title:"코드",effect:"read",input:{type:"object",properties:{}},output:{type:"object",properties:{}}},
    ],
    codeError:null,
};

beforeEach(() => setupDom());
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("Wave P3-C: automation regressions", () => {
    it("P3C-1 & P3C-4: places initial & partial load errors in unreadHost without wiping active body or leaving spinners", async () => {
        // Case 1 (P3C-1): scope={run:"r1"} (data-show=main) while initial catalog fails -> error in .auto-unread, body preserved, side spinner cleared.
        const root1 = document.createElement("div") as unknown as StandInElement;
        document.body.append(root1 as unknown as Node);
        const app1 = {
            request:vi.fn(async (action: string) => {
                if (action === "automationRun") return {id:"r1",rule:"rule1",ruleName:"규칙1",status:"done",createdAt:1,endedAt:2,trigger:{type:"manual"},steps:[]};
                if (action === "accountList") return {accounts:[],profiles:[]};
                if (action === "integrationState") return {connections:[],mapping:{solutions:[]}};
                if (action === "automationCatalog" || action === "automationList" || action === "projectList") throw new RequestError("offline","offline",{},{kind:"outside"});
                return {};
            }),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            confirm:async () => true,
            open:vi.fn(),
            select:vi.fn(),
            say:vi.fn(),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app1.request),told:false}),
        } as unknown as App;
        const p1 = mountAutomation(root1 as unknown as HTMLElement,app1,{run:"r1"} as never);
        p1.setVisible(true);
        const unread1 = root1.all.find(e => e.className.includes("auto-unread"))!;
        const side1 = root1.all.find(e => e.className.includes("auto-list"))!;
        const body1 = root1.all.find(e => e.className.includes("auto-body"))!;
        await vi.waitFor(() => expect(unread1.all.some(e => e.className.includes("ui-notice"))).toBe(true));
        expect(side1.all.some(e => e.className.includes("ui-loading"))).toBe(false);
        expect(body1.textContent.length).toBeGreaterThan(0);
        p1.dispose();

        // Case 2 (P3C-4): partial first-load failure (automationList resolves, automationCatalog rejects) -> side renders rule (no spinner), body has no spinner, retry in unreadHost.
        const root2 = document.createElement("div") as unknown as StandInElement;
        document.body.append(root2 as unknown as Node);
        const app2 = {
            request:vi.fn(async (action: string) => {
                if (action === "automationList") return {rules:[{id:"rule1",name:"첫 규칙",enabled:true,trigger:"manual"}]};
                if (action === "projectList") return {projects:[]};
                if (action === "accountList") return {accounts:[],profiles:[]};
                if (action === "integrationState") return {connections:[],mapping:{solutions:[]}};
                if (action === "automationCatalog") throw new RequestError("offline","offline",{},{kind:"outside"});
                return {};
            }),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            confirm:async () => true,
            open:vi.fn(),
            select:vi.fn(),
            say:vi.fn(),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app2.request),told:false}),
        } as unknown as App;
        const p2 = mountAutomation(root2 as unknown as HTMLElement,app2,{} as never);
        p2.setVisible(true);
        const unread2 = root2.all.find(e => e.className.includes("auto-unread"))!;
        const side2 = root2.all.find(e => e.className.includes("auto-list"))!;
        const body2 = root2.all.find(e => e.className.includes("auto-body"))!;
        await vi.waitFor(() => expect(unread2.all.some(e => e.className.includes("ui-notice"))).toBe(true));
        expect(side2.textContent).toContain("첫 규칙");
        expect(side2.all.some(e => e.className.includes("ui-loading"))).toBe(false);
        expect(body2.all.some(e => e.className.includes("ui-loading"))).toBe(false);
        p2.dispose();
    });

    it("P3C-2 & P3C-3: deleting referenced step drops waiting & cleans w.formats, and Undo restores waiting + remaps w.formats onto cloned steps", async () => {
        const s1: StepDefinition = {id:"a",type:"session.delegate",input:{runtime:"claude",environment:"local",prompt:"확인"}};
        const s2: StepDefinition = {id:"b",type:"delay",input:{minutes:5}};
        expect(blocks.conditionUses([{value:"{{steps.a.fields.check1}}",is:"equals",to:true}],[s1])).toBe(true);
        expect(blocks.conditionUses([{value:"{{steps.a.answer}}",is:"contains",to:"ok"}],[s1])).toBe(true);
        expect(blocks.conditionUses([{value:"{{text}}",is:"exists"}],[s1])).toBe(false);
        expect(blocks.conditionUses([{value:"{{steps.b.answer}}",is:"exists"}],[s1])).toBe(false);

        const openMenu = (btn: StandInElement) => {
            btn.dispatchEvent(new Event("click"));
            const menuEl = (btn as unknown as {popoverTargetElement: StandInElement}).popoverTargetElement;
            menuEl.dispatchEvent(Object.assign(new Event("beforetoggle",{cancelable:true}),{newState:"open"}));
            return menuEl;
        };

        const d: Definition = {trigger:{type:"manual",settings:{}},steps:[s1,s2],limit:3};
        const w = begin({name:"규칙",draft:d});
        w.formats.set(s1,'{"broken-a');
        w.formats.set(s2,'{"broken-b');
        const bar = document.createElement("div") as unknown as HTMLElement;
        const flow = flowView(w,bar,{
            catalog:minimalCatalog,choices:() => ({projects:[],profiles:[],repositories:[],checkouts:[],accounts:[]}),projects:[],
            crew:() => ({runtime:"claude",environment:"local"}),title:t => t,lacks:() => undefined,ran:() => false,
            skills:async () => [],moved:() => undefined,open:() => undefined,advanced:() => undefined,history:() => undefined,
            preview:() => undefined,keep:() => undefined,apply:async () => undefined,attempt:async () => undefined,
            calm:fn => fn(),failed:vi.fn(),
        });
        document.body.append(flow.root as unknown as Node);

        // Add a pending waiting condition referencing step a's AI judgement field:
        const addBtn = inPage(flow.root).all.find(e => e.tag === "button" && e.dataset.key === "add-steps")!;
        const addMenu = openMenu(addBtn);
        addMenu.all.find(e => e.tag === "button" && e.textContent.trim() === "조건")!.press();
        await vi.waitFor(() => expect(inPage(document.body).all.some(e => e.tag === "dialog" && e.open)).toBe(true));
        const dlg = inPage(document.body).all.find(e => e.tag === "dialog" && e.open)!;
        const phraseInput = dlg.all.find(e => e.tag === "input" && (e as unknown as {type?: string}).type !== "radio")! as StandInElement & {value: string; oninput?(e: Event): void};
        phraseInput.value = "테스트 통과면";
        phraseInput.oninput?.({target:phraseInput} as unknown as Event);
        (dlg.all.find(e => e.tag === "form")! as unknown as {onsubmit?(e: Event): void}).onsubmit?.(new Event("submit",{cancelable:true}));
        expect(dlg.open,dlg.textContent).toBe(false);
        await vi.waitFor(() => expect(inPage(flow.root).textContent).toContain("테스트 통과면"),{timeout:2000});
        // Pass 16 automation #1: pending AI judgement condition defers mutating judge step input.fields until a block is inserted.
        expect(w.draft.steps[0].input.fields).toBeUndefined();

        // Delete step a -> waiting is dropped, step a's w.formats entry is removed, step b's stays, and toast warns about dropped condition!
        const moreBtn = inPage(flow.root).all.find(e => e.tag === "button" && e.getAttribute("aria-label")?.includes("확인 메뉴"))!;
        const stepMenu = openMenu(moreBtn);
        stepMenu.all.find(e => e.tag === "button" && e.textContent.includes("지우기"))!.press();
        expect(inPage(flow.root).textContent).not.toContain("테스트 통과면");
        expect(w.formats.size).toBe(1);
        expect(unreadIn(w)).toContain("단계 b의 출력 형식");
        expect(unreadIn(w)).not.toContain("단계 a의 출력 형식");
        const toastEl = inPage(document.body).all.find(e => e.className.includes("ui-toast"))!;
        expect(toastEl.textContent).toContain("이 결과를 쓰던 빈 조건 ‘테스트 통과면’도 함께 지웠습니다.");

        // Click "되돌리기" -> restores pending waiting (still deferred until block insert) AND remaps w.formats onto the cloned StepDefinition objects!
        toastEl.all.find(e => e.tag === "button" && e.textContent === "되돌리기")!.press();
        expect(inPage(flow.root).textContent).toContain("테스트 통과면");
        expect(w.draft.steps).toHaveLength(2);
        expect(w.draft.steps[0].input.fields).toBeUndefined();
        // Critical (P3C-3): w.formats keys MUST match the restored cloned StepDefinition objects in w.draft.steps!
        expect(w.formats.get(w.draft.steps[0])).toBe('{"broken-a');
        expect(w.formats.get(w.draft.steps[1])).toBe('{"broken-b');
        expect(unreadIn(w)).toContain("단계 a, b의 출력 형식");
        flow.dispose();
    });

    it("P3C-5: regenerating webhook secret while on preview tab shows inline head notice without toast", async () => {
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        let resolveWebhook!: (v: {url: string; secret: string}) => void;
        const ruleDetail = {
            id:"r1",name:"웹훅 규칙",project:"p1",enabled:false,revision:1,
            definition:{trigger:{type:"webhook",settings:{}},steps:[{id:"d",type:"delay",input:{minutes:1}}],limit:3},
            problems:[],unread:[],webhook:{url:"https://hook.test/1",ready:true},
        };
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "projectList") return {projects:[{id:"p1",name:"프로젝트",checkouts:[]}]};
                if (action === "automationCatalog") return minimalCatalog;
                if (action === "automationList") return {rules:[{id:"r1",name:"웹훅 규칙",enabled:false,trigger:"webhook"}]};
                if (action === "automationRead") return structuredClone(ruleDetail);
                if (action === "pluginAutomations") return {automations:[]};
                if (action === "automationChoices") return {checkouts:[],repositories:[],profiles:[]};
                if (action === "environmentList") return {effective:{environment:"local",profile:"default"}};
                if (action === "accountList") return {accounts:[],profiles:[]};
                if (action === "integrationState") return {connections:[],mapping:{solutions:[]}};
                if (action === "automationWebhook") return new Promise<{url: string; secret: string}>(done => { resolveWebhook = done; });
                return {};
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:() => () => undefined,
            failed:vi.fn(),
            confirm:async () => true,
            open:vi.fn(),
            select:vi.fn(),
            say:vi.fn(),
        } as unknown as App;
        const panel = mountAutomation(root as unknown as HTMLElement,app,{automation:"r1"} as never);
        panel.setVisible(true);
        await vi.waitFor(() => expect(root.textContent).toContain("비밀 값 다시 만들기"));
        const regenBtn = root.all.find(e => e.tag === "button" && e.textContent.includes("비밀 값 다시 만들기"))!;
        regenBtn.press();
        await vi.waitFor(() => expect(resolveWebhook).toBeDefined());
        // Switch to preview tab while automationWebhook is still in flight.
        const previewBtn = root.all.find(e => e.tag === "button" && e.textContent.includes("미리보기"))!;
        previewBtn.press();
        await vi.waitFor(() => expect(root.textContent).toContain("예시 이벤트 내용"));
        // Resolve webhook while on preview tab -> inline head notice appears (NO .ui-toast!).
        resolveWebhook({url:"https://hook.test/1",secret:"sec-999"});
        const head = root.all.find(e => e.className.includes("auto-top"))!;
        await vi.waitFor(() => expect(head.textContent).toContain("새 비밀 값을 만들었습니다. 이전 비밀 값은 더 이상 쓸 수 없습니다."));
        expect(head.textContent).toContain("비밀 값 보기");
        expect(inPage(document.body).all.filter(e => e.className.includes("ui-toast"))).toHaveLength(0);
        // Clicking "비밀 값 보기" switches to edit tab and reveals the secret.
        const viewSecret = head.all.find(e => e.tag === "button" && e.textContent.includes("비밀 값 보기"))!;
        viewSecret.press();
        await vi.waitFor(() => expect(root.textContent).toContain("sec-999"));
        panel.dispose();
    });
});

describe("Wave P3-C: integrations regressions", () => {
    const baseMapping: Mapping = {
        solutionField:"fixVersions",cycleField:"labels",runtime:"claude",profile:"default",environment:"local",prompt:"",
        solutions:[{id:"s1",name:"Shop",match:["Shop*"],project:"p1",repositories:[]}],
    };
    const baseState = (more: Partial<IntegrationState> = {}): IntegrationState => ({
        connections:[{id:"c1",kind:"jira-cloud",name:"Jira",baseUrl:"https://jira.test",token:true,tracks:true}],
        kinds:[],watches:[],limit:3,mapping:structuredClone(baseMapping),revision:1,records:[],...more,
    });

    it("P3C-6: invalidates cached repositories on repository.changed and project checkout changes", async () => {
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        let eventCb: ((events: {type: string}[], gap?: boolean) => void) | undefined;
        let repoCalls = 0;
        let rejectSuperseded!: (err: Error) => void;
        let repos = [{id:"r1",name:"repo-one",checkouts:["chk1"]}];
        let checkouts = [{id:"chk1",path:"/a/repo-one"}];
        const failed = vi.fn();
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "integrationState") return baseState();
                if (action === "integrationIssues") return {issues:[],complete:true};
                if (action === "projectList") return {projects:[{id:"p1",name:"Project 1",checkouts}]};
                if (action === "integrationRepositories") {
                    repoCalls++;
                    if (repoCalls === 2) return new Promise((_,reject) => { rejectSuperseded = reject; });
                    return {fork:true,repositories:repos};
                }
                return {};
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:(types: string[], cb: typeof eventCb) => { if (types.includes("repository.changed")) eventCb = cb; return () => undefined; },
            failed,confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const panel = mountIntegrations(root as unknown as HTMLElement,app,{} as never);
        panel.setVisible(true);
        await vi.waitFor(() => expect(repoCalls).toBe(1));
        expect(eventCb).toBeDefined();

        // repository.changed with same project name & checkouts still invalidates cache and re-fetches!
        repos = [{id:"r1",name:"repo-one",checkouts:["chk1"]},{id:"r2",name:"repo-two",checkouts:["chk1"]}];
        eventCb!([{type:"repository.changed"}],false);
        await vi.waitFor(() => expect(rejectSuperseded).toBeDefined());
        expect(repoCalls).toBe(2);

        // project.changed adding a checkout supersedes the in-flight 2nd request; when the 2nd request later rejects, no stale error notice/toast fires!
        checkouts = [{id:"chk1",path:"/a/repo-one"},{id:"chk2",path:"/a/repo-two"}];
        eventCb!([{type:"project.changed"}],false);
        await vi.waitFor(() => expect(repoCalls).toBe(3));
        rejectSuperseded(new RequestError("offline","offline",{},{kind:"outside"}));
        await new Promise(r => setTimeout(r,20));
        expect(failed).not.toHaveBeenCalled();
        panel.dispose();
    });

    it("P3C-7: renders orphaned mapping.fields rows for deleted connections so user can remove them and save", async () => {
        const wrongCalls: string[] = [];
        let savedMapping: Mapping | undefined;
        const host: Host = {
            request:vi.fn(async () => ({fork:true,repositories:[]}) as never),
            change:vi.fn() as never,
            carryOut:vi.fn(async (_about,_done,run) => run((async (_action: string, params?: {mapping?: Mapping}) => {
                savedMapping = params?.mapping;
                return {revision:2};
            }) as never)) as never,
            act:async fn => fn(),
            wrong:(_place,text) => { wrongCalls.push(text); },
            reload:async () => undefined,
            show:() => undefined,explain:() => undefined,
            projects:() => [{id:"p1",name:"Project 1",checkouts:[]}],
            say:() => undefined,confirm:async () => true,select:() => undefined,alive:() => true,visible:() => true,
        };
        const view = mappingView(host);
        document.body.append(view.element as unknown as Node);
        view.update(baseState({
            mapping:{...structuredClone(baseMapping),solutions:[],fields:[{connection:"deleted-conn",solutionField:"",cycleField:"labels"}]},
        }));
        const el = inPage(view.element);
        expect(el.textContent).toContain("없어진 연결 필드 삭제");

        // Saving before deleting orphan is blocked by unfinished():
        const saveBtn = () => el.all.find(e => e.tag === "button" && e.dataset.key === "save-mapping")!;
        saveBtn().press();
        await vi.waitFor(() => expect(saveBtn().getAttribute("aria-busy")).not.toBe("true"));
        expect(wrongCalls.at(-1)).toContain("필드 이름과 기본 프로필을 입력하세요.");
        expect(savedMapping).toBeUndefined();

        // Removing the orphaned field row unblocks save and sends clean mapping:
        const removeBtn = el.all.find(e => e.tag === "button" && e.textContent.includes("없어진 연결 필드 삭제"))!;
        removeBtn.press();
        expect(el.textContent).not.toContain("없어진 연결 필드 삭제");
        saveBtn().press();
        await vi.waitFor(() => expect(savedMapping).toBeDefined());
        expect(savedMapping!.fields).toBeUndefined();
    });
});

describe("Wave P3-C: environments, repositories & plugins regressions", () => {
    it("P3C-8: hides stale ownMeaning across project switch while loading or after failure", async () => {
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        let rejectB!: (err: Error) => void;
        const projects = [
            {id:"pA",name:"Project A",archived:false,checkouts:[{id:"cA",path:"/a",state:"ready"}]},
            {id:"pB",name:"Project B",archived:false,checkouts:[{id:"cB",path:"/b",state:"ready"}]},
        ];
        const app = {
            request:vi.fn(async (action: string, params?: {project?: string}) => {
                if (action === "projectList") return {projects};
                if (action === "environmentList") {
                    if (params?.project === "pB") return new Promise((_,reject) => { rejectB = reject; });
                    return {
                        environments:[{id:"docker",title:"Docker"},{id:"local",title:"Local"}],
                        profiles:["default"],
                        standard:{environment:"docker",profile:"default"},
                        project:{environment:"local"},
                        effective:{environment:"local",profile:"default"},
                    };
                }
                if (action === "environmentState") return {container:{state:"none"},sessions:[],operation:null,mise:null,newSocket:false,socketAlways:false};
                if (action === "environmentLeft") return {containers:[]};
                return {};
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:() => () => undefined,failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const panel = mountEnvironments(root as unknown as HTMLElement,app,{project:"pA"} as never);
        panel.setVisible(true);
        const ownMeaningText = "컨테이너 없이 내 계정 권한으로 그대로 실행됩니다.";
        await vi.waitFor(() => {
            const p = root.all.find(e => e.tag === "p" && e.textContent.includes(ownMeaningText));
            expect(p).toBeDefined();
            expect(p!.closest("div")!.hidden).toBe(false);
        });
        // Switch to Project B (pending environmentList): stale Project A ownMeaning MUST hide immediately!
        panel.setScope?.({project:"pB"});
        await vi.waitFor(() => expect(rejectB).toBeDefined());
        const ownNode = root.all.find(e => e.tag === "p" && e.textContent.includes(ownMeaningText));
        expect(!ownNode || ownNode.closest("div")!.hidden).toBe(true);
        // Reject Project B's environmentList: stale Project A ownMeaning stays hidden.
        rejectB(new RequestError("offline","offline",{},{kind:"outside"}));
        await new Promise(r => setTimeout(r,20));
        const afterReject = root.all.find(e => e.tag === "p" && e.textContent.includes(ownMeaningText));
        expect(!afterReject || afterReject.closest("div")!.hidden).toBe(true);
        panel.dispose();
    });

    it("P3C-10 & P3C-11: cancelling addForm clears failed search notice and lock() disables button.ui-row-main search rows", async () => {
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        let searchCalls = 0, failSearch = true;
        let resolveAdd!: (v: {name: string}) => void;
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "repositoryList") return {folders:[],repositories:[],others:[]};
                if (action === "repositoryProviders") return {providers:[{id:"gh",title:"GitHub"}]};
                if (action === "repositorySearch") {
                    searchCalls++;
                    if (failSearch) throw new RequestError("provider-failed","fail",{service:"GitHub"},{kind:"outside"});
                    return {repositories:[{id:"1",name:"repo-a",cloneUrl:"https://host/a.git"},{id:"2",name:"repo-b",cloneUrl:"https://host/b.git"}]};
                }
                if (action === "repositoryAdd") return new Promise<{name: string}>(done => { resolveAdd = done; });
                return {};
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:() => () => undefined,failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const panel = mountRepositories(root as unknown as HTMLElement,app,{project:"p1"} as never);
        panel.setVisible(true);
        await vi.waitFor(() => expect(root.all.some(e => e.tag === "button" && e.textContent.includes("원격 저장소 추가"))).toBe(true));

        // Open addForm & trigger failing search:
        root.all.find(e => e.tag === "button" && e.textContent.includes("원격 저장소 추가"))!.press();
        const searchForm = root.all.find(e => e.tag === "form" && e.className.includes("repos-search"))! as unknown as {onsubmit?(e: Event): void};
        searchForm.onsubmit?.(new Event("submit",{cancelable:true}));
        await vi.waitFor(() => expect(root.textContent).toContain("다시 시도"));
        expect(searchCalls).toBe(1);

        // Cancel addForm -> stale "다시 시도" error notice is cleared!
        root.all.find(e => e.tag === "button" && e.textContent === "취소")!.press();
        expect(root.textContent).not.toContain("다시 시도");

        // Reopen addForm, succeed search, click first result row -> all button.ui-row-main rows get aria-disabled="true"!
        failSearch = false;
        root.all.find(e => e.tag === "button" && e.textContent.includes("원격 저장소 추가"))!.press();
        const searchForm2 = root.all.find(e => e.tag === "form" && e.className.includes("repos-search"))! as unknown as {onsubmit?(e: Event): void};
        searchForm2.onsubmit?.(new Event("submit",{cancelable:true}));
        await vi.waitFor(() => expect(root.all.filter(e => e.tag === "button" && e.className.includes("ui-row-main"))).toHaveLength(2));
        const rows = root.all.filter(e => e.tag === "button" && e.className.includes("ui-row-main"));
        rows[0].press();
        await vi.waitFor(() => expect(resolveAdd).toBeDefined());
        expect(rows.every(r => r.getAttribute("aria-disabled") === "true")).toBe(true);
        expect(rows.every(r => r.getAttribute("aria-description")?.includes("앞선 작업이 끝나면"))).toBe(true);
        // Cold-Eyes R1: clicking locked button.ui-row-main shows tooltip with blocked reason:
        rows[1].dispatchEvent(new Event("click",{cancelable:true}));
        expect(inPage(document.body).all.some(e => e.className.includes("ui-tip") && e.textContent.includes("앞선 작업이 끝나면"))).toBe(true);
        resolveAdd({name:"repo-a"});
        await vi.waitFor(() => expect(root.textContent).toContain("repo-a 저장소를 추가했습니다."));
        panel.dispose();

        // Also check CSS rule in web/repositories/panel.css:
        const css = readFileSync(join(process.cwd(),"web/repositories/panel.css"),"utf8");
        expect(css).toContain(".repos .ui-row-main[aria-disabled=true]");
    });

    it("P3C-12: per-card redraw preserves exact badInput number DOM node while updating sibling card and deferring focused text edits", async () => {
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        const makePlugin = (id: string, name: string, state: Plugin["state"], desc: string): Plugin => ({
            id,name,description:desc,follow:true,state,projects:"all",source:{type:"folder",path:"/" + id},
            versions:[{revision:"a".repeat(64),version:"1.0.0",at:1,approved:true,ran:true,added:{permissions:[],provides:[],domains:[],main:false,servers:false},permissions:[],provides:[],domains:[],skills:[],servers:[],automations:[],needs:[],views:[]}],
            active:"a".repeat(64),settings:id === "pA" ? [{key:"limit",title:"제한",type:"number",value:10},{key:"note",title:"메모",type:"text",value:"a"},{key:"extra",title:"추가",type:"text",value:"b"}] : [],
            contributions:[],output:"",inUse:0,omitted:[],doubtful:[],
        });
        let listData: PluginList = {
            builtin:[],projects:[],shipped:[],
            plugins:[makePlugin("pA","플러그인 A","running","desc-1"),makePlugin("pB","플러그인 B","running","desc-b1")],
        };
        let enableCount = 0;
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "pluginList") return structuredClone(listData);
                if (action === "pluginEnable") {
                    enableCount++;
                    listData = {
                        ...listData,
                        plugins:[
                            makePlugin("pA","플러그인 A","running",enableCount === 1 ? "desc-2" : "desc-3"),
                            makePlugin("pB","플러그인 B",enableCount === 1 ? "disabled" : "running",enableCount === 1 ? "desc-b2" : "desc-b3"),
                        ],
                    };
                    return structuredClone(listData);
                }
                return {};
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:() => () => undefined,failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const panel = mountPlugins(root as unknown as HTMLElement,app,{} as never);
        panel.setVisible(true);
        await vi.waitFor(() => expect(root.textContent).toContain("플러그인 A"));
        const cardA = root.all.find(e => e.dataset.id === "pA")!;
        const numInput = cardA.all.find(e => e.tag === "input" && (e as unknown as {type?: string}).type === "number")! as StandInElement & {validity: {badInput: boolean}; value: string; oninput?: (e: Event) => void};
        numInput.validity.badInput = true;

        // Toggle Plugin B -> Plugin B updates to "켜기", AND Plugin A updates to "desc-2" while reusing the exact badInput numInput DOM node!
        const cardB = root.all.find(e => e.dataset.id === "pB")!;
        cardB.all.find(e => e.tag === "button" && e.dataset.acts === "switch")!.press();
        await vi.waitFor(() => expect(root.all.find(e => e.dataset.id === "pB")!.textContent).toContain("켜기"));
        const cardA2 = root.all.find(e => e.dataset.id === "pA")!;
        expect(cardA2.textContent).toContain("desc-2");
        expect(cardA2.all.find(e => e.tag === "input" && (e as unknown as {type?: string}).type === "number")).toBe(numInput);
        expect(numInput.validity.badInput).toBe(true);

        // Focus text input inside Card A during next sibling toggle -> Card A defers update ("desc-3"), and moving focus between text inputs inside Card A must NOT flush deferred update (Cold-Eyes R1: later stays "late", not escalated to "now")!
        numInput.validity.badInput = false;
        const textInputs = cardA2.all.filter(e => e.tag === "input" && (e as unknown as {type?: string}).type !== "number");
        textInputs[0].focus();
        root.all.find(e => e.dataset.id === "pB")!.all.find(e => e.tag === "button" && e.dataset.acts === "switch")!.press();
        await vi.waitFor(() => expect(root.all.find(e => e.dataset.id === "pB")!.textContent).toContain("끄기"));
        expect(root.all.find(e => e.dataset.id === "pA")).toBe(cardA2);
        expect(cardA2.textContent).toContain("desc-2");
        const cardList = root.all.find(e => e.className.includes("plugin-list"))!;
        textInputs[1].focus();
        cardList.dispatchEvent(new Event("focusout"));
        await new Promise(r => setTimeout(r,20));
        expect(root.all.find(e => e.dataset.id === "pA")).toBe(cardA2);
        expect(cardA2.textContent).toContain("desc-2");

        // Once focus leaves Card A entirely, deferred update flushes onto Plugin A:
        (document as unknown as {activeElement: unknown}).activeElement = document.body;
        cardList.dispatchEvent(new Event("focusout"));
        await vi.waitFor(() => expect(root.all.find(e => e.dataset.id === "pA")!.textContent).toContain("desc-3"));
        panel.dispose();
    });

    it("P3C-13 & P3C-14: addPlugin scrolls notice failures into view and clears inline field errors on edit/file pick", async () => {
        const app = {change:vi.fn()} as unknown as App;
        let failMode: "outside" | "input" = "outside";
        const add = vi.fn(async () => {
            if (failMode === "outside") throw new RequestError("offline","offline",{},{kind:"outside"});
            throw new RequestError("folder-missing","폴더가 없습니다.",{},{kind:"input"});
        });
        const abort = new AbortController();
        const done = addPlugin(app,{add,check:vi.fn(),signal:abort.signal});
        const dlg = inPage(document.body).all.find(e => e.tag === "dialog")!;
        const pathInput = dlg.all.find(e => e.tag === "input" && (e as unknown as {name?: string}).name === "path")! as StandInElement & {value: string; oninput?(e: Event): void};
        pathInput.value = "/tmp/plugin";
        pathInput.oninput?.({target:pathInput} as unknown as Event);
        const submitForm = dlg.all.find(e => e.tag === "form")! as unknown as {onsubmit?(e: Event): void};

        // P3C-13: notice failure calls scrollIntoView({block:"nearest"})
        submitForm.onsubmit?.(new Event("submit"));
        await vi.waitFor(() => expect(dlg.all.some(e => e.className.includes("ui-notice"))).toBe(true));
        const noticeEl = dlg.all.find(e => e.className.includes("ui-notice"))! as StandInElement & {scrollIntoView: ReturnType<typeof vi.fn>};
        expect(noticeEl.scrollIntoView).toHaveBeenCalledWith({block:"nearest"});

        // P3C-14: inline input error sets aria-invalid="true" and editing clears it immediately!
        failMode = "input";
        submitForm.onsubmit?.(new Event("submit"));
        await vi.waitFor(() => expect(pathInput.getAttribute("aria-invalid")).toBe("true"));
        pathInput.value = "/tmp/plugin-2";
        pathInput.oninput?.({target:pathInput} as unknown as Event);
        expect(pathInput.getAttribute("aria-invalid")).toBeNull();
        expect(dlg.all.some(e => e.className.includes("ui-problem") && !e.hidden && e.textContent.trim().length > 0)).toBe(false);

        abort.abort();
        await done;
    });
});
