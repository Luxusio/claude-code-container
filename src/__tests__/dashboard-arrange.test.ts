import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectArrangement } from "../../web/dashboard/arrangement.js";
import { adopt, buildGraph, checkLayout, fromDock, layoutGraph, movePanel, node, panelsOf, parseCode, removePanel, toDock, type EdgeKind, type GraphSession, type LayoutNode } from "../dashboard/domain/index.js";

const known = {widgets:[]};
const valid = (root: LayoutNode) => expect(checkLayout({schemaVersion:1,id:"l",root},known)).toEqual([]);

it("moving panels keeps every panel once and drops empty groups", () => {
    const start: LayoutNode = {split:"row",sizes:[3,1],children:[{tabs:["session","editor"],active:"editor"},{tabs:["git"]}]};
    const below = movePanel(start,"git",[0],"below");
    expect(below).toMatchObject({split:"column",children:[{tabs:["session","editor"]},{tabs:["git"]}]});
    expect(movePanel(start,"editor",[1],"center")).toMatchObject({children:[{tabs:["session"],active:"session"},{tabs:["git","editor"]}]});
    expect(movePanel({tabs:["one"]},"one",[],"left")).toEqual({tabs:["one"]});
    expect(removePanel({tabs:["one"]},"one")).toEqual({tabs:["one"]});
    const noted: LayoutNode = {split:"row",children:[{tabs:["session"],note:"mine"},{tabs:["git"]}]};
    for (const side of ["left","right","above","below","center"] as const) expect(movePanel(noted,"session",[0],side)).toBe(noted);
    let root = start, seed = 3; const random = (n: number) => (seed = seed * 48271 % 2147483647) % n;
    for (let i = 0; i < 300; i++) {
        const paths: number[][] = [], walk = (n: LayoutNode, p: number[]) => { if ("tabs" in n) paths.push(p); else (n as {children: LayoutNode[]}).children.forEach((c,k) => walk(c,[...p,k])); };
        walk(root,[]);
        root = movePanel(root,["session","editor","git","terminal"][random(4)],paths[random(paths.length)],(["center","left","right","above","below"] as const)[random(5)]);
        valid(root);
        expect(new Set(panelsOf(root)).size).toBe(panelsOf(root).length);
    }
    expect(panelsOf(root).sort()).toEqual(["editor","git","session","terminal"]);
});

it("screen -> document -> screen gives the same arrangement and keeps what the screen does not know", () => {
    const titles = new Map([["session","세션"],["git","Git"],["terminal","터미널"]]);
    const saved: LayoutNode = {split:"row",note:"mine",sizes:[3,1],children:[{split:"column",sizes:[2,1],children:[{tabs:["session"],pinned:true},{tabs:["terminal"]}]},{tabs:["git","acme.board"],active:"git"}]};
    const dock = toDock(saved,titles,1200,800)!;
    expect(dock.grid).toMatchObject({orientation:"HORIZONTAL",root:{type:"branch",data:[{type:"branch",size:900,data:[{type:"leaf",size:533},{size:267}]},{type:"leaf",size:300,data:{views:["git"]}}]}});
    const again = adopt(saved,fromDock(dock)!,id => titles.has(id));
    expect(again).toMatchObject({note:"mine",children:[{children:[{tabs:["session"],pinned:true},{tabs:["terminal"]}]},{tabs:["git","acme.board"]}]});
    valid(again);
    expect(toDock(again,titles,1200,800)).toEqual(dock);
    expect(toDock({split:"column",children:[{tabs:["git"]},{tabs:["session"]}]},titles,100,100)!.grid.orientation).toBe("VERTICAL");
    expect(toDock({tabs:["acme.board"]},titles,100,100)).toBeUndefined();
});

it("the code view refuses text that would lose something", () => {
    expect(parseCode('{"a":{"x":1},"b":{"x":2},"c":"\\"a\\": {"}')).toHaveProperty("doc");
    expect(parseCode('{"a":1,\n "a":2}')).toMatchObject({problem:{message:"같은 항목이 두 번 있습니다: a"}});
    expect(parseCode('{\n// note\n"a":1}')).toMatchObject({problem:{message:expect.stringContaining("주석")}});
    for (const n of ["12345678901234567890","0.1234567890123456789","1e400","1" + "0".repeat(500)]) expect(parseCode(`{"a":[${n}]}`),n).toMatchObject({problem:{message:expect.stringContaining("숫자")}});
    for (const n of ["9007199254740991","-1.50","15e-1","0.1","1e21","0","-0.0","1E+3","100"]) expect(parseCode(`{"a":[${n},"12345678901234567890"]}`),n).toHaveProperty("doc");
    expect(parseCode('{"a":1,}')).toMatchObject({problem:{message:expect.stringMatching(/JSON 형식/)}});
});

