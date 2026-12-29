// A session in the user's own terminal beside the page: who types, what an answer that got lost means, and how it ends.
import headless from "@xterm/headless";
import { expect, it, vi } from "vitest";
import { endProcess } from "../terminal/application/ending.js";
import { lastingAbsence } from "../terminal/domain/absence.js";
import { headlessScreen } from "../terminal/adapters/screen.js";
import { inWindow } from "../terminal/adapters/window.js";
import { typedCommand } from "../server/composition/typed-session.js";
import { attached, type HeldSession, type Reading } from "../terminal/application/attached.js";
import { isAutomatic } from "../terminal/domain/automatic.js";
import { staysOpen } from "../terminal/domain/held.js";
import { TerminalError } from "../terminal/domain/session.js";

// Where a container reaches this computer depends on the engine, which these tests do without.
vi.mock("../docker.js",async original => ({...await original<object>(),isDockerDesktop:() => false}));

const quiet = (more: Partial<Reading> = {}): Reading => ({data:"",cursor:0,gap:false,owner:true,lease:1,sequence:0,exited:false,...more});
/** A session whose readings the test gives one by one. */
function setup(more: Partial<HeldSession> = {}) {
    const answers: ((r: Reading | Error) => void)[] = [], typed: string[] = [], shown: string[] = [];
    let lease = 1;
    const session: HeldSession = {
        read:vi.fn(() => new Promise<Reading>((done,fail) => { answers.push(r => { if (r instanceof Error) fail(r); else done(r); }); })),
        claim:vi.fn(async () => ({lease:++lease})),
        input:vi.fn(async (data: string) => { typed.push(data); return {}; }),
        fence:vi.fn(async () => ({})),
        resize:vi.fn(async () => undefined),
        result:async () => ({state:"exited" as const,exitCode:7}),
        ...more,
    };
    const follow = attached(session,{size:() => ({cols:90,rows:30}),write:async text => { shown.push(text); },pause:async () => undefined});
    const say = async (r: Reading | Error) => { await vi.waitFor(() => expect(answers).toHaveLength(1)); answers.shift()!(r); await vi.waitFor(() => expect(answers.length).toBe(1)); };
    const last = async (r: Reading | Error) => { await vi.waitFor(() => expect(answers).toHaveLength(1)); answers.shift()!(r); return follow.outcome; };
    return {session,follow,typed,shown,say,last};
}
const refused = (code: "unconfirmed" | "stale-lease" | "not-found" | "undelivered") => new TerminalError(code,"");

it("shows the output, types in order and ends with the code of the program", async () => {
    const {session,follow,typed,shown,say,last} = setup();
    await say(quiet({data:"a",cursor:1}));
    follow.type("l");
    follow.type("s\r");
    await vi.waitFor(() => expect(typed.join("")).toBe("ls\r"));
    expect(session.input).toHaveBeenNthCalledWith(1,"l",1,1);
    expect(session.input).toHaveBeenNthCalledWith(2,"s\r",1,2);
    expect(await last(quiet({data:"b",cursor:2,exited:true}))).toEqual({kind:"ended",code:7});
    expect(shown).toEqual(["a","b"]);
    expect(session.claim).not.toHaveBeenCalled();
});

it("takes the input back only for a key, and brings its size along", async () => {
    const {session,follow,typed,say} = setup();
    await say(quiet({owner:false,lease:undefined}));
    follow.type("\x1b[I\x1b[?62;22c");
    follow.resized();
    expect(session.claim).not.toHaveBeenCalled();
    expect(session.resize).not.toHaveBeenCalled();
    follow.type("x");
    await vi.waitFor(() => expect(typed).toEqual(["x"]));
    expect(session.resize).toHaveBeenCalledWith({cols:90,rows:30},2);
    expect(session.input).toHaveBeenCalledWith("x",2,1);
});

it("types again what another window had pushed away, and never what may have arrived", async () => {
    const results = [refused("stale-lease"),undefined,refused("unconfirmed"),refused("unconfirmed"),undefined];
    const sent: string[] = [];
    const {follow,session} = setup({input:vi.fn(async (data: string) => { sent.push(data); const e = results.shift(); if (e) throw e; return {}; }),
        fence:vi.fn<HeldSession["fence"]>().mockResolvedValueOnce({lease:8,arrived:true}).mockResolvedValueOnce({lease:9,arrived:false})});
    follow.type("a");
    await vi.waitFor(() => expect(sent).toEqual(["a","a"]));
    follow.type("b");
    await vi.waitFor(() => expect(session.fence).toHaveBeenCalledTimes(1));
    follow.type("c");
    // This one arrived, and the next one did not.
    await vi.waitFor(() => expect(sent).toEqual(["a","a","b","c","c"]));
});

