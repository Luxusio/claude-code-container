import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RequestError } from "../../web/app/contract.js";
import { explain } from "../../web/app/errors.js";
import { connectArrangement } from "../../web/dashboard/arrangement.js";
import { chosenSizes, sameStructure, adopt, buildGraph, checkLayout, fromDock, frontPanel, groupOf, layoutGraph, movePanel, node, panelsOf, parseCode, around, removePanel, toDock, type EdgeKind, type GraphSession, type LayoutNode } from "../dashboard/domain/index.js";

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
    let root: LayoutNode = start, seed = 3; const random = (n: number) => (seed = seed * 48271 % 2147483647) % n;
    for (let i = 0; i < 300; i++) {
        const paths: number[][] = [], walk = (n: LayoutNode, p: number[]) => { if ("tabs" in n) paths.push(p); else (n as {children: LayoutNode[]}).children.forEach((c,k) => walk(c,[...p,k])); };
        walk(root,[]);
        root = movePanel(root,["session","editor","git","terminal"][random(4)],paths[random(paths.length)],(["center","left","right","above","below"] as const)[random(5)]);
        valid(root);
        expect(new Set(panelsOf(root)).size).toBe(panelsOf(root).length);
    }
    expect(panelsOf(root).sort()).toEqual(["editor","git","session","terminal"]);
});

