import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import { createElsewhere } from "../../web/sessions/elsewhere.js";
import { inPage, standInPage, type StandInElement } from "./helpers/page-elements.js";

// The list of conversations in folders that are no project, and what a click on one asks the server for.
const talk = (id: string, title: string | undefined, more = {}) => ({id,at:1,title,runtime:"codex",environment:"local",profile:"default",...more});
const folder = (path: string, ...talks: object[]) => ({path,talks});
let answer: unknown, sent: [string,Record<string,unknown>][], selected: object[], failed: unknown[], changed: ReturnType<typeof vi.fn>, app: App;
beforeEach(() => {
    standInPage();
    [sent,selected,failed,changed] = [[],[],[],vi.fn()];
    const send = async (action: string, params: Record<string,unknown> = {}) => {
        if (action === "conversationElsewhere") { if (answer instanceof Error) throw answer; return answer; }
        sent.push([action,params]);
        if (action === "projectOpen") return {id:"p",name:"b",checkouts:[{id:"c",path:params.path,state:"ready"}]};
        return {id:"s",project:"p"};
    };
    app = {request:send,failed:(e: unknown) => failed.push(e),select:(s: object) => selected.push(s),change:async ({run}: {run(s: typeof send): unknown}) => ({value:await run(send),told:false})} as unknown as App;
    setPage({store:{load:async () => undefined,loadSessions:async () => undefined,add() {},sessions:() => []},connection:{request:send,reachable:async () => true},terminal:{client:"me"}} as never);
});
afterEach(() => { vi.unstubAllGlobals(); });
async function shown(query = "") {
    const list = createElsewhere(app,changed);
    await list.read();
    const rows = () => list.rows(query) as unknown as StandInElement[];
    return {rows,keys:() => rows().map(r => r.dataset.key),press:(key: string) => inPage(rows().find(r => r.dataset.key === key)!).press()};
}

it("lists the newest folders, opens one at a time, and all when the user asks", async () => {
    answer = {folders:[1,2,3,4,5,6,7].map(n => folder("C:\\w\\f" + n,talk("t" + n,"일 " + n))),unplaced:0,incomplete:false};
    const {keys,press} = await shown();
    expect(keys()).toEqual([undefined,...[1,2,3,4,5].map(n => "o:C:\\w\\f" + n),"o:"]);
    press("o:C:\\w\\f2");
    expect(keys().slice(2,4)).toEqual(["o:C:\\w\\f2","t:t2"]);
    press("o:");
    expect(keys()).toHaveLength(10);
});

it("finds a conversation by its title or its folder", async () => {
    answer = {folders:[folder("/w/shop",talk("a","결제 오류"),talk("b",undefined)),folder("/w/other",talk("c","문서"))],unplaced:0,incomplete:false};
    expect((await shown("결제")).keys()).toEqual([undefined,"o:/w/shop","t:a"]);
    expect((await shown("shop")).keys()).toEqual([undefined,"o:/w/shop","t:a","t:b"]);
    expect((await shown("없음")).keys()).toEqual([]);
});

it("makes the folder a project and goes on with exactly that conversation there", async () => {
    answer = {folders:[folder("/w/b",talk("t","일",{environment:"docker",profile:"work"}))],unplaced:0,incomplete:false};
    const {press} = await shown();
    press("o:/w/b");
    press("t:t");
    await vi.waitFor(() => { expect(failed).toEqual([]); expect(selected).toHaveLength(2); },5000);
    expect(sent[0]).toEqual(["projectOpen",{path:"/w/b"}]);
    expect(sent[1]).toEqual(["sessionStart",expect.objectContaining({project:"p",checkout:"c",runtime:"codex",environment:"docker",profile:"work",conversation:"t"})]);
    expect([selected.at(-1),failed]).toEqual([{project:"p",session:"s"},[]]);
});

it("says that something is missing instead of showing nothing", async () => {
    answer = new Error("offline");
    const [heading] = (await shown()).rows();
    expect(heading.textContent).toContain("일부 못 읽음");
    answer = {folders:[],unplaced:0,incomplete:false};
    expect((await shown()).rows()).toEqual([]);
});