it("reads again after a lost answer, and says when nobody has the session any more", async () => {
    const {say,last} = setup();
    await say(refused("undelivered"));
    expect(await last(refused("not-found"))).toMatchObject({kind:"lost"});
});

it("tells an end elsewhere from one by itself, and leaves without ending anything", async () => {
    expect(await setup({result:async () => ({state:"exited"})}).last(quiet({exited:true}))).toEqual({kind:"stopped"});
    const {follow} = setup();
    follow.leave();
    expect(await follow.outcome).toEqual({kind:"left"});
});

it("cuts a long paste between characters", async () => {
    const {follow,typed} = setup(), text = "가".repeat(15999) + "😀".repeat(3);
    follow.type(text);
    await vi.waitFor(() => expect(typed.join("")).toBe(text));
    expect(typed.every(part => part.length <= 16000 && !/[\uD800-\uDBFF]$/.test(part))).toBe(true);
});

it("knows what a terminal says by itself", () => {
    for (const text of ["\x1b[I","\x1b[<35;10;4M","\x1b[?1;2c","\x1b[>0;276;0c","\x1b[12;40R","\x1b]11;rgb:ffff/ffff/ffff\x1b\\","\x1b]10;rgb:0/0/0\x07","\x1b[?2026;2$y","\x1b[?1u","\x1bP>|ghostty 1\x1b\\"])
        expect(isAutomatic(text),JSON.stringify(text)).toBe(true);
    for (const text of ["a","\r","\x1b","\x1b[A","\x1b[13;2u","\x1b[200~\x1b[I\x1b[201~","\x1b[Ia","\x03","가"]) expect(isAutomatic(text),JSON.stringify(text)).toBe(false);
});

it("leaves commands that print something and end to the terminal", () => {
    expect([staysOpen("claude",[]),staysOpen("claude",["--resume","x"]),staysOpen("codex",["resume"]),staysOpen("shell",[])]).toEqual([true,true,true,true]);
    expect([staysOpen("claude",["-p","hi"]),staysOpen("codex",["exec","hi"]),staysOpen("claude",["--version"]),staysOpen("opencode",["run","x"])]).toEqual([false,false,false,false]);
});

it("finds a command of Claude behind its options, as Claude does", () => {
    const ends = ["--verbose mcp list","--model opus mcp list","-c mcp list","--debug=mcp mcp list","--settings a.json --verbose update"];
    const opens = ["--debug mcp list","--mcp-config a.json mcp","--resume mcp","--model mcp","--name update","--verbose -- mcp","--verbose explain mcp"];
    expect(ends.filter(line => staysOpen("claude",line.split(" ")))).toEqual([]);
    expect(opens.filter(line => !staysOpen("claude",line.split(" ")))).toEqual([]);
});

