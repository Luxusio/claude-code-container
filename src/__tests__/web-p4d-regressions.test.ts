import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetProfile } from "../account/adapters/forget.js";
import { copiedInto, mcpServersOf, rememberCopied } from "../account/adapters/profile-settings.js";
import { copiedStore } from "../account/adapters/store.js";
import { mount as mountAccounts } from "../../web/accounts/panel.js";
import { RequestError, type App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import { visualEditor } from "../../web/automation/editor.js";
import type { Catalog, Definition } from "../../web/automation/model.js";
import { mount as mountAutomation } from "../../web/automation/panel.js";
import { webhookPart } from "../../web/automation/webhook.js";
import { begin } from "../../web/automation/work.js";
import { mount as mountEnvironments } from "../../web/environments/panel.js";
import { connectionsView } from "../../web/integrations/connections.js";
import { issuesView } from "../../web/integrations/issues.js";
import { mappingView } from "../../web/integrations/mapping.js";
import type { State as IntegrationState } from "../../web/integrations/model.js";
import type { Host } from "../../web/integrations/panel.js";
import type { List as PluginList, Plugin } from "../../web/plugins/model.js";
import { mount as mountPlugins } from "../../web/plugins/panel.js";
import { mount as mountRepositories } from "../../web/repositories/panel.js";
import { mount as mountSystem } from "../../web/system/panel.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const click = (el: StandInElement) => (el as unknown as {click(): void}).click();

function setupDom() {
    standInPage();
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
    vi.stubGlobal("HTMLDialogElement",StandInElement);
    vi.stubGlobal("Node",Object.assign(StandInElement,{DOCUMENT_POSITION_FOLLOWING:4}));
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("window",Object.assign(new EventTarget(),{
        setTimeout:(...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
        clearTimeout:(id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
        innerWidth:1000,innerHeight:800,
    }));
    vi.stubGlobal("addEventListener",vi.fn());
    vi.stubGlobal("removeEventListener",vi.fn());
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => { cb(); return 1; });
    vi.stubGlobal("cancelAnimationFrame",vi.fn());
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("history",{state:null,replaceState:vi.fn(),pushState:vi.fn()});
    vi.stubGlobal("location",{origin:"http://localhost:3000",pathname:"/",hash:"#v/automation"});
    Object.assign(document,{
        hidden:false,
        activeElement:null,
        removeEventListener:vi.fn(),
        querySelector:(sel: string) => inPage(document.body).querySelector(sel),
        querySelectorAll:(sel: string) => inPage(document.body).querySelectorAll(sel),
    });
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => {
        const node = baseCreate(tag) as unknown as StandInElement & {
            value?: string;
            type?: string;
            checked?: boolean;
            disabled?: boolean;
            validity?: {badInput: boolean};
            scrollIntoView?: () => void;
            checkVisibility?: () => boolean;
            setSelectionRange?: () => void;
            popoverTargetElement?: StandInElement | null;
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
        Object.defineProperty(node,"isConnected",{get:() => inPage(document.body).contains(node),set() {},configurable:true});
        Object.defineProperty(node,"classList",{get:() => {
            const names = () => node.className.split(" ").filter(Boolean);
            return {
                contains:(n: string) => names().includes(n),
                add:(...more: string[]) => { node.className = [...names(),...more].join(" "); },
                remove:(...less: string[]) => { node.className = names().filter(n => !less.includes(n)).join(" "); },
                toggle:(name: string, on?: boolean) => {
                    const has = names().includes(name), next = on === undefined ? !has : on;
                    node.className = [...names().filter(n => n !== name),...(next ? [name] : [])].join(" ");
                },
            };
        },configurable:true});
        (node.style as unknown as {setProperty: () => void}).setProperty = () => undefined;
        node.value = "";
        node.validity = {badInput:false};
        node.scrollIntoView = vi.fn();
        node.checkVisibility = () => !node.hidden;
        node.setSelectionRange = () => undefined;
        (node as unknown as {compareDocumentPosition: () => number}).compareDocumentPosition = () => 4;
        let dialogOpen = false;
        Object.defineProperty(node,"open",{get:() => dialogOpen,set(v: boolean) { dialogOpen = v; },configurable:true});
        (node as unknown as {showModal: () => void}).showModal = () => { dialogOpen = true; };
        (node as unknown as {close: () => void}).close = () => { dialogOpen = false; node.dispatchEvent(new Event("close")); };
        node.focus = () => { (document as unknown as {activeElement?: unknown}).activeElement = node; };
        const origDispatch = node.dispatchEvent.bind(node);
        node.dispatchEvent = (ev: Event) => {
            const res = origDispatch(ev);
            const handler = (node as unknown as Record<string,unknown>)["on" + ev.type];
            if (typeof handler === "function") (handler as (e: Event) => void).call(node,ev);
            return res;
        };
        (node as unknown as {requestSubmit: () => void}).requestSubmit = () => {
            node.dispatchEvent(new Event("submit",{cancelable:true}));
        };
        (node as unknown as {click: () => void}).click = () => {
            node.dispatchEvent(new Event("click",{bubbles:true,cancelable:true}));
        };
        const origClosest = node.closest.bind(node);
        node.closest = (sel: string): StandInElement | null => {
            if (sel.startsWith(".")) {
                let cur: StandInElement | undefined = node;
                while (cur) { if (cur.className.split(" ").includes(sel.slice(1))) return cur; cur = (cur as unknown as {parent?: StandInElement}).parent; }
                return null;
            }
            if (sel === "[hidden]") {
                let cur: StandInElement | undefined = node;
                while (cur) { if (cur.hidden) return cur; cur = (cur as unknown as {parent?: StandInElement}).parent; }
                return null;
            }
            return origClosest(sel);
        };
        const origMatches = node.matches.bind(node);
        node.matches = (sel?: string) => {
            if (!sel) return false;
            if (sel === ":modal") return node.tag === "dialog" && dialogOpen;
            if (sel.includes("input") && node.tag === "input") return true;
            if (sel.includes("textarea") && node.tag === "textarea") return true;
            if (sel.includes("select") && node.tag === "select") return true;
            if (sel.includes("summary") && node.tag === "summary") return true;
            return origMatches(sel);
        };
        const origQsa = node.querySelectorAll.bind(node);
        node.querySelectorAll = (sel: string) => {
            if (sel === ".plugin-projects input") return node.all.filter(e => e.tag === "input" && !!e.closest(".plugin-projects"));
            if (sel.includes(",")) {
                const parts = sel.split(",").map(s => s.trim());
                return node.all.filter(el => parts.some(p => matchSimple(el,p)));
            }
            if (sel.startsWith(".") || sel.includes("[") || sel.includes(":scope")) return node.all.filter(el => matchSimple(el,sel));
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
    if (clean === "dialog[open]") return el.tag === "dialog" && Boolean((el as unknown as {open?: boolean}).open);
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

const sampleCatalog: Catalog = {
    triggers:[
        {id:"manual",title:"직접 실행",settings:[],output:{type:"object",properties:{}}},
        {id:"webhook",title:"웹훅",settings:[],output:{type:"object",properties:{}}},
    ],
    events:[],
    operations:[
        {
            id:"numop",title:"숫자 작업",effect:"write",
            input:{type:"object",properties:{
                count:{type:"integer",title:"횟수",enum:[0,1,2]},
                flag:{type:"boolean",title:"사용",enum:[true,false]},
                channel:{type:"string",title:"채널","x-ccc-choices":"slack/channels"},
            }},
            output:{type:"object",properties:{}},
        },
    ],
    codeError:null,
    names:{
        of:(_l: string, _g: unknown, v: string) => v,
        read:async () => [{id:"c1",label:"일반"}],
    } as never,
};

beforeEach(() => setupDom());
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("Wave P4-D: automation regressions", () => {
    it("P4D-1 & P4D-2: visualEditor preserves typed numeric/boolean enums and aborts pick() dialog on dispose or ask signal", async () => {
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        const draft: Definition = {trigger:{type:"manual",settings:{}},steps:[{id:"s1",type:"numop",input:{}}],limit:1};
        let askAc = new AbortController();
        const ed = visualEditor(root as unknown as HTMLElement,draft,{
            catalog:sampleCatalog,choices:{checkouts:[],repositories:[],accounts:[],profiles:[]},
            problems:[],formats:new Map(),ask:() => askAc.signal,changed() {},
        });
        const selects = root.all.filter(e => e.className.includes("ui-select")) as Array<StandInElement & {popoverTargetElement: StandInElement}>;
        const countSel = selects.find(s => s.closest(".ui-field")?.textContent.includes("횟수"))!;
        const flagSel = selects.find(s => s.closest(".ui-field")?.textContent.includes("사용"))!;
        countSel.popoverTargetElement.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"open"}));
        click(countSel.popoverTargetElement.all.find(b => b.tag === "button" && b.textContent.trim() === "0")!);
        expect(draft.steps[0].input.count).toBe(0);
        flagSel.popoverTargetElement.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"open"}));
        click(flagSel.popoverTargetElement.all.find(b => b.tag === "button" && b.textContent.trim() === "false")!);
        expect(draft.steps[0].input.flag).toBe(false);
        // Selecting empty ("기본값") deletes the key:
        countSel.popoverTargetElement.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"open"}));
        click(countSel.popoverTargetElement.all.find(b => b.tag === "button" && b.textContent.includes("기본값"))!);
        expect("count" in draft.steps[0].input).toBe(false);

        // P4D-2: open pick() dialog -> aborting ask() signal closes it; re-open -> ed.dispose() also closes it!
        const pickBtn = root.all.find(e => e.className.includes("auto-pick"))!;
        click(pickBtn);
        await vi.waitFor(() => expect(inPage(document.body).all.some(e => e.tag === "dialog" && (e as unknown as {open: boolean}).open)).toBe(true));
        askAc.abort();
        await vi.waitFor(() => expect(inPage(document.body).all.some(e => e.tag === "dialog" && (e as unknown as {open: boolean}).open)).toBe(false));
        await vi.waitFor(() => expect(pickBtn.getAttribute("aria-busy")).not.toBe("true"));

        askAc = new AbortController();
        click(pickBtn);
        await vi.waitFor(() => expect(inPage(document.body).all.some(e => e.tag === "dialog" && (e as unknown as {open: boolean}).open)).toBe(true));
        ed.dispose();
        expect(inPage(document.body).all.some(e => e.tag === "dialog" && (e as unknown as {open: boolean}).open)).toBe(false);
    });

    it("P4D-3 & P4D-4: automation panel guards informed() on failed initial read, re-chains on superseded read(), and ignores out-of-order read() responses", async () => {
        // Case 1 (P4D-4): overlapping read() calls — slow 1st read resolves after fast 2nd read -> must NOT clobber 2nd read's projects or catalog!
        let callNo = 0;
        let projCallNo = 0;
        let resolveFirstCatalog!: (c: Catalog) => void;
        let eventCb: (() => void) | undefined;
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "automationCatalog") {
                    callNo++;
                    if (callNo === 1) return new Promise<Catalog>(r => { resolveFirstCatalog = r; });
                    return {...sampleCatalog,triggers:[...sampleCatalog.triggers,{id:"slack/message",title:"Slack",settings:[],output:{type:"object",properties:{}}}]};
                }
                if (action === "projectList") {
                    projCallNo++;
                    return {projects:[{id:projCallNo === 1 ? "p-old" : "p-new",name:projCallNo === 1 ? "Old" : "New",loose:false}]};
                }
                if (action === "automationList") return {rules:[]};
                if (action === "pluginAutomations") return {automations:[]};
                if (action === "automationRuns") return {runs:[]};
                if (action === "accountList") return {accounts:[],profiles:[]};
                if (action === "integrationState") return {connections:[],mapping:{solutions:[]}};
                if (action === "environmentList") return {effective:{environment:"local"}};
                if (action === "repositoryList") return {folders:[],repositories:[],others:[]};
                if (action === "pageOptions") return {defaultTool:"claude"};
                return {};
            }),
            onEvents:(types: string[], cb: () => void) => { if (types.includes("automation.rules")) eventCb = cb; return () => undefined; },
            failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        const panel = mountAutomation(root as unknown as HTMLElement,app,{});
        panel.setVisible(true);
        await vi.waitFor(() => expect(resolveFirstCatalog).toBeTypeOf("function"));
        // Mark stale via automation.rules, then hide/show to trigger an overlapping 2nd read immediately:
        eventCb?.();
        panel.setVisible(false);
        panel.setVisible(true);
        await vi.waitFor(() => expect(callNo).toBe(2));
        await vi.waitFor(() => expect(root.all.some(e => e.tag === "button" && e.textContent.includes("직접 만들기"))).toBe(true));
        // Now stale 1st read resolves with empty triggers & Old project -> MUST be ignored!
        resolveFirstCatalog({...sampleCatalog,triggers:[]});
        await new Promise(r => setTimeout(r,20));
        // Call 2's slack/message trigger survived (Slack example is ready, NOT "연결 필요"):
        const slackBtn = root.all.find(e => e.tag === "button" && e.textContent.includes("Slack"))!;
        expect(slackBtn.textContent).not.toContain("연결 필요");
        // Open work editor -> verify 2nd read's project ("New") survived stale 1st read ("Old")!
        click(root.all.find(e => e.tag === "button" && e.textContent.includes("직접 만들기"))!);
        await vi.waitFor(() => expect(root.textContent).toContain("블록 추가"));
        expect(root.textContent).toContain("New");
        expect(root.textContent).not.toContain("Old");
        expect(root.textContent).toContain("직접 시작할 때");
        panel.dispose();

        // Case 1b (P4D-3/4 interaction): informed() waits on 1st read, 2nd read supersedes 1st, 1st settles early without setting catalog, 2nd settles -> informed() re-chains and runs!
        let supCall = 0;
        let supProj = 0;
        let resolveSup1!: (c: Catalog) => void;
        let resolveSup2!: (c: Catalog) => void;
        let supEventCb: (() => void) | undefined;
        const appSup = {
            request:vi.fn(async (action: string) => {
                if (action === "automationCatalog") {
                    supCall++;
                    if (supCall === 1) return new Promise<Catalog>(r => { resolveSup1 = r; });
                    return new Promise<Catalog>(r => { resolveSup2 = r; });
                }
                if (action === "projectList") {
                    supProj++;
                    return {projects:[{id:supProj === 1 ? "p-first" : "p-second",name:supProj === 1 ? "First" : "Second",loose:false}]};
                }
                if (action === "automationList") return {rules:[]};
                if (action === "pluginAutomations") return {automations:[]};
                if (action === "automationRuns") return {runs:[]};
                if (action === "accountList") return {accounts:[],profiles:[]};
                if (action === "integrationState") return {connections:[],mapping:{solutions:[]}};
                if (action === "environmentList") return {effective:{environment:"local"}};
                if (action === "repositoryList") return {folders:[],repositories:[],others:[]};
                if (action === "pageOptions") return {defaultTool:"claude"};
                return {};
            }),
            onEvents:(types: string[], cb: () => void) => { if (types.includes("automation.rules")) supEventCb = cb; return () => undefined; },
            failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const rootSup = document.createElement("div") as unknown as StandInElement;
        document.body.append(rootSup as unknown as Node);
        const panelSup = mountAutomation(rootSup as unknown as HTMLElement,appSup,{create:true});
        panelSup.setVisible(true);
        await vi.waitFor(() => expect(resolveSup1).toBeTypeOf("function"));
        // Click "직접 만들기" while 1st read is still pending -> informed() chains on 1st read:
        click(rootSup.all.find(e => e.tag === "button" && e.textContent.includes("직접 만들기"))!);
        // Trigger overlapping 2nd read that supersedes 1st:
        supEventCb?.();
        panelSup.setVisible(false);
        panelSup.setVisible(true);
        await vi.waitFor(() => expect(resolveSup2).toBeTypeOf("function"));
        // 1st read resolves first (superseded, returns early without setting catalog) -> must NOT open yet:
        resolveSup1({...sampleCatalog,triggers:[]});
        await new Promise(r => setTimeout(r,15));
        expect(rootSup.textContent).not.toContain("블록 추가");
        // 2nd read resolves -> informed() re-chained onto 2nd read and opens work editor with "Second"!
        resolveSup2(sampleCatalog);
        await vi.waitFor(() => expect(rootSup.textContent).toContain("블록 추가"));
        expect(rootSup.textContent).toContain("Second");
        panelSup.dispose();

        // Case 2 (P4D-3): initial read fails -> clicking "직접 만들기" on startView does NOT proceed with undefined catalog!
        let failCatalog = true;
        const app2 = {
            request:vi.fn(async (action: string) => {
                if (action === "automationCatalog") {
                    if (failCatalog) throw new RequestError("offline","offline",undefined,{kind:"outside"});
                    return sampleCatalog;
                }
                if (action === "projectList") return {projects:[]};
                if (action === "automationList") return {rules:[]};
                if (action === "pluginAutomations") return {automations:[]};
                if (action === "automationRuns") return {runs:[]};
                if (action === "accountList") return {accounts:[],profiles:[]};
                if (action === "integrationState") return {connections:[],mapping:{solutions:[]}};
                if (action === "environmentList") return {effective:{environment:"local"}};
                if (action === "repositoryList") return {folders:[],repositories:[],others:[]};
                if (action === "pageOptions") return {defaultTool:"claude"};
                return {};
            }),
            onEvents:() => () => undefined,failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const root2 = document.createElement("div") as unknown as StandInElement;
        document.body.append(root2 as unknown as Node);
        const panel2 = mountAutomation(root2 as unknown as HTMLElement,app2,{create:true});
        panel2.setVisible(true);
        await vi.waitFor(() => expect(root2.all.some(e => e.tag === "button" && e.textContent.includes("직접 만들기"))).toBe(true));
        await new Promise(r => setTimeout(r,15));
        const emptyBtn = root2.all.find(e => e.tag === "button" && e.textContent.includes("직접 만들기"))!;
        click(emptyBtn);
        await new Promise(r => setTimeout(r,15));
        // Still on startView (did not enter broken openWork without catalog!):
        expect(root2.all.some(e => e.tag === "button" && e.textContent.includes("직접 만들기"))).toBe(true);
        // Once catalog recovers, clicking again retries via refresh() and opens work cleanly!
        failCatalog = false;
        click(emptyBtn);
        await vi.waitFor(() => expect(root2.textContent).toContain("블록 추가"));
        panel2.dispose();
    });

    it("P4D-5: webhookPart shows in-flight one-time secret even when trigger switched away from webhook (0 toasts)", () => {
        const w = begin({
            name:"웹훅",
            draft:{trigger:{type:"manual",settings:{}},steps:[],limit:1},
            rule:{id:"r1",name:"웹훅",enabled:true,draft:false,definition:{trigger:{type:"webhook",settings:{}},steps:[],limit:1},problems:[],webhook:{url:"http://localhost/h",ready:true}} as never,
        });
        w.secret = {text:"sec-xyz",shown:false};
        const part = webhookPart(w,{moved:async () => undefined,renew:async () => undefined});
        expect(part.root.textContent).toContain("Authorization: Bearer sec-xyz");
        expect(w.secret.shown).toBe(true);
        expect(inPage(document.body).all.some(e => e.className.includes("ui-toast"))).toBe(false);
    });
});

