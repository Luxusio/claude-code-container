import { expect, it, vi } from "vitest";
import { relations, treeRows, type TreeSession } from "../../web/app/tree.js";
import { found, nameOf, sessionState } from "../../web/app/labels.js";
import { createStore, parse } from "../../web/app/store.js";
import { terminalsOf } from "../../web/threads/model.js";
import { openingQuestion } from "../../web/terminal/opening.js";
import { EditorState } from "@codemirror/state";
import { decode, differences, encode } from "../../web/files/text.js";
import { meansFiles } from "../../web/app/pasted.js";
import { automaticAnswer, createInput, droppedPath, lineAfter, pastedContent, pastedText, type InputPorts, type Line } from "../../web/terminal/input.js";

const s = (id: string, parent?: string, extra: Partial<TreeSession> = {}): TreeSession => ({id,parent,state:"running",source:"ccc",...extra});
const shape = (rows: {id: string; depth: number}[]) => rows.map(r => r.depth + r.id);

const agent = {origin:"agent"} as const, user = {origin:"user"} as const, waiting = {activity:{state:"waiting"}};

it("lists sessions of the user, of rules and of earlier versions, and indents only forks of the user", () => {
    const {active} = treeRows([s("a",undefined,user),s("b","a",agent),s("c","b",agent),s("rule",undefined,{origin:"automation"}),
        // Without an origin nobody knows whether an agent asked, so an update hides nothing.
        s("old","a"),s("fork",undefined,{...user,forkOf:"a"}),s("again",undefined,{...user,forkOf:"fork"}),s("pin","a",{...agent,pinned:true})]);
    expect(shape(active)).toEqual(["0a","1fork","2again","0rule","0old","0pin"]);
    expect(active[0].work).toEqual({running:4,waiting:0});
    // A fork whose original is gone stands for itself.
    expect(shape(treeRows([s("f",undefined,{...user,forkOf:"gone"})]).active)).toEqual(["0f"]);
});

it("keeps an extra terminal in the tool of its session, unless something would get lost there", () => {
    const shell = {...user,refs:{runtime:"shell"}};
    const {active} = treeRows([s("a",undefined,user),s("sh","a",shell)]);
    expect(shape(active)).toEqual(["0a"]);
    expect(active[0].work.running).toBe(0);
    expect(shape(treeRows([s("sh","gone",shell)]).active)).toEqual(["0sh"]);
    expect(shape(treeRows([s("a",undefined,user),s("sh","a",shell),s("job","sh",agent)]).active)).toEqual(["0a","0sh"]);
    // An archived session stays while its terminal runs.
    expect(shape(treeRows([s("a",undefined,{...user,completed:true}),s("sh","a",shell)]).active)).toEqual(["0a"]);
});

it("counts work at any depth, helpers and who waits, and never loses a running session", () => {
    const helper = (state: "running" | "ended") => ({id:state,type:"Explore",state});
    const {active,archived} = treeRows([s("a",undefined,{...user,state:"exited",completed:true}),s("b","a",{...agent,state:"exited"}),
        s("c","b",{...agent,...waiting}),s("d",undefined,{...user,subagents:[helper("running"),helper("ended")]}),
        s("e",undefined,{...user,completed:true}),s("f","e",{...agent,state:"exited"})]);
    // It ended and was archived, but work below it still runs and waits for the user.
    expect(active.map(r => [r.id,r.work])).toEqual([["a",{running:1,waiting:1}],["d",{running:1,waiting:0}]]);
    expect(shape(archived)).toEqual(["0e"]);
    const gone = treeRows([s("x","gone",agent),s("x2","x",agent),s("y","gone",{...agent,...waiting}),
        s("ended","gone",{...agent,state:"exited"}),s("z",undefined,user)]);
    expect(shape(gone.active)).toEqual(["0gone","1x","1y","0z"]);
    expect(gone.active[0]).toMatchObject({session:undefined,work:{running:3,waiting:1}});
    // One in the middle was removed: what is below it keeps a row, also when it has ended, and the first one stays as it is.
    const middle = treeRows([s("a",undefined,user),s("c","b",agent),s("d","c",{...agent,state:"exited"}),s("e","b",{...agent,state:"unknown"})]);
    expect(shape(middle.active)).toEqual(["0a","0b","1c","1e"]);
    expect(middle.active[0].work).toEqual({running:0,waiting:0});
    // A question of a session that has ended waits for nobody.
    const over = treeRows([s("a",undefined,user),s("q",undefined,{...user,...waiting,state:"exited"}),s("w","a",{...agent,...waiting,state:"lost"})]);
    expect(shape(over.active)).toEqual(["0a","0q"]);
    expect(over.active[0].work).toEqual({running:0,waiting:0});
    // A damaged relation hides nothing and does not loop.
    for (const extra of [{},agent,user]) {
        const rows = treeRows([s("a","b",extra),s("b","a",extra),s("c","c",extra)]).active;
        expect(rows.some(r => r.id === "c"),JSON.stringify(extra)).toBe(true);
        expect(rows.some(r => r.id === "a" || r.id === "b"),JSON.stringify(extra)).toBe(true);
    }
    const forks = treeRows([s("a",undefined,{...user,forkOf:"b"}),s("b",undefined,{...user,forkOf:"a"})]).active;
    expect(forks.map(r => r.id).sort()).toEqual(["a","b"]);
    expect(treeRows([s("a"),s("a")]).active).toHaveLength(1);
});

