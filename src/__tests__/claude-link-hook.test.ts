// The part of CCC that runs inside of Claude Code, with a stand-in for Claude Code and for the CCC server.
import { expect, it, vi } from "vitest";

type Handler = ($: unknown, e: Record<string,unknown>, next: (e: unknown) => unknown) => Promise<unknown>;
// Claude Code compiles it, with types that only it has.
const path = "../../scripts/claude-link/hooks/register.ts";
async function claude() {
    const {register} = await import(path) as {register(on: (name: string, run: Handler) => void): void};
    const handlers = new Map<string,Handler>(), sent: {path: string; data: Record<string,unknown>}[] = [], orders: object[] = [], abort = vi.fn(() => Promise.resolve());
    const notes: string[] = [], rows: {toolUses: object[]; toolResults?: object[]}[] = [], tools = [{name:"ToolSearch",description:"",mcp:false},{name:"Skill",description:"",mcp:false}], commands: {name: string; description: string; source: string}[] = [{name:"help",description:"Help",source:"builtin"}];
    let tick = () => Promise.resolve(), away = false, status = 200, entered: (value: object) => void = () => undefined, broken: (error: Error) => void = () => undefined;
    const called = vi.fn((_input: object) => Promise.resolve({}));
    const $ = {tool:{list:() => Promise.resolve(tools),call:called},command:{list:() => Promise.resolve(commands)},session:{messages:() => Promise.resolve(rows),
        append:({message}: {message: {content: {text: string}[]}}) => { notes.push(message.content[0].text); return Promise.resolve({}); }},
        env:{get:(name: string) => Promise.resolve(name)},turn:{abort},clock:{every:(_ms: number, run: () => Promise<void>) => { tick = run; }},
        prompt:{submit:() => new Promise((done,fail) => { entered = done; broken = fail; })},
        http:{fetch:(url: string, {body}: {body: string}) => {
            const path = url.split("/link/")[1];
            if (away) return Promise.reject(new Error("away"));
            sent.push({path,data:JSON.parse(body) as Record<string,unknown>});
            return Promise.resolve({status,text:JSON.stringify(path === "next" ? orders.shift() ?? {op:"none"} : {})});
        }}};
    register((name,run) => { handlers.set(name,run); });
    const event = (name: string, e = {}) => handlers.get(name)!($,e,() => undefined);
    await event("session.start");
    return {called,notes,rows,tools,commands,sent,abort,event,tick:() => tick(),order:(o: object) => { orders.push(o); },enter:() => { entered({}); },drop:() => { entered({drop:"busy"}); },fail:() => { broken(new Error("x")); },away(is: boolean) { away = is; },answers(with_: number) { status = with_; }};
}
const prompt = {op:"prompt",ids:["m1"],text:"일",asUser:true};

it("reports the end of a turn again before it asks for the next message", async () => {
    const c = await claude();
    await c.event("turn.start",{turnId:"t1"});
    c.away(true); await c.event("turn.complete",{turnId:"t1",answer:"답",reason:"answer"}); await c.tick();
    c.away(false); await c.tick();
    expect(c.sent).toEqual([{path:"ended",data:{turn:"t1",answer:"답",reason:"answer",ago:expect.any(Number) as number}},{path:"next",data:{busy:false}}]);
    await c.tick(); expect(c.sent.filter(s => s.path === "ended")).toHaveLength(1);
});

it("stops a turn that the user stopped before it began, and only that one", async () => {
    const c = await claude();
    c.order(prompt); c.order({op:"stop"}); await c.tick(); await c.tick();
    expect(c.abort).not.toHaveBeenCalled(); c.enter();
    await c.event("turn.start",{turnId:"t1"}); expect(c.abort).toHaveBeenCalledWith({turnId:"t1"});
    await c.event("turn.complete",{turnId:"t1",answer:"",reason:"aborted"}); await c.event("turn.start",{turnId:"t2"});
    expect(c.abort).toHaveBeenCalledTimes(1);
});

it("is busy until the turn of a waiting prompt is over, although another turn ends before it", async () => {
    const c = await claude(), busy = async () => { await c.tick(); return c.sent.filter(s => s.path === "next").at(-1)!.data.busy; };
    // Claude was started with words of its own, whose turn has not begun.
    c.order(prompt); await c.tick();
    await c.event("turn.start",{turnId:"first"}); await c.event("turn.complete",{turnId:"first",answer:"",reason:"answer"});
    expect(await busy()).toBe(true);
    c.enter(); await new Promise(done => setTimeout(done,0));
    expect(await busy()).toBe(true);
    await c.event("turn.start",{turnId:"own"}); expect(await busy()).toBe(true);
    await c.event("turn.complete",{turnId:"own",answer:"",reason:"answer"}); expect(await busy()).toBe(false);
    // Its turn can begin before Claude says that it entered.
    c.order(prompt); await c.tick(); await c.event("turn.start",{turnId:"next"}); c.enter(); await new Promise(done => setTimeout(done,0));
    await c.event("turn.complete",{turnId:"next",answer:"",reason:"answer"}); expect(await busy()).toBe(false);
});