it("200 sessions in five projects are laid out without overlap on a few screens", () => {
    const list: GraphSession[] = Array.from({length:200},(_,i) => ({id:"s" + i,project:"p" + i % 5,title:"Claude",runtime:"claude",state:i % 3 ? "exited" : "running",completed:false,external:false,
        ...(i >= 25 ? {parent:"s" + (i % 5 + 5 * (Math.floor(i / 5) % Math.max(1,Math.floor(i / 15))))} : {}),peers:i % 10 ? [] : ["s" + (i + 5) % 200],checkouts:["c" + i % 5]}));
    const graph = buildGraph(list,Array.from({length:5},(_,i) => ({id:"c" + i,project:"p" + i,name:"app",path:"/" + i})));
    const view = (kinds: EdgeKind[], more = {}) => layoutGraph(graph,{kinds:new Set(kinds),hideEnded:false,search:"",projects:new Map(),...more});
    const all = view(["created","talks","uses"]);
    expect(all.nodes).toHaveLength(205);
    for (const [i,a] of all.nodes.entries()) for (const b of all.nodes.slice(i + 1)) expect(Math.abs(a.x - b.x) >= node.width || Math.abs(a.y - b.y) >= node.height).toBe(true);
    expect(all.nodes.every(n => n.x >= 0 && n.y >= 0 && n.x + node.width <= all.width && n.y + node.height <= all.height)).toBe(true);
    expect(all.height).toBeLessThan(6000);
    const running = view(["created"],{hideEnded:true});
    expect(running.nodes.filter(n => !n.faint)).toHaveLength(67);
    expect(running.hidden).toBe(133);
    expect(running.edges.every(e => e.kind === "created")).toBe(true);
    const loop = buildGraph([{...list[0],id:"a",parent:"b"},{...list[0],id:"b",parent:"a"}],[]);
    expect(layoutGraph(loop,{kinds:new Set(["created"]),hideEnded:false,search:"",projects:new Map()}).nodes).toHaveLength(2);
});

/** The server and the dock are stand-ins. The module between them is the real one. */
function arranged() {
    const titles = new Map([["session","세션"],["git","Git"]]), layout = (first: number): LayoutNode => ({split:"row",sizes:[first,1 - first],children:[{tabs:["session"]},{tabs:["git"]}]});
    const item = {id:"default",revision:1,doc:{schemaVersion:1 as const,id:"default",root:layout(.5)}}, asked: string[] = [], said: string[] = [];
    let screen = toDock(item.doc.root,titles,1000,800)!, listing = 0, down = false, notify: (events: object[], gap: boolean) => void = () => {};
    const app = {
        async request(action: string, p: any) {
            if (action === "dashboardList") { if (listing) await new Promise(next => setTimeout(next,listing)); if (down) throw new Error("offline"); return {items:[structuredClone(item)],selected:"default"}; }
            const refused = p.base !== item.revision;
            asked.push(refused ? "refused" : "saved");
            if (refused) throw Object.assign(new Error("x"),{code:"changed"});
            item.doc = structuredClone(p.doc);
            return {revision:++item.revision};
        },
        onEvents(_types: string[], handle: typeof notify) { notify = handle; return () => {}; },
        say(text: string) { said.push(text); },
    };
    const link = connectArrangement(app as never,{titles:() => titles,state:() => screen,size:() => ({width:1000,height:800}),apply(state) { screen = state; }});
    return {link,item,asked,said,layout,
        slow(ms: number) { listing = ms; }, offline(value: boolean) { down = value; },
        drag(first: number) { screen = toDock(layout(first),titles,1000,800)!; link.changed(); },
        first: () => (item.doc.root as {sizes: number[]}).sizes[0], shown: () => Math.round(((fromDock(screen) as {sizes: number[]}).sizes[0]) * 10) / 10,
        /** Another window saves. */
        other(first: number) { item.doc.root = layout(first); item.revision++; },
        renamed(title: string) { Object.assign(item.doc,{title}); item.revision++; }};
}
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal("window",globalThis); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("after a conflict during a drag the arrangement is still saved", async () => {
    const a = arranged();
    await a.link.load();
    a.drag(.6); await vi.advanceTimersByTimeAsync(700);
    a.slow(300); a.other(.3); a.drag(.7); await vi.advanceTimersByTimeAsync(700);
    a.drag(.8); // while the other arrangement is being read
    await vi.advanceTimersByTimeAsync(2000);
    expect([a.asked.slice(0,2),a.shown(),a.first()]).toEqual([["saved","refused"],.3,.3]);
    expect(a.said).toEqual(["다른 창에서 화면 배치를 먼저 바꿔서 그 배치를 불러왔습니다."]);
    a.drag(.4); await vi.advanceTimersByTimeAsync(2000);
    expect([a.asked.at(-1),a.first()]).toEqual(["saved",.4]);
});

it("a drag is kept when the other window changed only the name", async () => {
    const a = arranged();
    await a.link.load();
    a.renamed("작업"); a.drag(.3); await vi.advanceTimersByTimeAsync(2000);
    expect([a.asked,a.shown(),a.first(),a.said]).toEqual([["refused","saved"],.3,.3,[]]);
    expect(a.item.doc).toHaveProperty("title","작업");
});

it("a server that is away during a conflict or at the start does not end the saving", async () => {
    const a = arranged();
    a.offline(true); await expect(a.link.load()).rejects.toThrow();
    a.item.doc.root = a.layout(.2);
    a.offline(false); a.drag(.6); await vi.advanceTimersByTimeAsync(700);
    // Nobody had seen the saved arrangement, so it is shown instead of being replaced.
    expect([a.asked,a.shown(),a.said.length]).toEqual([[],.2,1]);
    a.other(.3); a.offline(true); a.drag(.7); await vi.advanceTimersByTimeAsync(700);
    expect(a.said.at(-1)).toContain("다음에 배치를 바꿀 때");
    a.offline(false); a.drag(.8); await vi.advanceTimersByTimeAsync(700);
    a.drag(.9); await vi.advanceTimersByTimeAsync(700);
    expect([a.asked,a.first()]).toEqual([["refused","refused","saved"],.9]);
});