it("leads from every session to its row on the left and back", () => {
    const {row,above,cards} = relations([s("a",undefined,user),s("b","a",agent),s("c","b",agent),s("x","gone",agent),s("y","x",agent)]);
    expect([row("a"),row("c"),row("y")]).toEqual(["a","a","x"]);
    expect(above(s("c","b",agent)).map(p => p.id)).toEqual(["a","b"]);
    expect(cards(s("a")).map(p => p.id)).toEqual(["b"]);
    // Also in a long list the one that leads to a question is in sight.
    const long = relations([s("a"),s("b","a",agent),s("c","a",agent),s("d","c",{...agent,...waiting})]);
    expect(long.cards(s("a")).map(p => p.id)).toEqual(["c","b"]);
});

it("puts whoever waits for the user first, together with what it is nested in", () => {
    const list = [s("a"),s("b",undefined,{activity:{state:"ready"}}),s("c"),s("d",undefined,{forkOf:"c"}),s("e",undefined,{forkOf:"c",...waiting}),
        s("f"),s("g","f",agent),s("h","g",{...agent,...waiting})];
    expect(shape(treeRows(list).active)).toEqual(["0c","1e","1d","0f","0a","0b"]);
    // The user has put it away, so it does not push itself to the front.
    expect(shape(treeRows([s("a"),s("b",undefined,{...waiting,completed:true})]).active)).toEqual(["0a"]);
});

it("finds a session by its name, by tool and number, and by its id", () => {
    const session = {id:"1f0c",project:"p",source:"ccc" as const,title:"결제 테스트를 추가해줘",label:"Codex 3",
        state:"running" as const,mode:"pty" as const,refs:{runtime:"codex"}};
    for (const query of ["결제","codex 3","codex","1f0"]) expect(found(session,query),query).toBe(true);
    expect(found(session,"claude")).toBe(false);
    expect(found({...session,label:undefined},"undefined")).toBe(false);
});

it("shows what an agent reported, and claims nothing for a session that reported nothing", () => {
    const session = {id:"a",project:"p",source:"ccc" as const,title:"Claude 2",label:"Claude 2",
        state:"running" as const,mode:"pty" as const,refs:{runtime:"claude"}};
    expect(sessionState(session)).toMatchObject({life:"running",mark:"running",label:"실행 중"});
    const labels = {working:"작업 중",waiting:"답변 필요",ready:"확인하세요",idle:"대기"} as const;
    for (const [state,label] of Object.entries(labels))
         expect(sessionState({...session,activity:{state:state as keyof typeof labels,since:1}})).toMatchObject({life:"running",mark:state,label});
    expect(sessionState({...session,state:"unknown",activity:{state:"waiting",since:1}})).toMatchObject({mark:"unknown",label:"상태 미확인"});
    expect(nameOf(session)).toEqual({name:"Claude 2"});
    expect(nameOf({...session,title:"로그인 오류 고치기"})).toEqual({name:"로그인 오류 고치기",tool:"Claude 2"});
    expect(nameOf({...session,title:"PAY-1 결제 · Claude 2"})).toEqual({name:"PAY-1 결제",tool:"Claude 2"});
});