it("ends the command that Claude lets go on when CCC stops its turn, once, and no other one", async () => {
    const c = await claude(), left = (id: string) => ({toolUses:[],toolResults:[{result:{backgroundTaskId:id,backgroundedByTurnAbort:true}}]});
    const run = async (turnId: string, isStopped: boolean, reason = "aborted") => { await c.event("turn.start",{turnId}); if (isStopped) { c.order({op:"stop"}); await c.tick(); } await c.event("turn.complete",{turnId,answer:"",reason}); };
    c.rows.push({toolUses:[],toolResults:[{result:"text"},{result:{backgroundTaskId:"own"}}]}); await run("t1",true); expect(c.called).not.toHaveBeenCalled();
    // Another plugin ended the turn.
    c.rows.push(left("b1")); await run("t2",false); expect(c.called).not.toHaveBeenCalled();
    await run("t3",true); await run("t4",true);
    expect(c.called.mock.calls).toEqual([[{tool:"TaskStop",task_id:"b1"}]]);
});

it("reports every turn, also after it had nothing to report for a while", async () => {
    const c = await claude(), answers = () => c.sent.filter(s => s.path === "ended").map(s => s.data.answer);
    await c.tick(); await c.tick();
    for (const n of ["1","2"]) { await c.event("turn.start",{turnId:"t" + n}); await c.event("turn.complete",{turnId:"t" + n,answer:n,reason:"answer"}); await c.tick(); }
    expect(answers()).toEqual(["1","2"]);
});

it("keeps a report that CCC could not store, and gives up one that it refuses", async () => {
    const c = await claude(), end = (n: string) => c.event("turn.complete",{turnId:n,answer:n,reason:"answer"}), sent = () => c.sent.splice(0).map(s => s.path);
    c.answers(503); await end("1"); await c.tick(); expect(sent()).toEqual(["ended","ended"]);
    c.answers(200); await c.tick(); expect(sent()).toEqual(["ended","next"]);
    c.answers(400); await end("2"); c.answers(200); await c.tick(); expect(sent()).toEqual(["ended","next"]);
});

it("does not stop a later turn because of a prompt that never entered", async () => {
    const c = await claude();
    c.order(prompt); c.order({op:"stop"}); await c.tick(); await c.tick(); c.drop(); await new Promise(done => setTimeout(done,0));
    expect(c.sent.at(-1)).toEqual({path:"refused",data:{ids:["m1"]}});
    await c.event("turn.start",{turnId:"typed"}); expect(c.abort).not.toHaveBeenCalled();
});

it("does not say that Claude refused a prompt when nobody knows what became of it", async () => {
    const c = await claude();
    c.order(prompt); await c.tick(); await c.tick(); c.fail(); await new Promise(done => setTimeout(done,0));
    expect(c.sent.at(-1)).toEqual({path:"refused",data:{ids:["m1"],unsure:true}});
});

it("tells which tools and skills there are, because Claude Code does not for a prompt of a plugin", async () => {
    const c = await claude(), ask = async () => { c.order(prompt); await c.tick(); c.enter(); };
    await ask();
    expect(c.notes).toEqual([]);
    c.tools.push({name:"mcp__notes__add",description:"Saves a note\nLong text",mcp:true}); c.commands.push({name:"notes:notes",description:"Short notes",source:"plugin"});
    await ask();
    expect(c.notes).toEqual(["Further tools of this session. Load one with ToolSearch before you call it:\n- mcp__notes__add: Saves a note\nSkills of this session, to be used with the Skill tool:\n- notes:notes: Short notes"]);
    // Each one once, as long as the conversation is the same.
    c.rows.push({toolUses:[]}); await ask();
    expect(c.notes).toHaveLength(1);
    c.rows.length = 0; await ask();
    expect(c.notes).toHaveLength(2);
    // Once a tool was used, Claude Code has listed them itself.
    c.rows.push({toolUses:[{}]}); c.tools.push({name:"mcp__later__one",description:"",mcp:true}); await ask();
    expect(c.notes).toHaveLength(2);
});

