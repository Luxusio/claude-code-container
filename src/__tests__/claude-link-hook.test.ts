// The part of CCC that runs inside of Claude Code, with a stand-in for Claude Code and for the CCC server.
import { expect, it, vi } from "vitest";

type Handler = ($: unknown, e: Record<string,unknown>, next: (e: unknown) => unknown) => Promise<unknown>;
// Claude Code compiles it, with types that only it has.
const path = "../../scripts/claude-link/hooks/register.ts";
async function claude() {
    const {register} = await import(path) as {register(on: (name: string, ...rest: [Handler] | [object,Handler]) => void): void};
    const handlers = new Map<string,Handler>(), sent: {path: string; data: Record<string,unknown>}[] = [], orders: object[] = [], abort = vi.fn(() => Promise.resolve()), marks: string[] = [];
    const notes: string[] = [], rows: {toolUses: object[]}[] = [], tools = [{name:"ToolSearch",description:"",mcp:false},{name:"Skill",description:"",mcp:false}], commands: {name: string; description: string; source: string}[] = [{name:"help",description:"Help",source:"builtin"}];
    const settings: Record<string,unknown> = {}, disk: Record<string,string> = {};
    let tick = () => Promise.resolve(), away = false, status = 200, entered: (value: object) => void = () => undefined, broken: (error: Error) => void = () => undefined;
    const $ = {tool:{list:() => Promise.resolve(tools)},command:{list:() => Promise.resolve(commands)},session:{messages:() => Promise.resolve(rows),
        append:({message}: {message: {type: string; name?: string; content: {text: string}[]}}) => { if (message.type === "system") marks.push(message.name!); else notes.push(message.content[0].text); return Promise.resolve({}); }},
        env:{get:(name: string) => Promise.resolve(name === "CLAUDE_CONFIG_DIR" ? undefined : name === "HOME" ? "/home/u" : name)},settings:{read:({key}: {key: string}) => Promise.resolve(settings[key])},
        fs:{read:(path: string) => path in disk ? Promise.resolve(disk[path]) : Promise.reject(new Error("missing")),list:(folder: string) => {
            const names = new Map(Object.keys(disk).filter(p => p.startsWith(folder + "/")).map(p => p.slice(folder.length + 1).split("/")).map(([name,...rest]) => [name,rest.length ? "directory" : "file"]));
            return names.size ? Promise.resolve([...names].map(([name,kind]) => ({name,kind}))) : Promise.reject(new Error("missing"));
        }},turn:{abort},clock:{every:(_ms: number, run: () => Promise<void>) => { tick = run; },sleep:(ms: number) => new Promise(done => setTimeout(done,ms))},
        prompt:{submit:() => new Promise((done,fail) => { entered = done; broken = fail; })},
        http:{fetch:(url: string, {body}: {body: string}) => {
            const path = url.split("/link/")[1];
            if (away) return Promise.reject(new Error("away"));
            sent.push({path,data:JSON.parse(body) as Record<string,unknown>});
            return Promise.resolve({status,text:JSON.stringify(path === "next" ? orders.shift() ?? {op:"none"} : {})});
        }}};
    register((name,...rest) => { handlers.set(name,rest.at(-1) as Handler); });
    const event = (name: string, e = {}, next: (e: unknown) => unknown = () => undefined) => handlers.get(name)!($,e,next);
    await event("session.start");
    return {$,settings,disk,notes,marks,rows,tools,commands,sent,abort,event,tick:() => tick(),order:(o: object) => { orders.push(o); },enter:() => { entered({}); },drop:() => { entered({drop:"busy"}); },fail:() => { broken(new Error("x")); },away(is: boolean) { away = is; },answers(with_: number) { status = with_; }};
}
const prompt = {op:"prompt",ids:["m1"],text:"일",asUser:true};

it("reports the end of a turn again before it asks for the next message", async () => {
    const c = await claude();
    await c.event("turn.start",{turnId:"t1"});
    c.away(true); await c.event("turn.complete",{turnId:"t1",answer:"답",reason:"answer"}); await c.tick();
    c.away(false); await c.tick();
    expect(c.sent).toEqual([{path:"begun",data:{}},{path:"ended",data:{turn:"t1",answer:"답",reason:"answer"}},{path:"next",data:{busy:false}}]);
    await c.tick(); expect(c.sent.filter(s => s.path === "ended")).toHaveLength(1);
});

it("tells at once that a turn has begun which CCC did not hand over", async () => {
    const c = await claude(), begun = () => c.sent.filter(s => s.path === "begun").length;
    await c.event("turn.start",{turnId:"typed"}); expect(begun()).toBe(1);
    await c.event("turn.complete",{turnId:"typed",answer:"",reason:"answer"});
    c.order(prompt); await c.tick(); c.enter(); await c.event("turn.start",{turnId:"given"}); expect(begun()).toBe(1);
});

it("stops a turn that the user stopped before it began, and only that one", async () => {
    const c = await claude();
    c.order(prompt); c.order({op:"stop"}); await c.tick(); await c.tick();
    expect(c.abort).not.toHaveBeenCalled(); c.enter();
    await c.event("turn.start",{turnId:"t1"}); expect(c.abort).toHaveBeenCalledWith({turnId:"t1"});
    await c.event("turn.complete",{turnId:"t1",answer:"",reason:"aborted"}); await c.event("turn.start",{turnId:"t2"});
    expect(c.abort).toHaveBeenCalledTimes(1);
});