function terminal(send: InputPorts["send"], image: InputPorts["image"] = async () => "") {
    const problem = vi.fn(), ask = vi.fn();
    return {problem,ask,input:createInput({send,image,settle:async () => undefined,problem,ask})};
}
const idle = () => new Promise(done => setTimeout(done,5));

it("sends input once, in order, across slow images and large pastes", async () => {
    const sent: [string,number,number][] = [];
    const release: (() => void)[] = [];
    const {input} = terminal(async (data,lease,sequence) => { sent.push([data,lease,sequence]); return {}; },
        blob => new Promise(done => release.push(() => done("<" + blob.type + ">"))));
    input.push("early"); // typed before the server has named the input right
    await idle();
    expect(sent).toEqual([]);
    input.accept(input.mark(),7,3);
    input.push(new Blob([],{type:"image/one"}));
    input.push(new Blob([],{type:"image/two"}));
    input.push("after");
    await idle();
    expect(sent).toEqual([["early",7,4]]);
    release[0](); await idle(); release[1](); await idle();
    expect(sent.map(([d]) => d)).toEqual(["early","<image/one>","<image/two>","after"]);
    const long = "가".repeat(4095) + "😀" + "나".repeat(5000);
    input.push(long);
    await vi.waitFor(() => expect(sent.slice(4).map(([d]) => d).join("")).toBe(long));
    expect(sent.slice(4).every(([d]) => d.length <= 4096 && !/^[\uDC00-\uDFFF]/.test(d))).toBe(true);
    expect(sent.map(([,,n]) => n)).toEqual(sent.map((_,i) => 4 + i));
});

it("never repeats input whose answer was lost, and finds out whether it arrived", async () => {
    const lost = Object.assign(new Error(),{code:"unconfirmed"});
    const send = vi.fn<InputPorts["send"]>(async () => ({}));
    const {input,problem,ask} = terminal(send);
    input.accept(0,1,0);
    send.mockRejectedValueOnce(lost);
    const old = input.mark();
    input.push("rm x\r");
    await idle();
    expect(ask).toHaveBeenCalledOnce();
    expect(problem).toHaveBeenLastCalledWith("unknown");
    input.push("typed meanwhile"); // refused, not queued for later
    expect(problem).toHaveBeenLastCalledWith("offline");
    input.accept(old,1,0); // answer of a read that began before the failure
    expect(input.lease()).toBeUndefined();
    problem.mockClear();
    input.accept(input.mark(),1,1); // it may still arrive after this read
    expect(input.lease()).toBeUndefined();
    // The first one arrived, but the second one never will.
    expect(input.settle(input.doubt()!,{lease:2,arrived:true})).toBe(false);
    expect(problem.mock.calls).toEqual([["undelivered"]]);
    vi.spyOn(performance,"now").mockReturnValueOnce(performance.now() + 1000); // the user has looked at the screen
    input.push("a");
    await idle();
    expect(send).toHaveBeenLastCalledWith("a",2,1);

    send.mockRejectedValueOnce(lost);
    input.push("b");
    await idle();
    const doubt = input.doubt()!;
    expect(input.settle(doubt,{lease:3,arrived:false})).toBe(false);
    expect(problem).toHaveBeenLastCalledWith("undelivered");
    problem.mockClear();
    expect(input.settle(doubt,{lease:4,arrived:false})).toBe(false); // a late answer about the same
    expect([problem.mock.calls,input.lease()]).toEqual([[],3]);
    expect(send.mock.calls.map(([d]) => d)).toEqual(["rm x\r","a","b"]);
});

