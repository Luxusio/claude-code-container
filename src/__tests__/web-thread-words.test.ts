import { afterEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import { groups, isAsked, lineOf, talksHere, wordOf, type ShownThread } from "../../web/threads/model.js";
import { createProjectTalk } from "../../web/threads/view.js";
import { senderOf } from "../../web/talk/wrapped.js";
import { standInPage, StandInElement } from "./helpers/page-elements.js";

afterEach(() => { vi.unstubAllGlobals(); });
const thread = (more: Partial<ShownThread>): ShownThread => ({id:"t",title:"x",tool:"claude",at:1,state:"resting",runs:false,...more});
it("says the same about a thread that is open elsewhere in its head and in the list", () => {
    const there = thread({open:true,words:{answer:"끝"}}), here = thread({id:"h",open:true,runs:true}), free = thread({id:"f"});
    expect([there,here,free].map(wordOf)).toEqual(["다른 곳에서 열림","이어갈 수 있음","이어갈 수 있음"]);
    expect(groups([there,here,free]).map(g => [g.state,g.threads.map(t => t.id)])).toEqual([["resting",["h","f"]],["elsewhere",["t"]]]);
    expect(lineOf(there)).toBe("마지막 답: 끝");
});
it("takes words for Antigravity only while no terminal has its conversation", () => {
    const of = (more: Partial<ShownThread>) => { const t = thread({tool:"antigravity",...more}); return [isAsked(t),talksHere(t)]; };
    expect([of({}),of({runs:true,asked:true}),of({runs:true})]).toEqual([[true,true],[true,true],[false,false]]);
});

async function projectPage(threads: ShownThread[]) {
    standInPage();
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("window",Object.assign(new EventTarget(),{setTimeout,clearTimeout}));
    const create = document.createElement.bind(document);
    Object.assign(document,{activeElement:null,removeEventListener() {},createElement:(tag: string) => Object.assign(create(tag),{toggleAttribute() {}})});
    const project = {id:"p",name:"p",checkouts:[{id:"c",path:"/p",state:"ready"}]}, answer = {threads,turns:1,stopped:false,most:3,decisions:[]}, select = vi.fn();
    let changed: (events: object[]) => void = () => undefined;
    setPage({store:{on:() => () => undefined,projects:() => [project],project:() => project,session:() => undefined,sessions:() => [],rows:() => ({active:[],archived:[]}),options:() => ({defaultTool:"claude",missing:[]})}} as never);
    const app = {select,failed:vi.fn(),onEvents:(_types: string[],react: typeof changed) => { changed = react; return () => undefined; },
        request:async (action: string) => action === "threadRead" ? structuredClone(answer) : {entries:[],more:false,readable:true}} as unknown as App;
    const view = createProjectTalk(app,() => document.createElement("div")), root = view.root as unknown as StandInElement;
    view.show(project as never,false); view.setVisible(true);
    const row = await vi.waitFor(() => { const found = root.all.find(e => e.dataset.thread === "t" && e.className.includes("thread-main-button")); expect(found).toBeDefined(); return found!; });
    return {root,row,select,view,answer,read:() => { changed([{type:"thread.changed",project:"p"}]); }};
}
it("opens the terminal in which Antigravity runs", async () => {
    const {row,select,view} = await projectPage([thread({tool:"antigravity",runs:true,session:"s"})]);
    row.press();
    expect(select).toHaveBeenCalledWith({project:"p",session:"s"});
    view.dispose();
});
it("keeps a thread on screen that another window archived while the user was writing in it", async () => {
    const {root,row,view,answer,read} = await projectPage([thread({talk:{runtime:"claude",environment:"local",profile:"default",checkout:"c"}})]);
    row.press();
    const open = root.querySelector(".thread-open")!, field = open.querySelector("textarea")! as StandInElement & {value: string; oninput(event: object): void}, box = open.querySelector(".talk-compose")!;
    field.value = "반쯤 쓴 글"; field.oninput({target:field});
    answer.threads = []; read();
    await vi.waitFor(() => { expect(open.textContent).toContain("닫혔거나 보관되었습니다"); });
    expect([open.hidden,box.hidden,field.value]).toEqual([false,false,"반쯤 쓴 글"]);
    view.dispose();
});
it("says only what the wrapper of a message proves", () => {
    expect(senderOf({who:"coordinator"},true)).toBe("총괄 대화의 메시지");
    expect(senderOf({who:"coordinator",quoted:true},true)).toBe("총괄 대화의 앞선 메시지");
    expect(senderOf({who:"검색"},false)).toBe("‘검색’의 메시지 · 확인 안 됨");
    expect(senderOf({who:"uds:\\\\.\\pipe\\x"},true)).toBe("다른 대화의 메시지");
    expect(senderOf({who:"a1",agent:true},true)).toBe("하위 에이전트 ‘a1’의 보고");
});
