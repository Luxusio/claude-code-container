import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { mount } from "../../web/automation/panel.js";
import { StandInElement, standInPage } from "./helpers/page-elements.js";

beforeEach(() => {
    standInPage();
    Object.assign(document,{removeEventListener:() => undefined});
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
});
afterEach(() => { vi.unstubAllGlobals(); });

it("gives a new automation the only project, also to a user who is faster than the first reading", async () => {
    let known!: () => void;
    const projects = new Promise<object>(done => { known = () => done({projects:[{id:"p",name:"가게",checkouts:[]}]}); });
    const answers: Record<string,unknown> = {projectList:projects,automationCatalog:{operations:[],triggers:[],events:[],codeError:null},automationList:{rules:[]},pluginAutomations:{automations:[]},
        automationChoices:{checkouts:[],repositories:[],profiles:[]},environmentList:{effective:{environment:"local",profile:"default"}},accountList:{accounts:[],profiles:[]},pageOptions:{},integrationState:{connections:[],mapping:{solutions:[]}}};
    const app = {request:async (action: string) => answers[action] ?? {},onEvents:() => () => undefined,failed:(error: unknown) => { throw error; }} as unknown as App;
    const root = new StandInElement("div");
    mount(root as never,app,{create:true} as never).setVisible(true);
    const empty = () => root.querySelectorAll("button").find(b => b.textContent.includes("빈 자동화로 직접 만들기"));
    await vi.waitFor(() => expect(empty()).toBeDefined());
    empty()!.press();
    known();
    await vi.waitFor(() => expect(root.textContent).toContain("언제"));
    expect(root.textContent).toContain("가게");
    expect(root.textContent).not.toContain("모든 프로젝트");
});

it("preserves cached ground tool and connection counts when loadGround fails transiently on refresh", async () => {
    let failGround = false;
    let onEvent: (() => void) | undefined;
    const answers: Record<string,unknown> = {
        projectList:{projects:[{id:"p",name:"가게",checkouts:[]}]},
        automationCatalog:{operations:[],triggers:[{id:"issue.assigned",title:"이슈",settings:[],output:{}},{id:"slack/message",title:"Slack",settings:[],output:{}}],events:[],codeError:null},
        automationList:{rules:[]},
        pluginAutomations:{automations:[]},
        automationChoices:{checkouts:[],repositories:[],profiles:[]},
        environmentList:{effective:{environment:"local",profile:"default"}},
        accountList:{accounts:[],profiles:[]},
    };
    const setupCalls: Record<string,unknown>[] = [];
    const app = {
        request:async (action: string) => {
            if (action === "pageOptions") {
                if (failGround) throw new Error("offline");
                return {defaultTool:"codex"};
            }
            if (action === "integrationState") {
                if (failGround) throw new Error("offline");
                return {connections:[],mapping:{solutions:[]}};
            }
            return answers[action] ?? {};
        },
        change:async ({run}: {run: (send: (action: string, params?: Record<string,unknown>) => Promise<unknown>) => Promise<unknown>}) => ({
            value:await run(async (action,params) => {
                if (action === "automationSetup") { setupCalls.push(params ?? {}); return {session:"s1"}; }
                return {};
            }),
            told:false,
        }),
        onEvents:(types: string[], cb: () => void) => { if (types.includes("automation.rules")) onEvent = cb; return () => undefined; },
        failed:vi.fn(),
        confirm:async () => true,
        open:vi.fn(),
    } as unknown as App;
    const root = new StandInElement("div");
    const panel = mount(root as never,app,{create:true} as never);
    panel.setVisible(true);
    // Initial load: connections=0 -> Jira example shows "연결 필요".
    await vi.waitFor(() => expect(root.textContent).toContain("연결 필요"));
    // Trigger refresh where both pageOptions and integrationState transiently fail.
    failGround = true;
    onEvent?.();
    await new Promise(r => setTimeout(r,400));
    // Cached ground.connections === 0 MUST stay (not reset to undefined, which would hide "연결 필요"),
    // and setup MUST keep defaultTool="codex" (not reset to "claude").
    expect(root.textContent).toContain("연결 필요");
    const ask = root.querySelector("textarea") as unknown as StandInElement & {value: string; oninput?: (e: Event) => void};
    ask.value = "매일 정리";
    ask.oninput?.({target:ask} as unknown as Event);
    const makeBtn = root.querySelectorAll("button").find(b => b.getAttribute("type") === "submit" || b.textContent === "만들기" || b.textContent === "다음");
    if (makeBtn) makeBtn.press();
    else (root.querySelector("form") as unknown as {onsubmit?: (e: Event) => void})?.onsubmit?.(new Event("submit"));
    await vi.waitFor(() => expect(setupCalls.length).toBeGreaterThan(0));
    expect(setupCalls[0]?.runtime).toBe("codex");
    panel.dispose();
});
