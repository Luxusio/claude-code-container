import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = () => new Promise(done => setTimeout(done,20));

beforeEach(() => {
    standInPage();
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("window",new EventTarget());
});
afterEach(() => {
    vi.doUnmock("../../web/boards/form.js");
    vi.resetModules();
    vi.unstubAllGlobals();
});

it("reports lazy chunk load failure via app.failed without unhandledRejection in boards/source.edit and home/tiles (Step 4 C#9)", async () => {
    vi.resetModules();
    vi.doMock("../../web/boards/form.js",() => { throw new Error("Failed to fetch dynamically imported module"); });
    const unhandled = vi.fn();
    process.on("unhandledRejection",unhandled);
    try {
        const failed = vi.fn();
        const homeDoc = {schemaVersion:1,id:"one",title:"홈",columns:12,widgets:[],home:{order:["issues"],hidden:[]}};
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "dashboardList") return {items:[{id:"one",revision:1,builtin:false,doc:homeDoc}],selected:"one"};
                if (action === "dashboardCatalog") return {widgets:[],automations:[],projects:[]};
                if (action === "appletList") return {applets:[]};
                return {connections:[],locked:[],watches:[]};
            }),
            change:vi.fn(),
            failed,
            say:vi.fn(),
            open:vi.fn(),
            select:vi.fn(),
            confirm:vi.fn(async () => true),
            onEvents:() => () => undefined,
        } as unknown as App;
        let homeState: {id?: string; title?: string; elsewhere: string[]} = {elsewhere:[]};
        const {setPage} = await import("../../web/app/page.js");
        setPage({
            app,
            store:{home:() => homeState,setHome:(next: typeof homeState) => { homeState = next; }},
            connection:{reachable:async () => true,onChange:() => () => undefined},
        } as never);

        // 1) web/boards/source.ts edit() catches chunk failure and calls app.failed.
        const {createIssues} = await import("../../web/boards/source.js");
        const problem = new StandInElement("div") as unknown as HTMLElement;
        const board = createIssues(app,{id:"w",type:"ccc.issues",rect:[0,0,6,4],settings:{}},{widgets:[],automations:[],projects:[]} as never,problem,() => undefined,"home-1");
        await board.edit();
        await settle();
        expect(failed).toHaveBeenCalledTimes(1);
        board.stop();

        // 2) web/home/tiles.ts invite "목록 만들기" catches chunk failure and calls app.failed.
        failed.mockClear();
        const {mount} = await import("../../web/home/tiles.js");
        const root = new StandInElement("div");
        const panel = mount(root as unknown as HTMLElement,app,{});
        panel.setVisible(true);
        await vi.waitFor(() => expect(root.querySelectorAll("button").some(b => b.dataset.key === "make-board")).toBe(true));
        const makeBtn = root.querySelectorAll("button").find(b => b.dataset.key === "make-board")!;
        makeBtn.press();
        await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
        panel.dispose();
        await settle();
        expect(unhandled).not.toHaveBeenCalled();
    } finally {
        process.off("unhandledRejection",unhandled);
    }
});
