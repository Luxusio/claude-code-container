// A session in the user's own terminal beside the page: who types, what an answer that got lost means, and how it ends.
import { expect, it, vi } from "vitest";
import { typedCommand } from "../server/composition/typed-session.js";
import { attached, type HeldSession, type Reading } from "../terminal/application/attached.js";
import { isAutomatic } from "../terminal/domain/automatic.js";
import { staysOpen } from "../terminal/domain/held.js";
import { TerminalError } from "../terminal/domain/session.js";

const quiet = (more: Partial<Reading> = {}): Reading => ({data:"",cursor:0,gap:false,owner:true,lease:1,sequence:0,exited:false,...more});
/** A session whose readings the test gives one by one. */
function setup(more: Partial<HeldSession> = {}) {
    const answers: ((r: Reading | Error) => void)[] = [], typed: string[] = [], shown: string[] = [];
    let lease = 1;
    const session: HeldSession = {
        read:vi.fn(() => new Promise<Reading>((done,fail) => { answers.push(r => { if (r instanceof Error) fail(r); else done(r); }); })),
        claim:vi.fn(async () => ({lease:++lease})),
        input:vi.fn(async (data: string) => { typed.push(data); }),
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
    const {follow,session} = setup({input:vi.fn(async (data: string) => { sent.push(data); const e = results.shift(); if (e) throw e; }),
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

it("runs the typed command again and adds the link of the server before the words of the user", () => {
    const typed = {program:["/node","--x","/ccc.js"],folder:"/a",before:["--env","A=1"],tool:"codex",words:["resume","id"],runtime:"codex",profile:"default",env:{A:"b"},
        client:"",requestId:"",cols:80,rows:24};
    expect(typedCommand(typed,"/a")).toEqual({file:"/node",args:["--x","/ccc.js","--env","A=1","codex","resume","id"],cwd:"/a",mode:"pty",env:{A:"b"}});
    const {args,env} = typedCommand(typed,"/a",{port:5,key:"k"});
    expect(args.slice(0,5)).toEqual(["--x","/ccc.js","--env","A=1","codex"]);
    expect(args.slice(-2)).toEqual(["resume","id"]);
    expect(args.join(" ")).toContain(":5/mcp");
    expect(env).toMatchObject({A:"b",CCC_AGENT_KEY:"k"});
    expect(typedCommand({...typed,runtime:"shell",tool:"shell",words:[]},"/a",{port:5,key:"k"})).toMatchObject({args:["--x","/ccc.js","--env","A=1","shell"],env:{A:"b"}});
});