it("says so when nobody can tell what arrived, and types on only with the present input right", async () => {
    const send = vi.fn<InputPorts["send"]>(async () => ({})), {input,problem} = terminal(send);
    input.accept(0,1,0);
    // The server closed while the request was on its way.
    send.mockRejectedValueOnce(Object.assign(new Error(),{code:"closing"}));
    input.push("a");
    await idle();
    input.settle(input.doubt()!,{});
    expect(problem.mock.calls).toEqual([["unknown"],["undecided"]]);
    expect(input.lease()).toBeUndefined();
    // An owner of an earlier version goes on counting. The lost request arrives late and takes the next number.
    input.accept(input.mark(),1,0);
    send.mockResolvedValueOnce({duplicate:true});
    input.push("b");
    await idle();
    expect(problem).toHaveBeenLastCalledWith("undelivered");
});

it("does not call input delivered if something behind it was dropped", async () => {
    const lost = Object.assign(new Error(),{code:"unconfirmed"}), {input,problem} = terminal(async () => { throw lost; });
    input.accept(0,1,0);
    input.push("first");
    input.push("second");
    await idle();
    expect(input.settle(input.doubt()!,{lease:2,arrived:true})).toBe(false);
    expect(problem).toHaveBeenLastCalledWith("undelivered");
});

it("drops input when another window takes over, and starts anew after a claim", async () => {
    const send = vi.fn<InputPorts["send"]>(async () => ({}));
    const {input,problem} = terminal(send);
    input.accept(0,1,0);
    const before = input.mark();
    input.revoke(before);
    input.push("x");
    await idle();
    expect(send).not.toHaveBeenCalled();
    expect(problem).toHaveBeenCalledWith("offline");
    input.claimed(2);
    input.revoke(before); // late answer from before the claim
    input.push("y");
    await idle();
    expect(send).toHaveBeenCalledExactlyOnceWith("y",2,1);
});

it("tells the user about every input that was dropped because another window took over", async () => {
    let release = () => {};
    const send = vi.fn<InputPorts["send"]>(async () => ({}));
    const {input,problem} = terminal(send,() => new Promise(done => { release = () => done("/x.png"); }));
    input.push("typed before the input right was known");
    input.revoke(input.mark());
    expect(problem).toHaveBeenLastCalledWith("undelivered");
    input.claimed(1);
    problem.mockClear();
    input.push(new Blob([],{type:"image/png"}));
    await idle();
    input.revoke(input.mark());
    release();
    await idle();
    expect(problem).toHaveBeenLastCalledWith("undelivered");
    expect(send).not.toHaveBeenCalled();
});

it("sends an Enter by itself, and not right behind keys that waited together", async () => {
    // Codex takes keys that arrive at once for a paste, and an Enter among or shortly after them for a new line.
    const sent: string[] = [], waits: (number | undefined)[] = [];
    let release = () => {};
    const input = createInput({send:async data => { sent.push(data); return {}; },image:() => new Promise<string>(done => { release = () => done("[picture]"); }),
        settle:async ms => { waits.push(ms); },problem:vi.fn(),ask:vi.fn()});
    input.accept(input.mark(),1,0);
    const picture = async (...keys: string[]) => {
        input.push(new Blob([],{type:"image/png"}));
        for (const key of keys) input.push(key);
        release();
        await idle();
    };
    const near = expect.toSatisfy((ms: number) => ms > 100 && ms <= 200) as number;
    await picture("봐"," ","줘","\r","y","\r");
    expect(sent.splice(0)).toEqual(["[picture]","봐 줘","\r","y","\r"]);
    expect(waits.splice(0)).toEqual([undefined,near]);
    // The Enter is pressed when the words have just gone.
    await picture("봐"," ","줘");
    input.push("\r");
    await idle();
    expect(sent.splice(0)).toEqual(["[picture]","봐 줘","\r"]);
    expect(waits).toEqual([undefined,near]);
});

