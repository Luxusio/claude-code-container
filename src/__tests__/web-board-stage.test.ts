import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { mountStage } from "../../web/boards/stage.js";
import { standInPage, StandInElement } from "./helpers/page-elements.js";

beforeEach(standInPage);
afterEach(() => { vi.unstubAllGlobals(); });
const rest = () => new Promise(done => setTimeout(done));

it("shows that it reads the issues again for as long as the service takes",async () => {
    const asked: ((list: object) => void)[] = [], root = new StandInElement("section");
    const answers: Record<string,object> = {integrationState:{connections:[{id:"c",name:"Jira",token:true,tracks:true}],watches:[]},inboxList:{notices:[]},projectList:{projects:[]},boardProgress:{progress:{}}};
    const request = async (action: string) => action === "boardIssues" ? new Promise(done => asked.push(done)) : answers[action];
    const app = {request,onEvents:() => () => undefined,open:vi.fn(),failed:vi.fn()} as unknown as App;
    const panel = mountStage(root as unknown as HTMLElement,app,{settings:{connection:"c",query:"mine"}} as never,{projects:[],automations:[]} as never,{covers:vi.fn(),home:undefined});
    panel.setVisible(true);
    await rest();
    const list = {connection:"c",more:false,issues:[{key:"AB-1",title:"One",status:"open",url:""}]};
    asked[0](list);
    await panel.ready;
    const options = root.all.find(e => e.getAttribute("aria-label") === "목록 메뉴")!, menu = (options as unknown as {popoverTargetElement: StandInElement}).popoverTargetElement;
    vi.stubGlobal("requestAnimationFrame",vi.fn());
    menu.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"open"}));
    menu.all.find(e => e.tag === "button" && e.textContent.includes("새로 읽기"))!.press();
    await rest();
    expect([asked.length,options.getAttribute("aria-busy")]).toEqual([2,"true"]);
    asked[1](list);
    await rest();
    expect(options.getAttribute("aria-busy")).toBeNull();
    panel.dispose();
});

it("finds an issue whose title has the letters of a syllable apart, as text from a Mac often has",async () => {
    const root = new StandInElement("section"), titles = ["가게 문".normalize("NFD"),"창고"];
    const answers: Record<string,object> = {integrationState:{connections:[{id:"c",name:"Jira",token:true,tracks:true}],watches:[]},inboxList:{notices:[]},projectList:{projects:[]},boardProgress:{progress:[]},
        boardIssues:{connection:"c",more:false,issues:titles.map((title,i) => ({key:"AB-" + i,title,status:"open",url:""}))}};
    const app = {request:async (action: string) => answers[action],onEvents:() => () => undefined,open:vi.fn(),failed:vi.fn()} as unknown as App;
    const panel = mountStage(root as unknown as HTMLElement,app,{settings:{connection:"c",query:"mine"}} as never,{projects:[],automations:[]} as never,{covers:vi.fn(),home:undefined});
    panel.setVisible(true);
    await panel.ready;
    await rest();
    const field = root.all.find(e => e.tag === "input")! as unknown as {value: string; oninput(event: object): void};
    field.value = "가게";
    vi.stubGlobal("HTMLElement",StandInElement);
    field.oninput({target:field});
    expect(titles.map(title => root.textContent.includes(title))).toEqual([true,false]);
    panel.dispose();
});
