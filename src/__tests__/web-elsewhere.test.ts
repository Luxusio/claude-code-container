import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import { createElsewhere } from "../../web/sessions/elsewhere.js";
import { inPage, standInPage, type StandInElement } from "./helpers/page-elements.js";

// The list of conversations in folders that are no project, and what a click on one asks the server for.
const talk = (id: string, title: string | undefined, more = {}) => ({id,at:1,title,runtime:"codex",environment:"local",profile:"default",...more});
const folder = (path: string, ...talks: object[]) => ({path,talks});
let answer: unknown, sent: [string,Record<string,unknown>][], selected: object[], failed: unknown[], app: App;
beforeEach(() => {
    standInPage();
    [sent,selected,failed] = [[],[],[]];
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
    const list = createElsewhere(app,() => undefined);
    await list.read();
    const rows = () => list.rows(query) as unknown as StandInElement[];
    // A conversation stands in a row with its button.
    const parts = () => rows().flatMap(r => r.dataset.key || !r.children.some(c => (c as StandInElement).dataset?.key) ? [r] : [...r.children] as StandInElement[]);
    return {rows,button:(key: string) => inPage(parts().find(r => r.dataset.key === key)!).press(),keys:() => parts().map(r => r.dataset.key).filter(k => !k?.startsWith("a:")),press:(key: string) => inPage(parts().find(r => r.dataset.key === key)!).press()};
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

it("keeps archived conversations apart, and archives or restores one with its button", async () => {
    answer = {folders:[folder("/w/b",talk("t","일"),talk("old","옛 일",{archived:true})),folder("/w/c",talk("older","더 옛 일",{archived:true,at:0}))],unplaced:0,incomplete:false};
    const {keys,press,button} = await shown();
    press("o:/w/b");
    expect(keys()).toEqual([undefined,"o:/w/b","t:t","o:archived"]);
    press("o:archived");
    expect(keys().slice(3)).toEqual(["o:archived","t:old","t:older"]);
    button("a:t");
    await vi.waitFor(() => { expect(sent).toHaveLength(1); },5000);
    await new Promise(done => setTimeout(done,20));
    button("a:old");
    await vi.waitFor(() => { expect(sent).toHaveLength(2); },5000);
    const of = {runtime:"codex",environment:"local",profile:"default"};
    expect([sent,failed]).toEqual([[["conversationArchive",{...of,conversation:"t",archived:true}],["conversationArchive",{...of,conversation:"old",archived:false}]],[]]);
});

it("makes no project for a conversation that only its app opens", async () => {
    answer = {folders:[folder("/w/b",talk("t","일",{runtime:"antigravity",app:true}))],unplaced:0,incomplete:false};
    const {press} = await shown(), asked = vi.fn(async () => true);
    Object.assign(app,{confirm:asked});
    press("o:/w/b");
    press("t:t");
    await vi.waitFor(() => { expect(asked).toHaveBeenCalledOnce(); },5000);
    expect([sent,failed]).toEqual([[],[]]);
});

it("says that something is missing instead of showing nothing", async () => {
    answer = new Error("offline");
    const [heading] = (await shown()).rows();
    expect(heading.textContent).toContain("일부 못 읽음");
    answer = {folders:[],unplaced:0,incomplete:false};
    expect((await shown()).rows()).toEqual([]);
});