it("tells keys of the user from what the terminal sends by itself", () => {
    const own = ["[I","[O","[?1;2c","[>0;276;0c","[0n","[?2026;2$y","[4;2$y","[8;24;80t","]11;rgb:1717/1717/1919\x1b\\","]4;1;rgb:0/0/0\x1b\\","P1$r0m\x1b\\","P0$r\x1b\\"];
    for (const data of own) expect(automaticAnswer("\x1b" + data),data).toBe(true);
    // A mouse that only moves, also with a modifier key. Clicks, drags and the wheel are input.
    for (const code of [35,39,51]) expect(automaticAnswer("\x1b[<" + code + ";12;3M")).toBe(true);
    for (const mouse of ["0;1;1M","0;1;1m","32;1;1M","34;1;1M","64;1;1M","65;1;1M"]) expect(automaticAnswer("\x1b[<" + mouse)).toBe(false);
    // Shift+F3 looks like an answer about the cursor. It is a key.
    const keys = ["\x03","a","한","\r","\x1b","\x1b[A","\x1bOP","\x1b[1;2R","\x1b[15~","\x1b[1;5C","\x1b[200~x\x1b[201~","\x1b[<0;1;1M","\x1bc","\x1b[Z"];
    for (const data of keys) expect(automaticAnswer(data),data).toBe(false);
});

it("pastes the text of copied cells and the picture of a copied image", () => {
    const picture = {name:"image.png",type:"image/png"}, file = {name:"내 사진.png",type:"image/png"};
    expect(pastedContent("cell1\tcell2",[picture])).toEqual({text:"cell1\tcell2"});
    expect(pastedContent("",[picture])).toEqual({images:[picture]});
    expect(pastedContent(" \n",[picture])).toEqual({images:[picture]});
    // A file manager gives the name of the file as text.
    expect(pastedContent("내 사진.png",[file])).toEqual({images:[file]});
    expect(pastedContent("내 사진.png\rimage.png",[file,picture])).toEqual({images:[file,picture]});
    expect(pastedContent("파일\t크기\nimage.png\t12",[picture])).toEqual({text:"파일\t크기\nimage.png\t12"});
    expect(meansFiles("image.png 을 봐줘",[picture])).toBe(false);
    expect(meansFiles("/집/a.pdf",[{name:"a.pdf"}])).toBe(true);
    expect(meansFiles("글",[])).toBe(false);
    expect(pastedContent("text",[{name:"a.pdf",type:"application/pdf"}])).toEqual({text:"text"});
});

it("says that a session is gone only after its list was read", async () => {
    vi.stubGlobal("document",{activeElement:null});
    vi.stubGlobal("location",{hash:"#p/one/s"});
    vi.stubGlobal("window",{addEventListener() {},setTimeout:() => 0});
    try {
        let answer: () => Promise<{sessions: object[]}> = () => Promise.reject(new Error("owner"));
        const request = async (action: string) => action === "projectList" ? {projects:[{id:"one",name:"one",archived:false,checkouts:[]}]} : answer();
        const failed = vi.fn(), store = createStore({request,online:() => true} as never,{on() {}} as never,failed);
        expect(store.listed()).toBe("loading");
        const loading = store.load();
        await vi.waitFor(() => expect(store.projects()).toHaveLength(1)); // before the sessions are known
        await loading;
        expect(failed).toHaveBeenCalledOnce();
        expect([store.listed(),store.listed("one")]).toEqual(["read","failed"]);
        answer = async () => ({sessions:[]});
        await store.load();
        expect(store.listed("one")).toBe("read");
    } finally { vi.unstubAllGlobals(); }
});

it("knows whether anything is unread, and forgets the failure of a project that it no longer reads", async () => {
    vi.stubGlobal("window",{addEventListener() {},setTimeout() {}});
    vi.stubGlobal("document",{activeElement:null});
    vi.stubGlobal("location",{hash:"#p/one"});
    try {
        let archived = false, broken = true;
        const projects = () => ["one","two"].map(id => ({id,name:id,archived:archived && id === "two",checkouts:[]}));
        const sessionList = async (project: string) => {
            if (broken && project === "two") throw new Error("owner");
            return {sessions:[]};
        };
        const request = async (action: string, {project = ""}: {project?: string}) => action === "projectList" ? {projects:projects()} : sessionList(project);
        const store = createStore({request,online:() => true} as never,{on() {}} as never,() => {});
        await store.load();
        expect(store.failing()).toBe(true);
        broken = false;
        await store.load();
        expect(store.failing()).toBe(false);
        broken = true;
        await store.load();
        expect(store.failing()).toBe(true);
        archived = true;
        await store.load();
        expect(store.failing()).toBe(false);
    } finally { vi.unstubAllGlobals(); }
});

