// What a page says about work in another project than the one that the user looks at, and where closing leads.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import type { Project, Session, View } from "../../web/app/store.js";
import { standInPage, StandInElement } from "./helpers/page-elements.js";

vi.mock("../../web/terminal/pool",() => ({terminalFor:vi.fn(),forget:vi.fn()}));
import { mount, mountNotices } from "../../web/inbox/panel.js";
import { createLooked } from "../../web/app/looked.js";
import { setPage } from "../../web/app/page.js";
import { sessionMenu } from "../../web/sessions/menu.js";
import { lookAt } from "../task/adapters/sessions.js";

const session = (id: string, more: Partial<Session> = {}) => ({id,project:"shop",source:"ccc",title:id,label:id,state:"running",mode:"pty",origin:"user",refs:{runtime:"claude"},...more}) as Session;
const project = (id: string): Project => ({id,name:id,archived:false,checkouts:[{id:id + "-1",path:"/" + id,state:"ready"}]});
let kept: Map<string,string>;
beforeEach(() => {
    standInPage();
    kept = new Map();
    vi.stubGlobal("window",Object.assign(new EventTarget(),{setTimeout,clearTimeout}));
    vi.stubGlobal("localStorage",{getItem:(key: string) => kept.get(key) ?? null,setItem:(key: string, value: string) => { kept.set(key,value); }});
});
afterEach(() => { vi.unstubAllGlobals(); });

it("marks a project in which something ended while the user was elsewhere, until they have been there", () => {
    let view: View = {project:"blog"}, sessions: Session[] = [];
    const projects = [project("shop"),project("blog")], store = {view:() => view,projects:() => projects,sessions:(id: string) => sessions.filter(s => s.project === id)}, looked = createLooked(store);
    const news = (own = looked) => { own.look(); return own.news([projects[0]]); };
    sessions = [session("a",{activity:{state:"working",since:1}})];
    expect(news()).toBeUndefined();
    sessions = [session("a",{activity:{state:"ready",since:5}})];
    expect(news()).toBe("ready");
    // Its result goes to the agent that started it, and what is closed is over for the user.
    sessions = [session("b",{activity:{state:"ready",since:5},origin:"agent"}),session("c",{activity:{state:"ready",since:5},closed:6})];
    expect(news()).toBeUndefined();
    sessions = [session("a",{activity:{state:"ready",since:5}}),session("d",{activity:{state:"failed",since:6}})];
    expect(news()).toBe("failed");
    view = {project:"shop"};
    expect(news()).toBeUndefined();
    view = {project:"blog"};
    // Also after the page was loaded again.
    expect([news(),news(createLooked(store))]).toEqual([undefined,undefined]);
    sessions = [session("a",{activity:{state:"ready",since:9}})];
    expect(news()).toBe("ready");
});

it("lists what waits and what ended when the user asks for the notices of before", async () => {
    const rows = [session("asks",{activity:{state:"waiting",since:1}}),session("over",{activity:{state:"ready",since:1}}),session("busy",{activity:{state:"working",since:1}})];
    const app = {request:async (action: string) => action === "inboxList" ? {notices:[]} : action === "projectList" ? {projects:[]} : action === "dashboardQuery" ? {rows} : {},onEvents:() => () => undefined,failed:vi.fn()} as unknown as App;
    const root = new StandInElement("section"), panel = mountNotices(root as unknown as HTMLElement,app);
    panel.setVisible(true);
    await panel.ready;
    const shown = () => rows.map(s => s.id).filter(id => root.all.some(e => e.className === "inbox-text" && e.textContent === id));
    await vi.waitFor(() => { expect(shown()).toEqual(["asks"]); });
    panel.setScope!({list:true});
    await vi.waitFor(() => { expect(shown()).toEqual(["asks","over"]); });
    panel.dispose();
    // It is the first thing that the user opens there.
    const other = new StandInElement("section"), first = mount(other as unknown as HTMLElement,app,{list:true});
    first.setVisible(true);
    await vi.waitFor(() => { expect(other.textContent).toContain("over"); });
    first.dispose();
});

it("leads back to where the user came from when a session is closed, and never to some other conversation of the project", async () => {
    const all = [session("main"),session("thread",{state:"exited",exitCode:1})], own = [project("shop")];
    async function closing(before: View | undefined) {
        const went: unknown[] = [], store = {project:(id?: string) => own.find(p => p.id === id),session:(_p?: string, id?: string) => all.find(s => s.id === id),sessions:() => all,rows:() => ({active:all.map(session => ({session})),archived:[]}),
            view:() => ({project:"shop",session:"thread"}),before:() => before,show:(to: unknown) => { went.push(to); },loadSessions:async () => undefined};
        setPage({store,terminal:{},connection:{}} as never);
        const app = {confirm:async () => true,failed:vi.fn(),change:async ({run}: {run(send: unknown): unknown}) => ({value:await run(async () => ({})),told:false}),select:(to: unknown) => { went.push(to); }} as unknown as App;
        void sessionMenu(app,all[1]).find(i => i.data?.action === "close")!.run!();
        await vi.waitFor(() => { expect(went).toHaveLength(1); });
        return went[0];
    }
    expect(await closing(undefined)).toEqual({project:"shop"});
    expect(await closing({project:"shop"})).toEqual({project:"shop"});
    expect(await closing({page:"home"})).toEqual({page:"home"});
    expect(await closing({project:"shop",session:"main"})).toEqual({project:"shop",session:"main"});
    expect(await closing({project:"shop",session:"gone"})).toEqual({project:"shop"});
});

it("keeps the tasks of a conversation with the session in which it goes on", async () => {
    const sessions = {list:async () => ({sessions:[session("closed",{state:"exited",goesOnIn:"next"}),session("next"),session("restarted",{restored:"next"})]})};
    const seen = await lookAt({sessions} as never,"shop");
    expect([seen.now("closed"),seen.now("other")]).toEqual(["restarted","other"]);
});