it("a panel opens beside another one by its name, takes the given share and comes to the front", () => {
    const start: LayoutNode = {split:"row",sizes:[.8,.2],children:[{split:"column",sizes:[.75,.25],children:[{tabs:["session"],note:"mine"},{tabs:["terminal"]}]},{tabs:["git","files"],active:"git"}]};
    expect([groupOf(start,"session"),groupOf(start,"files"),groupOf(start,"none"),groupOf({tabs:["session"]},"session")]).toEqual([[0,0],[1],undefined,[]]);
    expect(movePanel({tabs:["session"]},"git",[],"right",.4)).toEqual({split:"row",sizes:[.6,.4],children:[{tabs:["session"]},{tabs:["git"]}]});
    expect(movePanel({tabs:["session"]},"git",[],"left",.4)).toEqual({split:"row",sizes:[.4,.6],children:[{tabs:["git"]},{tabs:["session"]}]});
    expect(frontPanel(start,"files")).toEqual({...start,children:[(start as {children: LayoutNode[]}).children[0],{tabs:["git","files"],active:"files"}]});
    for (const id of ["session","git","none"]) expect(frontPanel(start,id)).toEqual(start);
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

/** Structure with sizes in tenths, so that rounding does not count. */
const form = (n: LayoutNode): string => "tabs" in n ? (n.tabs as string[]).join("+") : n.split + "(" + (n.children as LayoutNode[]).map((c,i) => { const sizes = (n.sizes ?? (n.children as LayoutNode[]).map(() => 1)) as number[]; return Math.round(sizes[i] / sizes.reduce((a,b) => a + b,0) * 10) + ":" + form(c); }).join(",") + ")";

it("a panel of an extension that is off keeps its own group beside its neighbours", () => {
    const all = new Map(["session","git","terminal","acme/board"].map(id => [id,id])), titles = new Map([...all].filter(([id]) => id !== "acme/board")), on = (id: string) => titles.has(id);
    const saved: LayoutNode = {split:"row",sizes:[.62,.38],children:[{split:"column",sizes:[.5,.5],children:[{tabs:["session"]},{tabs:["acme/board"],note:"mine"}]},{tabs:["git"]}]};
    const shown = (root: LayoutNode) => fromDock(toDock(root,titles,1000,800)!)!, kept = adopt(saved,shown(saved),on);
    expect(kept).toMatchObject({split:"row",sizes:[.62,.38],children:[{split:"column",sizes:[.5,.5],children:[{tabs:["session"]},{tabs:["acme/board"],note:"mine"}]},{tabs:["git"]}]}); valid(kept);
    // The user goes on working without it: the neighbour is wider and somewhere else.
    expect(form(adopt(saved,{split:"row",sizes:[.2,.8],children:[{tabs:["git"]},{tabs:["session"]}]},on))).toBe("row(2:git,8:column(5:session,5:acme/board))");
    expect(form(adopt(saved,{split:"column",sizes:[.5,.5],children:[{tabs:["session"]},{tabs:["git"]}]},on))).toBe("column(3:session,5:acme/board,3:git)");
    // Its neighbour was closed, or was in the same group.
    expect(form(adopt(saved,{tabs:["git"]},on))).toBe("row(6:acme/board,4:git)");
    const together: LayoutNode = {split:"row",children:[{tabs:["session"]},{split:"column",children:[{tabs:["terminal"]},{tabs:["git","acme/board"],active:"acme/board"}]}]};
    expect(form(adopt(together,{split:"row",sizes:[1,1],children:[{tabs:["session"]},{tabs:["terminal"]}]},on))).toBe("row(5:session,5:column(5:terminal,5:acme/board))"); valid(adopt(together,{tabs:["session"]},on));
});

it("saving while extensions are off changes neither the screen nor what comes back with them", () => {
    let seed = 11; const random = (n: number) => (seed = seed * 48271 % 2147483647) % n, ids = ["session","git","terminal","a/1","a/2","b/1"], all = new Map(ids.map(id => [id,id])), titles = new Map([...all].filter(([id]) => !id.includes("/")));
    let root: LayoutNode = {tabs:["session"]};
    for (const id of ids.slice(1)) root = {split:"row",sizes:[2,1],children:[root,{tabs:[id]}]};
    for (let i = 0; i < 400; i++) {
        const paths: number[][] = [], walk = (n: LayoutNode, p: number[]) => { if ("tabs" in n) paths.push(p); else (n as {children: LayoutNode[]}).children.forEach((c,k) => walk(c,[...p,k])); }; walk(root,[]);
        root = movePanel(root,ids[random(6)],paths[random(paths.length)],(["center","left","right","above","below"] as const)[random(5)]);
        const saved = fromDock(toDock(root,all,3000,3000)!)!, screen = fromDock(toDock(saved,titles,3000,3000)!)!, next = adopt(saved,screen,id => titles.has(id));
        valid(next); expect(panelsOf(next).sort()).toEqual([...ids].sort());
        const groups = (n: LayoutNode) => form(n).replace(/\d+:/g,""); expect(groups(fromDock(toDock(next,titles,3000,3000)!)!),groups(saved)).toBe(groups(screen));
        const twice = adopt(next,screen,id => titles.has(id)); expect(groups(twice),groups(saved)).toBe(groups(next));
    }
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

it("shows of one session who started it, what it started and whom it talks to, but not who only shares its folder", () => {
    const make = (id: string, more: Partial<GraphSession> = {}): GraphSession => ({id,project:"p",title:id,runtime:"claude",state:"running",completed:false,external:false,peers:[],checkouts:["c"],...more});
    const graph = buildGraph([make("root"),make("child",{parent:"root"}),make("grandchild",{parent:"child"}),make("friend",{project:"q",peers:["child"],checkouts:["d"]}),
        make("stranger"),make("ended",{state:"exited",checkouts:["e"]})],[...["c","d","e"].map(id => ({id,project:"p",name:id,path:"/" + id}))]);
    const ids = (session: string) => around(graph,session).sessions.map(s => s.id);
    for (const one of ["root","child","grandchild","friend"]) expect(ids(one)).toEqual(["root","child","grandchild","friend"]);
    expect(ids("stranger")).toEqual(["stranger"]);
    expect(ids("nobody")).toEqual([]);
    expect(around(graph,"root").checkouts.map(c => c.id)).toEqual(["c","d"]);
    // The session itself is there also after its end.
    const view = {kinds:new Set<EdgeKind>(["created"]),hideEnded:true,search:"",projects:new Map<string,string>()};
    expect(layoutGraph(around(graph,"ended"),view).nodes).toHaveLength(0);
    expect(layoutGraph(around(graph,"ended"),{...view,own:"ended"}).nodes.map(n => n.id)).toEqual(["ended"]);
});

/** The server and the dock are stand-ins. The module between them is the real one. */
function arranged() {
    const titles = new Map([["session","세션"],["git","Git"],["acme/board","판"]]), off = new Set<string>(), layout = (first: number): LayoutNode => ({split:"row",sizes:[first,1 - first],children:[{tabs:["session"]},{tabs:["git"]}]});
    const item = {id:"default",revision:1,doc:{schemaVersion:1 as const,id:"default",root:layout(.5)}}, asked: string[] = [], said: string[] = [];
    let screen = toDock(item.doc.root,titles,1000,800)!, listing = 0, down = false, cut = false, refusal: RequestError | undefined, notify: (events: object[], gap: boolean) => void = () => {};
    const app = {
        async change({run}: any) { return {value:await run((action: string, p: any) => this.request(action,p)),told:false}; },
        async request(action: string, p: any) {
            if (action === "dashboardList") { if (listing) await new Promise(next => setTimeout(next,listing)); if (down) throw new RequestError("offline","x",undefined,{kind:"outside"}); return {items:[structuredClone(item)],selected:"default"}; }
            if (cut) throw new RequestError("offline","x",undefined,{kind:"outside"});
            if (refusal) throw refusal;
            const refused = p.base !== item.revision;
            asked.push(refused ? "refused" : "saved");
            if (refused) throw Object.assign(new Error("x"),{code:"changed"});
            item.doc = structuredClone(p.doc);
            return {revision:++item.revision};
        },
        onEvents(_types: string[], handle: typeof notify) { notify = handle; return () => {}; },
        say(text: string) { said.push(text); },
        failed(error: unknown, {about}: {about?: string} = {}) {
            const {title,text} = explain(error,about)!;
            said.push(title + ": " + text);
        },
    };
    const link = connectArrangement(app as never,{titles:() => new Map([...titles].filter(([id]) => !off.has(id))),state:() => fromDock(screen),apply(root) { screen = toDock(root,new Map([...titles].filter(([id]) => !off.has(id))),1000,800)!; }});
    return {link,item,asked,said,layout,off,panels:() => panelsOf(fromDock(screen)!),saved:() => panelsOf(item.doc.root),
        screen(root: LayoutNode) { screen = toDock(root,titles,1000,800)!; },
        refuse(error: RequestError) { refusal = error; },
        slow(ms: number) { listing = ms; }, offline(value: boolean) { down = value; },
        cut() { down = cut = true; },
        back() { down = cut = false; notify([],true); },
        drag(first: number) { screen = toDock(layout(first),titles,1000,800)!; link.changed(); },
        first: () => (item.doc.root as {sizes: number[]}).sizes[0], shown: () => Math.round(((fromDock(screen) as {sizes: number[]}).sizes[0]) * 10) / 10,
        /** Another window saves. */
        other(first: number) { item.doc.root = layout(first); item.revision++; },
        renamed(title: string) { Object.assign(item.doc,{title}); item.revision++; }};
}
const page = new EventTarget();
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal("window",Object.assign(globalThis,{addEventListener:page.addEventListener.bind(page),removeEventListener:page.removeEventListener.bind(page)})); });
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
    expect(a.said).toHaveLength(1);
    a.offline(false); a.drag(.8); await vi.advanceTimersByTimeAsync(700);
    a.drag(.9); await vi.advanceTimersByTimeAsync(700);
    expect([a.asked,a.first()]).toEqual([["refused","refused","saved"],.9]);
});