it("recovers from a fast turn that completes before prompt.submit resolves, and clears a grace-window stop", async () => {
    let now = 10_000;
    const spy = vi.spyOn(Date,"now").mockImplementation(() => now);
    try {
        const c = await claude(), busy = async () => { await c.tick(); return c.sent.filter(s => s.path === "next").at(-1)!.data.busy; };
        c.order(prompt); await c.tick();
        await c.event("turn.start",{turnId:"fast"});
        await c.event("turn.complete",{turnId:"fast",answer:"ok",reason:"answer"});
        c.enter(); await new Promise(done => setTimeout(done,0));
        expect(await busy()).toBe(true);
        c.order({op:"stop"}); await c.tick();
        now += 3500;
        expect(await busy()).toBe(false);
        await c.event("turn.start",{turnId:"later"});
        expect(c.abort).not.toHaveBeenCalled();
    } finally { spy.mockRestore(); }
});

it("retries failed TaskStop on the next stopped turn and does not hang when TaskStop never resolves", async () => {
    let now = 20_000;
    const spy = vi.spyOn(Date,"now").mockImplementation(() => now);
    try {
        const c = await claude(), left = (id: string) => ({toolUses:[],toolResults:[{result:{backgroundTaskId:id,backgroundedByTurnAbort:true}}]});
        c.rows.push(left("b1"));
        c.called.mockRejectedValueOnce(new Error("busy")).mockResolvedValueOnce({isError:true}).mockResolvedValueOnce({});
        const stopTurn = async (turnId: string) => { await c.event("turn.start",{turnId}); c.order({op:"stop"}); await c.tick(); await c.event("turn.complete",{turnId,answer:"",reason:"aborted"}); };
        await stopTurn("t1");
        await stopTurn("t2");
        await stopTurn("t3");
        await stopTurn("t4");
        expect(c.called).toHaveBeenCalledTimes(3);

        // Hung TaskStop must time out via the clock loop and not leave turn.complete blocked.
        c.rows.push(left("b2"));
        c.called.mockImplementationOnce(() => new Promise(() => undefined));
        await c.event("turn.start",{turnId:"t5"});
        c.order({op:"stop"}); await c.tick();
        const finishing = c.event("turn.complete",{turnId:"t5",answer:"",reason:"aborted"});
        await new Promise(done => setTimeout(done,0));
        now += 6000;
        await c.tick();
        await finishing;
        expect(c.sent.some(s => s.path === "ended" && s.data.turn === "t5")).toBe(true);
        // Because b2 timed out, it is retried on a subsequent stopped turn.
        c.called.mockResolvedValueOnce({});
        await stopTurn("t6");
        expect(c.called.mock.calls.filter(([arg]) => (arg as {task_id?: string}).task_id === "b2")).toHaveLength(2);
    } finally { spy.mockRestore(); }
});

it("retries transient refused and entered reports before polling next", async () => {
    const c = await claude();
    c.order(prompt); await c.tick();
    c.answers(503);
    c.drop(); await new Promise(done => setTimeout(done,0));
    await c.tick();
    expect(c.sent.filter(s => s.path === "next")).toHaveLength(1);
    c.sent.length = 0;
    c.answers(200);
    await c.tick();
    expect(c.sent.map(s => s.path)).toEqual(["refused","next"]);
    expect(c.sent[1].data.busy).toBe(false);

    // Same for entered on 503
    c.sent.length = 0;
    c.order(prompt); await c.tick();
    c.answers(503);
    c.enter(); await new Promise(done => setTimeout(done,0));
    c.sent.length = 0;
    c.answers(200);
    await c.tick();
    expect(c.sent.map(s => s.path)).toEqual(["entered","next"]);
});

it("passes $ only to top-level functions and avoids setTimeout/setInterval globals", async () => {
    const {readFileSync} = await import("node:fs");
    const {resolve} = await import("node:path");
    const source = readFileSync(resolve("scripts/claude-link/hooks/register.ts"),"utf8");
    expect(source).not.toMatch(/\bset(?:Timeout|Interval)\b/);
    const split = source.indexOf("export const register");
    const topLevel = source.slice(0,split), registerBody = source.slice(split);
    const topFns = new Set([...topLevel.matchAll(/^(?:async\s+)?function\s+(\w+)\s*\(/gm)].map(m => m[1]));
    // No nested function or arrow inside register (other than the `on(...)` hook handlers themselves) may take `$` as a parameter.
    const withoutHandlers = registerBody.replace(/on\([^,]+,\s*async\s*\(\$,[^)]*\)\s*=>/g,"on(HANDLER)");
    expect(withoutHandlers).not.toMatch(/function\s+\w*\s*\([^()]*\$\b/);
    expect(withoutHandlers).not.toMatch(/\([^()]*\$\s*(?:[:,]|(?=\)))[^()]*\)\s*=>|(?:^|[^\w$.])\$\s*=>/);
    // Every call inside registerBody that passes `$` as an argument must target a top-level function.
    const inner = withoutHandlers.slice(withoutHandlers.indexOf("=>"));
    for (const [,callee] of inner.matchAll(/\b(\w+)\s*\(\s*\$\b/g)) expect(topFns.has(callee)).toBe(true);
});