it("looks for changes with one request, however many projects there are, and reads only the project that has changed", async () => {
    let tick = () => {};
    vi.stubGlobal("window",{addEventListener() {},setTimeout(run: () => void) { tick = run; }});
    vi.stubGlobal("document",{activeElement:null,hidden:false});
    vi.stubGlobal("location",{hash:"#p/one"});
    try {
        const names = Array.from({length:10},(_,i) => "p" + i), now = new Map(names.map(name => [name,[] as object[]])), asked: string[] = [];
        let refused = false;
        const request = async (action: string, {project = "",projects = []}: {project?: string; projects?: string[]}) => {
            asked.push(action + project);
            if (action === "projectList") return {projects:names.map(id => ({id,name:id,archived:false,checkouts:[]}))};
            if (action === "sessionList") return {sessions:now.get(project)};
            if (refused) throw new Error("late");
            return {lists:projects.map(id => ({project:id,sessions:now.get(id)}))};
        };
        const store = createStore({request,online:() => true} as never,{on() {}} as never,() => {});
        await store.load();
        const look = async () => { asked.length = 0; tick(); await new Promise(done => setImmediate(done)); return asked; };
        expect(await look()).toEqual(["projectList","sessionLists"]);
        now.set("p3",[{id:"a"}]);
        expect(await look()).toEqual(["projectList","sessionLists","sessionListp3"]);
        expect(store.sessions("p3")).toEqual([{id:"a"}]);
        refused = true;
        now.set("p4",[{id:"b"}]);
        expect(await look()).toHaveLength(13);
        expect(store.sessions("p4"),"each is read for itself").toEqual([{id:"b"}]);
    } finally { vi.unstubAllGlobals(); }
});

it("shows the terminal of a new session although its agent was listed before", async () => {
    vi.stubGlobal("window",{addEventListener() {},setTimeout() {}});
    vi.stubGlobal("document",{activeElement:null});
    vi.stubGlobal("location",{hash:"#p/one"});
    try {
        const early = {id:"a",project:"one",source:"external",title:"claude",state:"running",refs:{runtime:"claude"}}, other = {...early,id:"b"};
        const store = createStore({request:async () => ({sessions:[early,other]}),online:() => true} as never,{on() {}} as never,() => {});
        await store.loadSessions("one");
        store.add({...early,title:"Claude 1"} as never);
        expect(store.sessions("one").map(s => [s.id,s.source,s.title]).sort()).toEqual([["a","ccc","Claude 1"],["b","external","claude"]]);
        // What the list says about a terminal of CCC is newer than the answer of the start.
        store.add({...early,title:"old"} as never);
        expect(store.session("one","a")?.title).toBe("Claude 1");
    } finally { vi.unstubAllGlobals(); }
});

it("counts an address that the user opens as a visit, but not a session that came back under a new ID", async () => {
    const page = Object.assign(new EventTarget(),{setTimeout() {}}), place = {hash:"#p/one/a"};
    vi.stubGlobal("window",page);
    vi.stubGlobal("document",{activeElement:null});
    vi.stubGlobal("location",place);
    vi.stubGlobal("history",{replaceState(_state: unknown, _title: string, hash: string) { place.hash = hash; }});
    try {
        let sessions: object[] = [{id:"a"},{id:"b"}];
        const store = createStore({request:async () => ({sessions}),online:() => true} as never,{on() {}} as never,() => {});
        const go = (hash: string) => { place.hash = hash; for (const type of ["popstate","hashchange"]) page.dispatchEvent(new Event(type)); };
        go("#p/one/b");
        expect([store.visits(),store.view()]).toEqual([1,{project:"one",session:"b"}]);
        go("#p/one/b");
        expect(store.visits()).toBe(1);
        sessions = [{id:"c",restored:"b"}];
        await store.loadSessions("one");
        expect([store.visits(),store.view(),place.hash]).toEqual([1,{project:"one",session:"c"},"#p/one/c"]);
    } finally { vi.unstubAllGlobals(); }
});

it("inserts a path like a dropped file, without a line end", () => {
    expect(droppedPath("/a b/$(x)'한.png",false)).toBe("/a\\ b/\\$\\(x\\)\\'한.png ");
    expect(droppedPath("/a.png",true)).toBe("\x1b[200~/a.png \x1b[201~");
});