describe("Wave P4-D: accounts & profile-settings regressions", () => {
    it("P4D-7: rate-limited account with another broken profile still names refused profile and prefers login-blocked profile", async () => {
        setPage({terminal:{client:"c1"}} as never);
        const startedProfiles: string[] = [];
        const app = {
            request:vi.fn(async (action: string, params?: Record<string,unknown>) => {
                if (action === "accountList") return {
                    accounts:[{id:"a1",runtime:"claude",alias:"Work",places:["default","work"],blocked:{reason:"limit",message:"한도"}}],
                    real:[{key:"k1",runtime:"claude",account:"a1",email:"a@b.com",places:["default","work"],identified:true}],
                    profiles:[
                        {name:"default",accounts:["a1"],separate:false,blocked:{claude:{reason:"limit",message:"한도"}}},
                        {name:"work",accounts:["a1"],separate:false,blocked:{claude:{reason:"login",message:"로그인 필요"}}},
                    ],
                    logins:[],warning:20,
                };
                if (action === "projectList") return {projects:[{id:"p1",name:"P1",archived:false,loose:false,checkouts:[{id:"c1",path:"/p1",state:"ready"}]}]};
                if (action === "environmentReady") return {ready:true};
                if (action === "sessionStart") { startedProfiles.push(String(params?.profile)); return {id:"s-login"}; }
                return {};
            }),
            change:async ({run}: {run: (send: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:() => () => undefined,failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        const panel = mountAccounts(root as unknown as HTMLElement,app,{});
        panel.setVisible(true);
        await vi.waitFor(() => expect(root.textContent).toContain("프로필 work에서는 쓸 수 없습니다"));
        const moreBtn = root.all.find(e => e.dataset.key === "real:k1") as StandInElement & {popoverTargetElement: StandInElement};
        moreBtn.popoverTargetElement.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"open"}));
        const reSign = moreBtn.popoverTargetElement.all.find(e => e.tag === "button" && e.textContent.includes("다시 로그인"))!;
        expect(reSign).toBeDefined();
        click(reSign);
        await vi.waitFor(() => expect(inPage(document.body).all.some(e => e.tag === "dialog" && (e as unknown as {open: boolean}).open)).toBe(true));
        const loginDlg = inPage(document.body).all.find(e => e.tag === "dialog" && (e as unknown as {open: boolean}).open)!;
        const loginForm = loginDlg.all.find(e => e.tag === "form") as StandInElement & {requestSubmit(): void};
        loginForm.requestSubmit();
        await vi.waitFor(() => expect(startedProfiles).toEqual(["work"]));
        panel.dispose();
    });

    it("P4D-8: Object.hasOwn guards prevent Object.prototype collisions for 'constructor'/'toString' profile names", () => {
        vi.spyOn(copiedStore,"read").mockReturnValue({});
        const updateSpy = vi.spyOn(copiedStore,"update").mockImplementation(() => undefined as never);
        expect(copiedInto("constructor")).toBeUndefined();
        expect(copiedInto("toString")).toBeUndefined();
        expect(() => mcpServersOf("constructor")).not.toThrow();
        expect(() => rememberCopied([],"constructor")).not.toThrow();
        updateSpy.mockClear();
        expect(() => forgetProfile("constructor")).not.toThrow();
        // forgetProfile must NOT call copiedStore.update when "constructor" is not an own key:
        expect(updateSpy).not.toHaveBeenCalled();
    });
});

describe("Wave P4-D: integrations regressions", () => {
    function makeHost(overrides: Record<string,unknown> = {}): Host {
        return {
            alive:() => true,
            projects:() => [{id:"p1",name:"P1",checkouts:[]}],
            request:vi.fn(async () => ({})),
            change:vi.fn(async ({run}: {run: (s: App["request"]) => Promise<unknown>}) => ({value:await run(vi.fn(async () => ({})) as never),told:false})),
            carryOut:vi.fn(async (_a: string, _d: string, run: (s: App["request"]) => Promise<unknown>) => run(vi.fn(async () => ({})) as never)),
            act:vi.fn(async <T>(run: () => Promise<T>, opts?: {place?: HTMLElement; current?: () => boolean}) => {
                try { return await run(); }
                catch (err) {
                    if (opts?.current && !opts.current()) return undefined;
                    if (opts?.place) opts.place.textContent = "ERR:" + String((err as Error).message);
                    return undefined;
                }
            }) as Host["act"],
            confirm:vi.fn(async () => true),
            reload:vi.fn(async () => undefined),
            say:vi.fn(),
            wrong:vi.fn((place: HTMLElement, text: string) => { place.textContent = text; }),
            show:vi.fn(),
            select:vi.fn(),
            explain:vi.fn(),
            ...overrides,
        } as unknown as Host;
    }

    it("P4D-9, P4D-10, P4D-11, P4D-12: tracks:false skips auto-search, closed MR lookup stays quiet, elsewhere redraws without session, and mid-flight record ID adoption keeps lock", async () => {
        // P4D-9: tracks:false does NOT auto-search
        const req9 = vi.fn(async () => ({issues:[],complete:true}));
        const v9 = issuesView(makeHost({request:req9}));
        v9.update({
            limit:3,revision:1,kinds:[],watches:[{id:"w1",connection:"c1",query:"q",everySeconds:300,enabled:false,autoStart:false}],
            connections:[{id:"c1",name:"GitHub",kind:"github",baseUrl:"https://github.com",token:true,tracks:false}],
            records:[],mapping:{solutionField:"s",cycleField:"c",runtime:"claude",environment:"local",profile:"default",solutions:[]},
        } as unknown as IntegrationState);
        expect(req9).not.toHaveBeenCalledWith("integrationIssues",expect.anything());

        // P4D-10: closing in-flight MR lookup passes current:() => merges.get(r.id) === box
        let rejectMr!: (e: unknown) => void;
        const reported: unknown[] = [];
        const host10 = makeHost({
            request:vi.fn((action: string) => {
                if (action === "integrationMergeRequests") return new Promise((_,rej) => { rejectMr = rej; });
                return Promise.resolve({issues:[],complete:true});
            }),
            act:(async (run,opts) => {
                try { return await run(); }
                catch (e) { if (!opts?.current || opts.current()) reported.push(e); return undefined; }
            }) as Host["act"],
        });
        const v10 = issuesView(host10);
        document.body.append(v10.element as unknown as Node);
        v10.update({
            limit:3,revision:1,kinds:[],watches:[],connections:[],
            records:[{id:"r1",connection:"c1",key:"K-1",state:"started",main:"running",at:1,checkouts:[{checkout:"ch1",repository:"repo1"}]}],
            mapping:{solutionField:"s",cycleField:"c",runtime:"claude",environment:"local",profile:"default",solutions:[]},
        } as unknown as IntegrationState);
        const mrBtn = inPage(v10.element).all.find(e => e.tag === "button" && e.textContent === "병합 요청")!;
        click(mrBtn);
        await vi.waitFor(() => expect(rejectMr).toBeTypeOf("function"));
        // Close MR box while request is in flight, then reject -> zero reported errors!
        click(mrBtn);
        rejectMr(new RequestError("offline","offline",undefined,{kind:"outside"}));
        await new Promise(r => setTimeout(r,10));
        expect(reported).toEqual([]);

        // P4D-11: elsewhere without session updates shown.elsewhere and redraws immediately
        const v11 = issuesView(makeHost({
            request:vi.fn(async (action: string) => action === "integrationIssues"
                ? {issues:[{key:"E-1",title:"Issue",status:"Open",url:"https://x",fields:{},decision:{state:"ready",explanation:[]}}],complete:true} : {}),
            change:vi.fn(async () => ({value:{id:"rec1",elsewhere:{}},told:true})),
        }));
        document.body.append(v11.element as unknown as Node);
        v11.update({
            limit:3,revision:1,kinds:[],watches:[{id:"w1",connection:"c1",query:"q",everySeconds:300,enabled:false,autoStart:false}],
            connections:[{id:"c1",name:"Jira",kind:"jira-cloud",baseUrl:"https://x",token:true,tracks:true}],
            records:[],mapping:{solutionField:"s",cycleField:"c",runtime:"claude",environment:"local",profile:"default",solutions:[]},
        } as unknown as IntegrationState);
        await vi.waitFor(() => expect(inPage(v11.element).all.some(e => e.tag === "button" && e.textContent === "시작")).toBe(true));
        click(inPage(v11.element).all.find(e => e.tag === "button" && e.textContent === "시작")!);
        await vi.waitFor(() => expect(v11.element.textContent).toContain("홈에서 시작한 작업이 진행 중입니다."));

        // P4D-12: mid-flight record arrival migrates busy lock & problems cleanly onto r.id
        let rejectStart!: (e: unknown) => void;
        const baseState: IntegrationState = {
            limit:3,revision:1,kinds:[],watches:[{id:"w1",connection:"c1",query:"q",everySeconds:300,enabled:false,autoStart:false}],
            connections:[{id:"c1",name:"Jira",kind:"jira-cloud",baseUrl:"https://x",token:true,tracks:true}],
            records:[],mapping:{solutionField:"s",cycleField:"c",runtime:"claude",environment:"local",profile:"default",solutions:[]},
        } as unknown as IntegrationState;
        const v12 = issuesView(makeHost({
            request:vi.fn(async (action: string) => action === "integrationIssues"
                ? {issues:[{key:"M-1",title:"Adopt",status:"Open",url:"https://x",fields:{},decision:{state:"ready",explanation:[]}}],complete:true} : {}),
            change:vi.fn(() => new Promise((_,rej) => { rejectStart = rej; })),
        }));
        document.body.append(v12.element as unknown as Node);
        v12.update(baseState);
        await vi.waitFor(() => expect(inPage(v12.element).all.some(e => e.tag === "button" && e.textContent === "시작")).toBe(true));
        click(inPage(v12.element).all.find(e => e.tag === "button" && e.textContent === "시작")!);
        await vi.waitFor(() => expect(rejectStart).toBeTypeOf("function"));
        // Record arrives mid-flight under id "rec-m1":
        v12.update({...baseState,records:[{id:"rec-m1",connection:"c1",key:"M-1",state:"waiting",at:1,text:"대기"}] as never});
        const retryBtn = inPage(v12.element).all.find(e => e.tag === "button" && e.textContent === "다시 확인")!;
        expect(retryBtn.getAttribute("aria-busy")).toBe("true");
        // Now reject -> inline error appears inside the adopted row and busy clears!
        rejectStart(new Error("boom"));
        await vi.waitFor(() => expect(v12.element.textContent).toContain("ERR:boom"));
        expect(inPage(v12.element).all.find(e => e.tag === "button" && e.textContent === "다시 확인")!.getAttribute("aria-busy")).not.toBe("true");

        // P4D-12 edge case: problems.has("rec-m2") already populated (empty container from prior render) before mid-flight adopt!
        let rejectStart2!: (e: unknown) => void;
        const v12b = issuesView(makeHost({
            request:vi.fn(async (action: string) => action === "integrationIssues"
                ? {issues:[{key:"M-2",title:"Adopt2",status:"Open",url:"https://x",fields:{},decision:{state:"ready",explanation:[]}}],complete:true} : {}),
            change:vi.fn(() => new Promise((_,rej) => { rejectStart2 = rej; })),
        }));
        document.body.append(v12b.element as unknown as Node);
        // First render rec-m2 so problems.set("rec-m2", emptyDiv) exists, then remove rec-m2 so M-2 renders under "c1 M-2":
        v12b.update({...baseState,records:[{id:"rec-m2",connection:"c1",key:"M-2",state:"waiting",at:1,text:"대기"}] as never});
        v12b.update(baseState);
        await vi.waitFor(() => expect(inPage(v12b.element).all.some(e => e.tag === "button" && e.textContent === "시작")).toBe(true));
        click(inPage(v12b.element).all.find(e => e.tag === "button" && e.textContent === "시작")!);
        await vi.waitFor(() => expect(rejectStart2).toBeTypeOf("function"));
        v12b.update({...baseState,records:[{id:"rec-m2",connection:"c1",key:"M-2",state:"waiting",at:2,text:"대기"}] as never});
        rejectStart2(new Error("boom2"));
        await vi.waitFor(() => expect(v12b.element.textContent).toContain("ERR:boom2"));
    });

    it("P4D-13 & P4D-14: partial connection save disables service select immediately; deferred mapping redraw preserves error notices", async () => {
        // P4D-13: integrationConnectionSave succeeds (returns id), integrationTokenSet fails -> serviceControl disabled immediately!
        const host13 = makeHost({
            carryOut:vi.fn(async (_a: string, _d: string, run: (s: App["request"]) => Promise<unknown>) => run(async (action: string) => {
                if (action === "integrationConnectionSave") return {id:"conn-new",baseUrl:"https://a.example",place:"p"};
                if (action === "integrationTokenSet") throw new RequestError("invalid","bad token",{field:"baseUrl"},{kind:"input"});
                return {};
            })),
        });
        const v13 = connectionsView(host13);
        document.body.append(v13.element as unknown as Node);
        click(inPage(v13.element).all.find(e => e.tag === "button" && e.textContent === "연결 추가")!);
        const secretInput = inPage(v13.element).all.find(e => e.dataset.key === "secret") as StandInElement & {value: string};
        secretInput.value = "tok-1";
        secretInput.dispatchEvent(new Event("input"));
        click(inPage(v13.element).all.find(e => e.tag === "button" && e.textContent === "저장")!);
        const serviceSel = inPage(v13.element).all.find(e => e.dataset.key === "service") as StandInElement & {disabled: boolean};
        await vi.waitFor(() => expect(serviceSel.disabled).toBe(true));

        // P4D-14: mappingView preserves save/preview problem notices across deferred repository redraws, while takeOver ("되돌리기") clears them!
        let resolveRepos!: (v: unknown) => void;
        const host14 = makeHost({
            request:vi.fn((action: string) => {
                if (action === "integrationRepositories") return new Promise(r => { resolveRepos = r; });
                return Promise.resolve({});
            }),
        });
        const v14 = mappingView(host14);
        document.body.append(v14.element as unknown as Node);
        v14.update({
            limit:3,revision:1,kinds:[],watches:[],connections:[],records:[],
            mapping:{solutionField:"fixVersions",cycleField:"labels",runtime:"claude",environment:"local",profile:"",solutions:[{id:"sol1",name:"S",match:["A"],project:"p1",repositories:[]}]},
        } as unknown as IntegrationState);
        await vi.waitFor(() => expect(resolveRepos).toBeTypeOf("function"));
        // Click save -> unfinished() puts error into problem:
        click(inPage(v14.element).all.find(e => e.dataset.key === "save-mapping")!);
        expect(v14.element.textContent).toContain("필드 이름과 기본 프로필을 입력하세요.");
        // Now deferred integrationRepositories resolves -> triggers drawLater() -> error notice MUST stay!
        resolveRepos({repositories:[{id:"r1",name:"Repo"}],fork:true});
        await new Promise(r => setTimeout(r,20));
        expect(v14.element.textContent).toContain("필드 이름과 기본 프로필을 입력하세요.");
        // Clicking "되돌리기" calls takeOver() -> clears error notice!
        click(inPage(v14.element).all.find(e => e.dataset.key === "undo-mapping")!);
        expect(v14.element.textContent).not.toContain("필드 이름과 기본 프로필을 입력하세요.");
    });
});

describe("Wave P4-D: system, environments, repositories, plugins regressions", () => {
    it("P4D-15 & P4D-16: system panel passes shown:onScreen to app.change and aborts replaceServer polling on hide/dispose", async () => {
        const shownChecks: Array<() => boolean> = [];
        const signals: Array<AbortSignal | undefined> = [];
        let stateCalls = 0;
        const app = {
            request:vi.fn(async (action: string, _params?: unknown, signal?: AbortSignal) => {
                if (action === "systemState") {
                    stateCalls++;
                    signals.push(signal);
                    if (stateCalls === 1) return {id:"srv1",release:"1.0",startedAt:1,now:100,pid:1,node:"24",system:"win",owner:{state:"absent"},sessions:[],ended:0,login:"off"};
                    return new Promise((_,rej) => { signal?.addEventListener("abort",() => rej(new Error("aborted"))); });
                }
                return {};
            }),
            change:vi.fn(async (c: {shown?: () => boolean; run: (s: App["request"]) => Promise<unknown>}) => {
                if (c.shown) shownChecks.push(c.shown);
                return {value:await c.run(app.request),told:false};
            }),
            onEvents:() => () => undefined,failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        const panel = mountSystem(root as unknown as HTMLElement,app,{});
        panel.setVisible(true);
        await vi.waitFor(() => expect(stateCalls).toBe(1));

        // P4D-15 + Pass 14 #19: setLogin passes shown:onScreen -> stays true when browser tab hides while on panel, and becomes false on panel navigation away (even if tab later hides)!
        const loginBox = root.all.find(e => e.tag === "input" && (e as unknown as {type?: string}).type === "checkbox") as StandInElement & {checked: boolean};
        loginBox.checked = true;
        loginBox.dispatchEvent(new Event("change"));
        await vi.waitFor(() => expect(shownChecks.length).toBe(1));
        expect(shownChecks[0]()).toBe(true);
        // Browser tab hides while on system panel -> inFront stays true!
        (document as unknown as {hidden: boolean}).hidden = true;
        panel.setVisible(false);
        expect(shownChecks[0]()).toBe(true);
        (document as unknown as {hidden: boolean}).hidden = false;
        panel.setVisible(true);
        // Navigate away while tab is visible -> inFront becomes false, and stays false if tab hides!
        panel.setVisible(false);
        expect(shownChecks[0]()).toBe(false);
        (document as unknown as {hidden: boolean}).hidden = true;
        expect(shownChecks[0]()).toBe(false);
        (document as unknown as {hidden: boolean}).hidden = false;
        panel.setVisible(true);

        // P4D-16: restart starts polling systemState with AbortSignal -> hiding panel aborts it immediately!
        const restartBtn = root.all.find(e => e.tag === "button" && e.textContent === "다시 시작")!;
        click(restartBtn);
        await vi.waitFor(() => expect(stateCalls).toBe(2));
        const pollSignal = signals.at(-1)!;
        expect(pollSignal.aborted).toBe(false);
        panel.setVisible(false);
        expect(pollSignal.aborted).toBe(true);
        panel.dispose();
    });

    it("P4D-17, P4D-20, P4D-21: environments renders failed/unconfirmed leftover notices, isolates prepare requestId per target, and passes shown/of on stop & start", async () => {
        const prepareIds: Record<string,string[]> = {};
        const changeCalls: Array<{about?: string; of?: unknown; shown?: () => boolean}> = [];
        let failPrepare = true;
        let containerState: Record<string,unknown> = {state:"none"};
        let emitEnv: ((events: unknown[], gap: boolean) => void) | undefined;
        const reqSpy = vi.fn(async (action: string, params: Record<string,unknown> = {}) => {
            if (action === "projectList") return {projects:[
                {id:"p1",name:"P1",loose:false,checkouts:[{id:"c1",path:"/p1"}]},
                {id:"p2",name:"P2",loose:false,checkouts:[{id:"c2",path:"/p2"}]},
            ]};
            if (action === "environmentList") return {environments:[{id:"docker",title:"Docker",prepares:true}],profiles:["default"],standard:{environment:"docker",profile:"default"},effective:{environment:"docker",profile:"default"}};
            if (action === "environmentState") return {container:containerState,operation:null,mise:null,newSocket:false,socketAlways:false,sessions:[]};
            if (action === "environmentReview") return {container:{id:"cnt-1",state:"running"},sessions:[]};
            if (action === "environmentStop") return {};
            if (action === "environmentLeft") return {containers:[{
                name:"left-1",path:"/gone",profile:"default",container:{state:"running"},sessions:[],
                operation:{id:"op1",action:"stop",phase:"stop",state:"failed",code:"container",message:"docker error"},
            }]};
            if (action === "environmentPrepare") {
                const p = String(params.project);
                (prepareIds[p] ??= []).push(String(params.requestId));
                if (failPrepare) throw new RequestError("unconfirmed","unconfirmed",undefined,{kind:"unsure"});
                return {};
            }
            return {};
        });
        const app = {
            request:reqSpy,
            change:vi.fn(async (c: {about?: string; of?: unknown; shown?: () => boolean; run: (s: App["request"]) => Promise<unknown>}) => {
                changeCalls.push({about:c.about,of:c.of,shown:c.shown});
                return {value:await c.run(app.request),told:false};
            }),
            onEvents:(types: string[], cb: (events: unknown[], gap: boolean) => void) => {
                if (types.includes("environment.changed")) emitEnv = cb;
                return () => undefined;
            },
            failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        const panel = mountEnvironments(root as unknown as HTMLElement,app,{project:"p1"});
        panel.setVisible(true);
        // P4D-17: leftover failed operation notice is rendered!
        await vi.waitFor(() => expect(root.textContent).toContain("지난 중지 작업을 끝내지 못했습니다"),{timeout:1500});
        expect(root.textContent).toContain("docker error");
        // Wait for p1 lists + state to finish loading so target() consistently includes profile:"default":
        await vi.waitFor(() => expect(app.request).toHaveBeenCalledWith("environmentState",expect.objectContaining({project:"p1",profile:"default"}),expect.anything()),{timeout:1500});

        // P4D-20: prepare p1 fails unconfirmed -> switch to p2 and prepare -> switch back to p1 -> reuses p1's exact requestId!
        const prepBtn = root.all.find(e => e.dataset.key === "prepare")!;
        click(prepBtn);
        await vi.waitFor(() => expect(prepareIds.p1?.length).toBe(1),{timeout:1500});
        await vi.waitFor(() => expect(prepBtn.getAttribute("aria-busy")).toBeNull(),{timeout:1500});
        panel.setScope?.({project:"p2"});
        await vi.waitFor(() => expect(app.request).toHaveBeenCalledWith("environmentState",expect.objectContaining({project:"p2"}),expect.anything()),{timeout:1500});
        click(prepBtn);
        await vi.waitFor(() => expect(prepareIds.p2?.length).toBe(1),{timeout:1500});
        await vi.waitFor(() => expect(prepBtn.getAttribute("aria-busy")).toBeNull(),{timeout:1500});
        expect(prepareIds.p2[0]).not.toBe(prepareIds.p1[0]);
        failPrepare = false;
        const p1StateCallsBefore = reqSpy.mock.calls.filter(c => c[0] === "environmentState" && (c[1] as {project?: string})?.project === "p1").length;
        panel.setScope?.({project:"p1"});
        await vi.waitFor(() => expect(reqSpy.mock.calls.filter(c => c[0] === "environmentState" && (c[1] as {project?: string})?.project === "p1").length).toBeGreaterThan(p1StateCallsBefore),{timeout:1500});
        await vi.waitFor(() => expect(prepBtn.hidden).toBe(false),{timeout:1500});
        click(prepBtn);
        await vi.waitFor(() => expect(prepareIds.p1.length).toBe(2),{timeout:1500});
        expect(prepareIds.p1[1]).toBe(prepareIds.p1[0]);

        // P4D-21: trigger environmentStop -> verify of matches target and shown() respects visibility, document.hidden, and target scope!
        containerState = {id:"cnt-1",state:"running",kept:false,socket:false};
        emitEnv?.([{type:"environment.changed",project:"p1"}],false);
        const stopBtn = root.all.find(e => e.dataset.key === "stop")!;
        await vi.waitFor(() => expect(stopBtn.hidden).toBe(false),{timeout:1500});
        const beforeStopChanges = changeCalls.length;
        click(stopBtn);
        await vi.waitFor(() => expect(inPage(document.body).all.some(e => e.tag === "dialog" && (e as unknown as {open: boolean}).open)).toBe(true),{timeout:1500});
        const stopDlg = inPage(document.body).all.find(e => e.tag === "dialog" && (e as unknown as {open: boolean}).open)!;
        const stopForm = stopDlg.all.find(e => e.tag === "form") as StandInElement & {requestSubmit(): void};
        stopForm.requestSubmit();
        await vi.waitFor(() => expect(reqSpy).toHaveBeenCalledWith("environmentStop",expect.objectContaining({project:"p1",checkout:"c1",profile:"default"})),{timeout:1500});
        const stopChange = changeCalls.slice(beforeStopChanges).find(c => c.about?.includes("컨테이너"))!;
        expect(stopChange.of).toEqual({project:"p1",checkout:"c1",profile:"default"});
        expect(stopChange.shown?.()).toBe(true);
        // Also verify start()'s shown() and stop's shown() honor panel visibility, real browser tab hide (inFront), and scope switch (updated Pass 16 env #1):
        const prepChange = changeCalls[beforeStopChanges - 1]!;
        // Staying on panel while browser tab hides keeps shown() === true:
        (document as unknown as {hidden: boolean}).hidden = true;
        panel.setVisible(false);
        expect(stopChange.shown?.()).toBe(true);
        expect(prepChange.shown?.()).toBe(true);
        (document as unknown as {hidden: boolean}).hidden = false;
        panel.setVisible(true);
        // Leaving panel while browser tab is visible sets inFront = false, even if tab later hides:
        panel.setVisible(false);
        expect(stopChange.shown?.()).toBe(false);
        expect(prepChange.shown?.()).toBe(false);
        (document as unknown as {hidden: boolean}).hidden = true;
        expect(stopChange.shown?.()).toBe(false);
        expect(prepChange.shown?.()).toBe(false);
        (document as unknown as {hidden: boolean}).hidden = false;
        panel.setVisible(true);
        panel.setScope?.({project:"p2"});
        expect(stopChange.shown?.()).toBe(false);
        expect(prepChange.shown?.()).toBe(false);
        panel.dispose();
    });

    it("P4D-20 (repositories): preserves unconfirmed requestId per (action, target) across different repositories", async () => {
        const addIds: Record<string,string[]> = {};
        let failFirst = true;
        const app = {
            request:vi.fn(async (action: string, params: Record<string,unknown> = {}) => {
                if (action === "repositoryProviders") return {providers:[]};
                if (action === "repositoryList") return {folders:[],repositories:[],others:[]};
                if (action === "repositoryAdd") {
                    const u = String(params.url);
                    (addIds[u] ??= []).push(String(params.requestId));
                    if (failFirst) { failFirst = false; throw new RequestError("unconfirmed","unconfirmed",undefined,{kind:"unsure"}); }
                    return {name:"repo"};
                }
                return {};
            }),
            change:async ({run}: {run: (s: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:() => () => undefined,failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        const panel = mountRepositories(root as unknown as HTMLElement,app,{project:"p1"});
        panel.setVisible(true);
        await vi.waitFor(() => expect(root.all.some(e => e.tag === "button" && e.textContent === "원격 저장소 추가")).toBe(true),{timeout:1500});
        const openAdd = () => root.all.find(e => e.tag === "button" && e.textContent === "원격 저장소 추가")!;
        const submitUrl = (u: string) => {
            const inp = root.all.find(e => e.tag === "input" && (e as unknown as {placeholder?: string}).placeholder?.includes("https://")) as StandInElement & {value: string};
            inp.value = u;
            inp.dispatchEvent(new Event("input"));
            const f = inp.closest("form") as StandInElement & {requestSubmit(): void};
            f.requestSubmit();
        };
        click(openAdd());
        submitUrl("https://git.example/a.git");
        await vi.waitFor(() => expect(addIds["https://git.example/a.git"]?.length).toBe(1),{timeout:1500});
        await vi.waitFor(() => expect(openAdd().getAttribute("aria-disabled")).toBeNull(),{timeout:1500});
        // Add B succeeds:
        submitUrl("https://git.example/b.git");
        await vi.waitFor(() => expect(addIds["https://git.example/b.git"]?.length).toBe(1),{timeout:1500});
        await vi.waitFor(() => expect(openAdd().getAttribute("aria-disabled")).toBeNull(),{timeout:1500});
        // Retry A -> still reuses A's exact unconfirmed requestId!
        click(openAdd());
        submitUrl("https://git.example/a.git");
        await vi.waitFor(() => expect(addIds["https://git.example/a.git"]?.length).toBe(2),{timeout:1500});
        expect(addIds["https://git.example/a.git"][1]).toBe(addIds["https://git.example/a.git"][0]);
        panel.dispose();
    });

    it("P4D-22 & P4D-23: plugins prunes gone projects from wanted and preserves badInput across same-card actions with in-place busy sync", async () => {
        let projects = [{id:"p1",name:"Proj 1"}];
        let enabledState = true;
        let resolveEnable!: (next: PluginList) => void;
        const makeList = (enabled = enabledState): PluginList => ({
            projects,shipped:[],builtin:[],
            plugins:[
                {
                    id:"new-p",name:"NewPlugin",state:"review",source:{type:"folder",path:"/new"},follow:true,projects:[],
                    omitted:[],doubtful:[],versions:[],settings:[],
                    waiting:{revision:"rev1",version:"1.0",approved:false,permissions:[],provides:[],domains:[],servers:[{name:"s",runs:"cmd"}],skills:[],views:[],automations:[],needs:[],added:{main:false,provides:[],permissions:[],domains:[]}},
                } as unknown as Plugin,
                {
                    id:"run-p",name:"RunPlugin",state:enabled ? "running" : "disabled",active:"rev2",source:{type:"folder",path:"/run"},follow:true,projects:"all",
                    omitted:[],doubtful:[],versions:[{revision:"rev2",version:"1.0",at:1,ran:true,approved:true,permissions:[],provides:[],domains:[],servers:[],skills:[],views:[],automations:[],needs:[]}],
                    settings:[{key:"port",title:"포트",type:"number",value:8080}],
                } as unknown as Plugin,
            ],
        });
        let emitChange: ((list: unknown[], gap: boolean) => void) | undefined;
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "pluginList") return makeList(enabledState);
                if (action === "pluginEnable") return new Promise<PluginList>(r => { resolveEnable = r; });
                return makeList(enabledState);
            }),
            change:async ({run}: {run: (s: App["request"]) => Promise<unknown>}) => ({value:await run(app.request),told:false}),
            onEvents:(_t: string[], cb: (list: unknown[], gap: boolean) => void) => { emitChange = cb; return () => undefined; },
            failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),
        } as unknown as App;
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        const panel = mountPlugins(root as unknown as HTMLElement,app,{project:"p1"});
        panel.setVisible(true);
        await vi.waitFor(() => expect(root.all.some(e => e.dataset.id === "new-p")).toBe(true),{timeout:1500});

        // P4D-22: select p1 for new-p -> approve is enabled; then p1 is archived/removed -> approve is re-blocked!
        const newCard1 = root.all.find(e => e.dataset.id === "new-p")!;
        const approve1 = newCard1.all.find(e => e.dataset.acts?.startsWith("approve/"))!;
        expect(approve1.getAttribute("aria-disabled")).toBeNull();
        projects = [];
        emitChange?.([{type:"project.changed"}],false);
        await vi.waitFor(() => {
            const c = root.all.find(e => e.dataset.id === "new-p")!;
            expect(c.all.find(e => e.dataset.acts?.startsWith("approve/"))!.getAttribute("aria-disabled")).toBe("true");
        },{timeout:1500});

        // P4D-23: set badInput=true on run-p's port number input, click same-card "끄기" -> exact portInput DOM node survives while switch button gets aria-busy="true", then updates immediately to "켜기" on completion without freezing the card!
        const runCard = root.all.find(e => e.dataset.id === "run-p")!;
        const portInput = runCard.all.find(e => e.tag === "input" && (e as unknown as {type?: string}).type === "number") as StandInElement & {validity: {badInput: boolean}};
        portInput.validity.badInput = true;
        const switchBtn = runCard.all.find(e => e.dataset.acts === "switch")!;
        click(switchBtn);
        await vi.waitFor(() => expect(resolveEnable).toBeTypeOf("function"),{timeout:1500});
        // Exact badInput input node is preserved inside the rebuilt card and busy is shown immediately!
        const busyCard = root.all.find(e => e.dataset.id === "run-p")!;
        expect(busyCard.all.find(e => e.tag === "input" && (e as unknown as {type?: string}).type === "number")).toBe(portInput);
        expect(portInput.validity.badInput).toBe(true);
        expect(busyCard.all.find(e => e.dataset.acts === "switch")!.getAttribute("aria-busy")).toBe("true");

        // Resolve pluginEnable with disabled state -> card updates immediately to "켜기" while exact badInput portInput stays intact!
        enabledState = false;
        resolveEnable(makeList(false));
        await vi.waitFor(() => expect(root.all.find(e => e.dataset.id === "run-p")!.all.find(e => e.dataset.acts === "switch")!.textContent).toBe("켜기"),{timeout:1500});
        const doneCard = root.all.find(e => e.dataset.id === "run-p")!;
        expect(doneCard.all.find(e => e.dataset.acts === "switch")!.getAttribute("aria-busy")).not.toBe("true");
        expect(doneCard.all.find(e => e.tag === "input" && (e as unknown as {type?: string}).type === "number")).toBe(portInput);
        expect(portInput.validity.badInput).toBe(true);
        panel.dispose();
    });
});
