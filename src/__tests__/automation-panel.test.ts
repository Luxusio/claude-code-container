import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { mount } from "../../web/automation/panel.js";
import { StandInElement, standInPage } from "./helpers/page-elements.js";

beforeEach(() => {
    standInPage();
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