it("leaves a mark in the conversation where the user stopped a turn, and none where nothing was stopped", async () => {
    const c = await claude();
    await c.event("turn.start",{turnId:"t1"}); c.order({op:"stop"}); await c.tick(); await new Promise(done => setTimeout(done,0));
    expect(c.marks).toEqual(["ccc-link.stopped"]);
    c.abort.mockRejectedValueOnce(new Error("The turn has ended")); c.order({op:"stop"}); await c.tick(); await new Promise(done => setTimeout(done,0));
    expect(c.marks).toHaveLength(1);
});

it("ends the command of a turn that the user stopped, and only then the turn. A command of an agent in the background goes on", async () => {
    const c = await claude(), soon = () => new Promise(done => setTimeout(done,0));
    let over: (value: object) => void = () => undefined;
    await c.event("turn.start",{turnId:"t1"});
    const command = c.event("tool.call",{tool:"Bash",command:"python long.py"},() => new Promise(done => { over = done; })), agents = vi.fn();
    void c.event("tool.call",{tool:"Bash",command:"python other.py",agentId:"a1"},() => new Promise(() => undefined)).then(agents);
    c.order({op:"stop"}); await c.tick();
    expect(await command).toEqual({deny:"The user stopped this command."});
    await soon(); expect(c.abort).not.toHaveBeenCalled();
    over({deny:"aborted"}); await soon(); expect(c.abort).toHaveBeenCalledWith({turnId:"t1"}); expect(agents).not.toHaveBeenCalled();
});

it("ends a turn also when its command does not end, and leaves one alone that ended by itself", async () => {
    const c = await claude();
    await c.event("turn.start",{turnId:"t1"});
    expect(await c.event("tool.call",{tool:"Bash",command:"true"},() => Promise.resolve({result:"ok"}))).toEqual({result:"ok"});
    void c.event("tool.call",{tool:"Bash",command:"stuck"},() => new Promise(() => undefined));
    c.order({op:"stop"}); await c.tick(); await vi.waitFor(() => { expect(c.abort).toHaveBeenCalledTimes(1); },3000);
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

it("tells the output style and the agents of the user, because Claude Code does not for a prompt of a plugin", async () => {
    const c = await claude(), ask = async () => { c.order(prompt); await c.tick(); c.enter(); };
    c.tools.push({name:"Agent",description:"",mcp:false}); c.settings.outputStyle = "사투리";
    c.disk["/home/u/.claude/output-styles/one.md"] = "---\r\nname: 사투리\r\ndescription: x\r\n---\r\n사투리로 답합니다\r\n";
    c.disk["/home/u/.claude/agents/team/검토자.md"] = "---\ndescription: >\n  코드를\n  검토합니다\n---\n일"; c.disk["/home/u/.claude/agents/b.md"] = '---\nname: 시험\ndescription: "내 것"\n---\n';
    c.disk[".claude/agents/b.md"] = "---\nname: 시험\ndescription: 프로젝트의 것\n---\n"; c.disk["/home/u/.claude/agents/메모.md"] = "아무 글";
    await ask();
    expect(c.notes).toEqual(["The user chose this output style for all your answers: 사투리\n사투리로 답합니다\nAgent types of the user, for the Agent tool:\n- 시험: 프로젝트의 것\n- 검토자: 코드를 검토합니다"]);
    c.rows.push({toolUses:[]}); await ask(); expect(c.notes).toHaveLength(1);
    // One of Claude Code itself is in no file.
    c.settings.outputStyle = "Explanatory"; await ask(); expect(c.notes[1]).toBe("The user chose this output style for all your answers: Explanatory");
    c.settings.outputStyle = "default"; await ask(); expect(c.notes).toHaveLength(2);
});

it("hands a prompt over although links among the agents lead back up, or the list never comes", async () => {
    const c = await claude(), submit = vi.spyOn(c.$.prompt,"submit");
    let looked = 0;
    c.tools.push({name:"Agent",description:"",mcp:false});
    const list = vi.spyOn(c.$.fs,"list").mockImplementation(() => {
        // Without an end it would go on for ever.
        if (++looked > 5000) throw new Error("no end");
        return Promise.resolve([{name:"a",kind:"directory"},{name:"b",kind:"directory"},{name:"x.md",kind:"file"}]);
    });
    vi.spyOn(c.$.fs,"read").mockResolvedValue("---\nname: 시험\ndescription: 내 것\n---\n");
    c.order(prompt); await c.tick();
    expect(submit).toHaveBeenCalledTimes(1); expect(looked).toBeLessThanOrEqual(100);
    expect(c.notes).toEqual(["Agent types of the user, for the Agent tool:\n- 시험: 내 것"]);
    let come!: (entries: never[]) => void;
    list.mockImplementation(() => new Promise(done => { come = done; }));
    vi.useFakeTimers({toFake:["Date"]});
    try {
        c.order(prompt); const asked = c.tick();
        await new Promise(done => setTimeout(done,0)); await c.tick();
        expect(submit).toHaveBeenCalledTimes(1);
        vi.setSystemTime(Date.now() + 6000); await c.tick(); await asked;
        expect(submit).toHaveBeenCalledTimes(2);
        // What comes now would stand behind the prompt.
        c.commands.push({name:"late",description:"",source:"plugin"}); come([]); await new Promise(done => setTimeout(done,0));
        expect(c.notes).toHaveLength(1);
    } finally { vi.useRealTimers(); }
});

it("tells an output style again that the user comes back to", async () => {
    const c = await claude();
    for (const style of ["A","B","A","A"]) { c.settings.outputStyle = style; c.order(prompt); await c.tick(); c.enter(); c.rows.push({toolUses:[]}); }
    expect(c.notes.map(note => note.at(-1))).toEqual(["A","B","A"]);
});