it("runs the typed command again and adds the link of the server before the words of the user", () => {
    const typed = {program:["/node","--x","/ccc.js"],folder:"/a",before:["--env","A=1"],tool:"codex",words:["resume","id"],runtime:"codex",profile:"default",env:{A:"b"},
        client:"",requestId:"",cols:80,rows:24};
    expect(typedCommand(typed,"/a")).toEqual({file:"/node",args:["--x","/ccc.js","--env","A=1","codex","resume","id"],cwd:"/a",mode:"pty",env:{A:"b"}});
    const {args,env} = typedCommand(typed,"/a",{port:5,key:"k"});
    expect(args.slice(0,5)).toEqual(["--x","/ccc.js","--env","A=1","codex"]);
    expect(args.slice(-2)).toEqual(["resume","id"]);
    expect(args.join(" ")).toContain(":5/mcp");
    expect(env).toMatchObject({A:"b",CCC_AGENT_KEY:"k"});
    // What the user writes in the page reaches the CLI. Codex gets it through a program of CCC, which knows only a plain start.
    expect(env).not.toHaveProperty("CCC_LINKED_CODEX");
    expect(typedCommand({...typed,words:[]},"/a",{port:5,key:"k"}).env).toMatchObject({CCC_LINKED_CODEX:expect.stringMatching(/^\/home\/ccc\/\.codex\/ccc-link\/.+\/run\.mjs$/)});
    expect(typedCommand({...typed,runtime:"claude",tool:"claude",words:["--continue"]},"/a",{port:5,key:"k"}).args)
        .toEqual(expect.arrayContaining([expect.stringMatching(/^--plugin-dir=\/home\/ccc\/\.claude\/ccc-link\//)]));
    expect(typedCommand({...typed,runtime:"shell",tool:"shell",words:[]},"/a",{port:5,key:"k"})).toMatchObject({args:["--x","/ccc.js","--env","A=1","shell"],env:{A:"b"}});
});

it("does not believe an answer from before an input about how much was typed", async () => {
    const {follow,session,say} = setup();
    await say(quiet());
    follow.type("a");
    follow.type("b");
    await vi.waitFor(() => expect(session.input).toHaveBeenLastCalledWith("b",1,2));
    // It was on its way while both were typed.
    await say(quiet({data:"x",cursor:1,sequence:0}));
    follow.type("c");
    await vi.waitFor(() => expect(session.input).toHaveBeenLastCalledWith("c",1,3));
    await say(quiet({data:"y",cursor:2,sequence:3}));
    await say(quiet({data:"z",cursor:3,sequence:7}));
    follow.type("d");
    await vi.waitFor(() => expect(session.input).toHaveBeenLastCalledWith("d",1,8));
});

it("types again what the terminal took for something it had already", async () => {
    const typed: string[] = [], refusals = [async () => ({duplicate:true}),async () => { throw new TerminalError("input-order",""); }];
    const {follow,session} = setup({input:vi.fn(async (data: string) => { const refuse = refusals.shift(); if (refuse) return refuse(); typed.push(data); return {}; })});
    follow.type("a");
    await vi.waitFor(() => expect(typed).toEqual(["a"]));
    expect(session.claim).toHaveBeenCalledTimes(2);
});

it("says that a program may still run if nobody can tell", async () => {
    const silent = setup({read:async () => { throw refused("undelivered"); }});
    expect(await silent.follow.outcome).toMatchObject({kind:"unknown"});
    expect(await setup({result:async () => ({state:"unknown"})}).last(quiet({exited:true}))).toEqual({kind:"unknown"});
    expect(await setup({result:async () => { throw refused("unconfirmed"); }}).last(quiet({exited:true}))).toMatchObject({kind:"unknown"});
    // The owner is gone. What it left behind says what became of the program.
    const absent = new TerminalError("owner-absent","");
    expect(await setup({result:async () => ({state:"unknown"})}).last(absent)).toEqual({kind:"unknown"});
    expect(await setup({result:async () => ({state:"lost"})}).last(absent)).toEqual({kind:"lost"});
    expect(await setup({result:async () => ({state:"exited",exitCode:3})}).last(absent)).toEqual({kind:"ended",code:3});
});

it("shows a picture as a new terminal would, whatever was switched on before", async () => {
    const program = headlessScreen({cols:20,rows:6},false);
    program.write("one\r\ntwo\r\n\x1b[31mthree\x1b[0m");
    const picture = await program.picture(), {say,shown} = setup();
    await say(quiet({picture,cursor:1,gap:true}));
    const draw = async (before: string) => {
        const term = new headless.Terminal({cols:20,rows:6,allowProposedApi:true});
        await new Promise<void>(done => term.write(before + shown.join("") + "\r\nfour\r\nfive\r\nsix\r\nseven",done));
        const {active} = term.buffer;
        return {modes:{...term.modes},type:active.type,x:active.cursorX,y:active.cursorY,lines:Array.from({length:6},(_,i) => active.getLine(active.baseY + i)?.translateToString(true))};
    };
    const fresh = await draw("");
    expect(fresh.lines).toContain("three");
    expect(await draw("\x1b[?1049h\x1b[2;4r\x1b[?6h\x1b[?1h\x1b=\x1b[4h\x1b[?7l\x1b[?1003h\x1b[?1006h\x1b[?1004h\x1b[?2004h\x1b[?25l\x1b(0\x1b[7mold")).toEqual(fresh);
    program.dispose();
});

it("reads many answers at once in no time, also if the end is cut off", () => {
    const answers = Array.from({length:60},(_,i) => `\x1b]4;${i};rgb:ffff/ffff/ffff\x07`).join(""), began = performance.now();
    expect(isAutomatic(answers)).toBe(true);
    expect(isAutomatic(answers + "\x1b]4;61;rgb:ff")).toBe(false);
    expect(isAutomatic(answers + "x")).toBe(false);
    expect(performance.now() - began).toBeLessThan(1000);
});

it("knows the commands of each tool, and that Codex names a profile with -p", () => {
    const opens: [string,string[]][] = [["codex",["-p","work"]],["codex",["-p","exec"]],["codex",["--search","resume","--last"]],["codex",["fix the exec call"]],["codex",["--","exec"]],
        ["claude",["fix it"]],["claude",["attach","x"]],["claude",["--model","opus"]],["claude",["--","-p"]],["opencode",["."]],["gemini",["-i","hi"]]];
    const ends: [string,string[]][] = [["claude",["mcp","list"]],["claude",["update"]],["codex",["mcp","list"]],["codex",["--search","exec","x"]],["codex",["-p","work","exec","x"]],
        ["codex",["login"]],["codex",["-V"]],["opencode",["models"]],["gemini",["-p","hi"]],["agy",["update"]]];
    expect(opens.filter(([tool,words]) => !staysOpen(tool,words))).toEqual([]);
    expect(ends.filter(([tool,words]) => staysOpen(tool,words))).toEqual([]);
});

function dying(more: {asked: number; ends?: number; replaced?: boolean}) {
    let time = 0, asked = 0, killed: number | undefined;
    const run = endProcess({
        exited:() => time >= (more.ends ?? Infinity) || killed !== undefined && time >= killed + 30,
        replaced:async () => { asked++; time += more.asked; return more.replaced === true; },
        jobGone:() => true, hangUp:() => undefined, kill:() => { killed = time; }, killJob:() => undefined,
        now:() => time, pause:async ms => { time += ms; },
    },1000);
    return run.then(done => ({done,asked,time,killed}));
}
it("asks at most once who has the number of a process while it waits for its end", async () => {
    expect(await dying({asked:5000,ends:200})).toEqual({done:true,asked:0,time:200,killed:undefined});
    expect(await dying({asked:3000})).toMatchObject({done:true,asked:1,killed:4000});
    // Another program has it by now. It is not ours to end.
    expect(await dying({asked:100,replaced:true})).toMatchObject({done:true,asked:1,killed:undefined});
});

it("takes only an absence that lasts for one", () => {
    const gone = lastingAbsence(60);
    expect([gone(true,0),gone(true,59),gone(false,60),gone(true,61),gone(true,120),gone(true,121)]).toEqual([false,false,false,false,false,true]);
});

it("leaves the window as a new one if somebody else ended a program that had changed it", async () => {
    const {stdin,stdout} = process, before = Object.getOwnPropertyDescriptor(stdin,"setRawMode"), written: string[] = [];
    const quietly = [vi.spyOn(stdout,"write").mockImplementation(text => { written.push(String(text)); return true; }),
        vi.spyOn(stdin,"resume").mockReturnValue(stdin),vi.spyOn(stdin,"pause").mockReturnValue(stdin)];
    Object.defineProperty(stdin,"setRawMode",{value:() => stdin,configurable:true});
    try {
        await inWindow(window => ({type() { /* nobody types */ },resized() { /* always the same */ },leave() { /* it ends by itself */ },
            outcome:window.write("\x1b[?1h\x1b=\x1b[?1003h\x1b[?1004h\x1b[?2004h\x1b[?2031h\x1b[>4;2m").then(() => ({kind:"stopped" as const}))}),
        () => ({closed:async () => undefined,told:async () => undefined}));
    } finally {
        for (const one of quietly) one.mockRestore();
        if (before) Object.defineProperty(stdin,"setRawMode",before); else delete (stdin as {setRawMode?: unknown}).setRawMode;
    }
    const used = new headless.Terminal({allowProposedApi:true}), fresh = new headless.Terminal({allowProposedApi:true});
    await new Promise<void>(done => used.write(written.join(""),done));
    expect(used.modes).toEqual(fresh.modes);
    // The terminal of this test knows nothing of these two.
    expect(written.at(-1)).toContain("\x1b[?2031l");
    expect(written.at(-1)).toContain("\x1b[>4m");
});