it("a change without a connection is saved when the server is back, unless another window was first", async () => {
    const a = arranged();
    await a.link.load();
    a.cut();
    a.drag(.7);
    await vi.advanceTimersByTimeAsync(700);
    expect([a.asked,a.said,a.shown()]).toEqual([[],[],.7]);
    a.back();
    await vi.advanceTimersByTimeAsync(700);
    expect([a.asked,a.said,a.shown(),a.first()]).toEqual([["saved"],[],.7,.7]);
    // It is saved once.
    a.back();
    await vi.advanceTimersByTimeAsync(700);
    expect(a.asked).toEqual(["saved"]);
    a.cut();
    a.drag(.6);
    await vi.advanceTimersByTimeAsync(700);
    a.other(.3);
    a.back();
    await vi.advanceTimersByTimeAsync(700);
    expect([a.asked,a.shown(),a.first(),a.said.length]).toEqual([["saved","refused"],.3,.3,1]);
});

it("every failure of a save names the arrangement, also an error of CCC", async () => {
    const told = async (kind: "outside" | "unsure" | "defect", uncertain = false) => {
        const a = arranged();
        await a.link.load();
        a.refuse(new RequestError("internal","",undefined,{kind,uncertain,incident:"1234-5678",original:"CCC failed."}));
        a.drag(.6);
        await vi.advanceTimersByTimeAsync(700);
        return a.said;
    };
    expect(await told("outside")).toEqual([expect.stringMatching(/: 화면 배치를 저장하지 못했습니다\./)]);
    expect(await told("unsure")).toEqual([expect.stringMatching(/: 화면 배치가 저장됐는지 확인하지 못했습니다\./)]);
    expect(await told("defect")).toEqual([expect.stringMatching(/^CCC 내부 오류: 화면 배치를 저장하지 못했습니다\. .*이 번호로/)]);
    expect(await told("defect",true)).toEqual([expect.stringMatching(/: 화면 배치가 저장됐는지 확인하지 못했습니다\. .*일부 적용/)]);
});