it("pastes text that cannot leave the paste or press keys", () => {
    expect(pastedText("title\x1b[201~\ntouch x\r\n\t한글\x9b201~\x03\x7f끝")).toBe("title[201~\ntouch x\r\n\t한글201~끝");
});

it("opens the home page for a damaged address", () => {
    for (const hash of ["#p/%","#v/%E0%A4","","#p","#x/y"]) expect(parse(hash)).toEqual({page:"home"});
    expect(parse("#p/a/b")).toEqual({project:"a",session:"b"});
    expect(parse("#v/kit%2Fboard")).toEqual({page:"kit/board"});
});

it("writes back every line end as it was read", () => {
    for (const [content,shown,mixed] of [["a\nb\n","a\nb\n",false],["\uFEFFa\r\nb\r\n","a\nb\n",false],["a\nb\r\nc\n","a\nb\r\nc\n",true],["a\rb\n","a\rb\n",true],["a\r\r\nb\r\n","a\r\r\nb\r\n",true],["a\rb","a\rb",true],["",  "",false]] as const) {
        const file = decode(content);
        expect([file.text,file.mixed]).toEqual([shown,mixed]);
        expect(encode(file,file.text)).toBe(content);
    }
    expect(encode(decode("a\r\nb\r\n"),"a\nX\nb\n")).toBe("a\r\nX\r\nb\r\n");
    expect(encode(decode("a\nb\r\nc\n"),"a\nb\r\ncX\n")).toBe("a\nb\r\ncX\n");
});

it("changes only what differs when a file is read again, so the cursor stays at its text", () => {
    const place = (before: string, after: string, at: number) => {
        const {state} = EditorState.create({doc:before,selection:{anchor:at}}).update({changes:differences(before,after)});
        expect(state.doc.toString()).toBe(after);
        return state.selection.main.head;
    };
    expect(place("a\nb\nc\n","x\ny\na\nb\nc\n",4)).toBe(8);
    expect(place("a\nb\nc\n","a\nb\nc\nd\n",2)).toBe(2);
    // An agent changes several places at once.
    expect(place("a\nb\nc\nd\n","x\na\nb\nc!\nd\ny",3)).toBe(5);
    const long = Array.from({length:3000},(_,i) => "line " + i).join("\n");
    expect(place(long,"new\n" + long.replaceAll("7","seven"),0),"too much for lines").toBe(0);
    for (let n = 0; n < 500; n++) {
        const text = () => Array.from({length:Math.random() * 9},() => "ab😀\n\n"[Math.floor(Math.random() * 6)]).join("");
        place(text(),text(),0);
    }
    for (const [before,after] of [["",""],["","a"],["a",""],["aa","aaa"],["aaa","aa"],["😀","😁"],["🐀","😀"],["a","b"]]) place(before,after,0);
    expect(differences("x😀","x😁")).toEqual([{from:1,to:3,insert:"😁"}]);
});

it("takes only text for a line that is being written", () => {
    const after = (...inputs: string[]) => inputs.reduce(lineAfter,false as Line) === true;
    for (const inputs of [["\x1b"],["2","\x1b[B","1"],["1","\x7f","2"],["\x1b[A","\x1b[B"],["2"],["a","\r"],["a","\x03"],["\x1b[<0;3;4M"]]) expect(after(...inputs),JSON.stringify(inputs)).toBe(false);
    for (const inputs of [["a"],["2","a"],["1","0"],["1","2","3"],["a","\x1b[D"],["\x1b[200~글\x1b[201~"]]) expect(after(...inputs),JSON.stringify(inputs)).toBe(true);
});

it("shows a project that was opened elsewhere while the sessions of another one do not answer", async () => {
    vi.stubGlobal("window",{addEventListener() {},setTimeout() {}});
    vi.stubGlobal("document",{activeElement:null});
    vi.stubGlobal("location",{hash:""});
    try {
        const ids = ["one"], limits: (AbortSignal | undefined)[] = [];
        let told: (events: {type: string}[], gap: boolean) => void = () => {};
        const request = async (action: string, {project = ""}: {project?: string}, limit?: AbortSignal) => {
            limits.push(limit);
            if (action === "projectList") return {projects:ids.map(id => ({id,name:id,archived:false,checkouts:[]}))};
            return project === "one" ? new Promise(() => {}) : {sessions:[]};
        };
        const store = createStore({request,online:() => true} as never,{on(_: string[], handle: typeof told) { told = handle; }} as never,() => {});
        void store.load();
        await vi.waitFor(() => expect(store.projects()).toHaveLength(1));
        ids.push("two");
        told([{type:"project.changed"}],false);
        await vi.waitFor(() => expect(store.projects().map(p => p.id)).toEqual(["one","two"]));
        await vi.waitFor(() => expect(store.listed("two")).toBe("read"));
        // The one that never answers is given up after a while, so that it is asked again.
        expect(limits.every(limit => limit instanceof AbortSignal)).toBe(true);
    } finally { vi.unstubAllGlobals(); }
});

it("leads from the old ID of a session to the one under which it was opened again", async () => {
    const moved: string[] = [], location = {hash:""}, went: Record<string,() => void> = {};
    vi.stubGlobal("window",{addEventListener(name: string, run: () => void) { went[name] = run; },setTimeout() {}});
    vi.stubGlobal("document",{activeElement:null});
    vi.stubGlobal("location",location);
    vi.stubGlobal("history",Object.fromEntries(["pushState","replaceState"].map(name => [name,(_: unknown, __: unknown, to: string) => { moved.push(to); location.hash = to; }])));
    try {
        const request = async (action: string) => action === "projectList" ? {projects:[{id:"one",name:"one",archived:false,checkouts:[]}]} : {sessions:[{id:"new",restored:"old",project:"one",refs:{}}]};
        const store = createStore({request,online:() => true} as never,{on() {}} as never,() => {});
        await store.load();
        store.show({project:"one",session:"old"});
        expect([store.scope().session,moved.at(-1)]).toEqual(["new","#p/one/new"]);
        location.hash = "#p/one/old";
        went.popstate();
        expect([store.scope().session,moved.at(-1)]).toEqual(["new","#p/one/new"]);
        store.show({project:"one",session:"gone"});
        expect(store.scope().session).toBe("gone");
    } finally { vi.unstubAllGlobals(); }
});

it("explains what Codex asks before its conversation, however narrow the terminal is, and nothing else", () => {
    const trust = "  Trust this\n  folder? Codex can read, edit, and run files here\n› 1. Trust and\n     continue\n  2. Back to Agent Command Center", hooks = "  Hooks need review\n  1 hook is new or changed.\n› 1. Review hooks\n  3. Continue without trusting (hooks won't run)";
    const sandbox = "  Set up the Codex agent sandbox to protect your files\n› 1. Set up default\n     sandbox (requires Administrator permissions)\n  2. Use non-admin sandbox (higher risk if prompt injected)\n  3. Quit";
    expect(openingQuestion("codex",sandbox)?.name).toBe("sandbox");
    expect([trust,hooks,"Ask Codex to do anything","Trust this folder?"].map(screen => openingQuestion("codex",screen)?.name)).toEqual(["trust","hooks",undefined,undefined]);
    expect(openingQuestion("claude",trust)).toBeUndefined();
});

it("leads to a shell whose session is over or is the main conversation, and to others through their thread", () => {
    const shell = {...user,refs:{runtime:"shell"}};
    const list = [s("talk",undefined,user),s("in talk","talk",shell),s("gone",undefined,{...user,state:"exited",completed:true}),s("left over","gone",shell),s("main",undefined,user),s("beside main","main",shell),s("own",undefined,shell)]
        .map(one => ({...one,refs:{runtime:one.refs?.runtime ?? "claude"}}));
    expect(terminalsOf(list,[{tool:"claude",session:"talk"}]).map(one => one.id)).toEqual(["own","left over","beside main"]);
    const elsewhere = ["opens","other"].map(id => ({...s(id,undefined,user),source:"external" as const,refs:{runtime:"claude"}}));
    expect(terminalsOf(elsewhere,[{tool:"claude",session:"opens"}]).map(one => one.id)).toEqual(["other"]);
});