it("a panel comes back to its place when its extension is turned on again", async () => {
    const a = arranged(), both: LayoutNode = {split:"column",sizes:[.5,.5],children:[{tabs:["session"]},{tabs:["acme/board"]}]};
    a.item.doc.root = structuredClone(both); await a.link.load(); expect(a.panels()).toEqual(["session","acme/board"]);
    const turn = (on: boolean) => { if (on) a.off.delete("acme/board"); else { a.off.add("acme/board"); a.screen({tabs:["session"]}); } a.link.entries(); };
    turn(false); await vi.advanceTimersByTimeAsync(700); expect(a.asked).toEqual([]);
    turn(true); expect(a.panels()).toEqual(["session","acme/board"]);
    // The user changes something while it is off, and once more just before it is back.
    turn(false); a.drag(.6); await vi.advanceTimersByTimeAsync(700); expect(a.saved().sort()).toEqual(["acme/board","git","session"]);
    a.drag(.7); turn(true); expect(a.panels()).toEqual(["session","git"]); await vi.advanceTimersByTimeAsync(700);
    expect(a.panels().sort()).toEqual(["acme/board","git","session"]); expect(a.saved().sort()).toEqual(["acme/board","git","session"]);
    // Closed by the user while it is there, it stays closed.
    a.drag(.5); await vi.advanceTimersByTimeAsync(700); expect(a.saved()).toEqual(["session","git"]);
});

it("a change just before the page is left is still sent", async () => {
    const a = arranged();
    await a.link.load(); a.drag(.7); page.dispatchEvent(new Event("pagehide"));
    expect(a.asked).toEqual(["saved"]); await vi.advanceTimersByTimeAsync(2000); expect([a.asked,a.first()]).toEqual([["saved"],.7]);
    page.dispatchEvent(new Event("pagehide")); expect(a.asked).toEqual(["saved"]);
});

it("keeps the chosen sizes while a small window shows others", () => {
    const tree = (outer: number[], inner: number[], more: object = {}) => ({split:"row" as const,sizes:outer,children:[
        {split:"column" as const,sizes:inner,children:[{tabs:["session"]},{tabs:["terminal"]}]},{tabs:["git","files"],...more}]});
    const wanted = tree([70,30],[88,12]), squeezed = tree([70,30],[74,26]);
    // A click on another tab of a group.
    expect(chosenSizes(tree([70,30],[74,26],{active:"files"}),squeezed,wanted)).toEqual(tree([70,30],[88,12],{active:"files"}));
    // The user drags one divider there. Only that one is new.
    expect(chosenSizes(tree([50,50],[74,26]),squeezed,wanted)).toEqual(tree([50,50],[88,12]));
    // Panels that moved have no earlier size.
    const moved = {split:"row" as const,sizes:[70,30],children:[{tabs:["git"]},{tabs:["session","terminal","files"]}]};
    expect(chosenSizes(moved,squeezed,wanted)).toEqual(moved);
    const swapped = {...squeezed,children:[...squeezed.children].reverse()};
    expect(chosenSizes(swapped,squeezed,wanted)).toEqual(swapped);
    expect([sameStructure(tree([1,2],[3,4],{active:"files"}),squeezed),sameStructure(swapped,squeezed)]).toEqual([true,false]);
});
