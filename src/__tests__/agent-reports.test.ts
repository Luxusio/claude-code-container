// What a session reported or was told must not get lost: tasks that stop, long messages, questions, cancellations, the rule for commits.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { expect, it, vi } from "vitest";
import { fitsContext, promptContext, senders, unasked } from "../agent/adapters/native.js";
import { coordinator, parseCoordinator, type SavedCoordinator } from "../agent/adapters/server.js";
import { createRegistry } from "../agent/application/registry.js";
import { askTool } from "../agent/domain/assignment.js";
import { commitRule } from "../agent/domain/commits.js";
import { AgentError, type Provider } from "../agent/domain/session.js";
import type { Delivered } from "../agent/domain/message.js";
import type { AgentHost, TerminalRequest } from "../agent/ports/host.js";
import { briefing, initial } from "../thread/domain/index.js";

const fits = (list: Delivered[], provider: "claude" | "codex" | "antigravity") => fitsContext(provider,promptContext(list,99));
async function working(provider: "claude" | "codex" = "claude") {
    const clock = {now:1e12}, stop = vi.fn(), reports = {keep:vi.fn(),give:vi.fn(),given:vi.fn(),read:vi.fn(),drop:vi.fn()};
    const host = {id:randomUUID,now:() => clock.now,notify() {},changed:() => true,keep() {},launch:() => () => undefined,stop,reports,
        terminal:({provider,parent,environment,requestId}: TerminalRequest) => Promise.resolve(registry.open(provider,parent,environment,requestId))} as unknown as AgentHost;
    const registry = createRegistry(host), id = await registry.begin({provider,task:"일",mode:"terminal",environment:"local",request:"r1",work:{} as never});
    registry.heard(id,"UserPromptSubmit");
    clock.now += 1000;
    return {registry,id,clock,stop,reports};
}

it("asks about a task that stopped again if the question could not be stored", async () => {
    const {registry,id,clock} = await working(), listener = vi.fn(() => { throw new Error("disk full"); });
    registry.watch(listener);
    registry.stopping(id,false,undefined,fits);
    expect(() => registry.stopping(id,false,undefined,fits)).toThrow("disk full");
    listener.mockImplementation(() => undefined as never);
    clock.now += 60 * 60_000;
    registry.look();
    expect(registry.notifications()).toMatchObject([{kind:"input",own:true,status:"new"}]);
});

it("shows the user a task without a result each time it stops, also one that went on for its jobs", async () => {
    const {registry,id} = await working(), open = () => registry.notifications().filter(n => n.status === "new").length;
    registry.stopping(id,false,undefined,fits); registry.stopping(id,false,undefined,fits); expect(open()).toBe(1);
    for (let i = 0; i < 3; i++) { registry.heard(id,"UserPromptSubmit"); expect(open()).toBe(0); registry.stopping(id,false,undefined,fits); expect(open()).toBe(1); }
});

it("tells an agent that stops to read an answer that is too long to be handed over, once", async () => {
    const {registry,id} = await working("codex"), question = registry.attention(id,"input","무엇을 할까요?");
    expect(registry.stopping(id,false,undefined,fits)).toEqual({wait:question});
    registry.respond(question,"가".repeat(4000));
    const answer = registry.stopping(id,false,question,fits);
    expect(answer).toEqual({messages:[],left:1});
    expect(promptContext(answer.messages!,answer.left!)).toMatch(/^1 waiting messages did not fit here.*read_agent_inbox/);
    expect(registry.stopping(id,false,undefined,fits).messages).toBeUndefined();
});

it("does not count questions whose user went on in the terminal", async () => {
    const {registry,id,clock} = await working();
    for (let i = 0; i < 12; i++) { registry.attention(id,"input","질문 " + i); clock.now += 1000; registry.heard(id,"UserPromptSubmit","",true); clock.now += 1000; }
    for (let i = 0; i < 8; i++) registry.attention(id,"input","새 질문 " + i);
    expect(() => registry.attention(id,"input","하나 더")).toThrow(/not answered/);
});

it("asks for the end of a cancelled task until it is seen", async () => {
    const {registry,id,clock,stop} = await working();
    registry.cancel(undefined,id); expect(stop).toHaveBeenCalledTimes(1);
    registry.cancel(undefined,id); expect(stop).toHaveBeenCalledTimes(2);
    registry.look(); expect(stop).toHaveBeenCalledTimes(2);
    clock.now += 30_000; registry.look(); expect(stop).toHaveBeenCalledTimes(3);
    registry.close(id); clock.now += 30_000; registry.look(); expect(stop).toHaveBeenCalledTimes(3);
});

it("forgets the input of a task whose terminal never opened", async () => {
    const {registry,id,reports} = await working();
    registry.close(id,"never"); expect(reports.drop).toHaveBeenCalledWith(id);
});

it("knows who heard the rule for commits after a restart and in a later session of the conversation", () => {
    let on = true;
    const first = commitRule(() => on);
    first.text("s1"); first.conversation("s1","talk");
    on = false;
    const second = commitRule(() => on,JSON.parse(JSON.stringify(first.saved())) as Record<string,string>);
    // Its first prompt and its conversation are reported at the same time.
    expect(second.text("s2")).toBe(""); second.conversation("s2","talk");
    expect(second.text("s2")).toContain("turned off"); expect(second.text("s2")).toBe(""); expect(second.saved()).toEqual({});
    const third = commitRule(() => on,first.saved()); expect(third.text("s1")).toContain("turned off");
});

it("demands no tool of an agent that would stop it with a question", () => {
    const state = {...initial(),decisions:Array.from({length:2},(_,i) => ({id:"d" + i,topic:"x" + i,text:"y",by:"t",at:1}))};
    const said = [senders,promptContext([{id:"m",from:"ccc",text:"x"}],2),briefing(state,{main:true,keys:[],confined:false},true,undefined),briefing(state,{main:false,keys:[],confined:false},true,undefined)].join("\n");
    const demanded = [...new Set(said.match(/\b[a-z]+(?:_[a-z]+)+\b/g))];
    expect(demanded).toEqual(expect.arrayContaining(["read_agent_inbox","report_agent_message","thread_start",askTool]));
    expect(demanded.filter(tool => !unasked.includes(tool))).toEqual([]);
});

async function serve(around: Parameters<typeof coordinator>[3], saved?: SavedCoordinator) {
    let stored: SavedCoordinator | undefined;
    const host = coordinator(() => () => undefined,20000,{saved,save(state) { stored = parseCoordinator(JSON.parse(JSON.stringify(state))); },resume:() => () => undefined},around);
    host.server.listen(0,"127.0.0.1");
    await once(host.server,"listening");
    const url = "http://127.0.0.1:" + (host.server.address() as {port: number}).port;
    return {host,stored:() => stored,post:(key: string, path: string, body: object, signal?: AbortSignal) => fetch(url + path,{method:"POST",headers:{Authorization:"Bearer " + key},body:JSON.stringify(body),signal})};
}

it("takes a report of a turn once, however often it comes", async () => {
    const link = vi.fn(() => Promise.resolve(undefined)), {host,post} = await serve({main:{is:() => Promise.resolve(true),tools() {},context:() => "",link}}), {key} = host.open("claude");
    try {
        const end = {turn:"t1",answer:"a",reason:"answer"};
        // A disk that is full now may have room later, words that nobody understands stay as they are.
        link.mockRejectedValueOnce(new Error("disk full")); expect((await post(key,"/link/ended",end)).status).toBe(503);
        link.mockRejectedValueOnce(new AgentError("invalid","No.")); expect((await post(key,"/link/ended",end)).status).toBe(400); link.mockClear();
        for (let i = 0; i < 2; i++) expect((await post(key,"/link/ended",end)).status).toBe(200);
        expect(link).toHaveBeenCalledTimes(1);
        await post(key,"/link/ended",{...end,turn:"t2"}); expect(link).toHaveBeenCalledTimes(2);
    } finally { host.shutdown(); }
});

it("keeps a question that the CLI asked while its last request still waited", async () => {
    const {host,post} = await serve({}), {id,key} = host.open("claude"), gone = new AbortController();
    try {
        const next = post(key,"/link/next",{busy:false},gone.signal).catch(() => undefined);
        await vi.waitFor(() => { expect(host.said.read(id).listens).toBe(true); });
        const asking = post(key,"/asking",{id:randomUUID(),tool:"Bash",about:{}},gone.signal).catch(() => undefined);
        await vi.waitFor(() => { expect(host.asks.read(id)).toHaveLength(1); });
        // Something wakes the request, but there is nothing to begin a turn with.
        host.registry.send(undefined,id,"나중에 읽을 글");
        await new Promise(done => setTimeout(done,100));
        expect(host.asks.read(id)).toHaveLength(1);
        gone.abort(); await Promise.all([next,asking]);
    } finally { host.shutdown(); }
});

it("keeps the question of a helper while the agent that started it rests, until the helper ends", async () => {
    const {host,post} = await serve({}), {id,key} = host.open("claude"), gone = new AbortController(), next = () => post(key,"/link/next",{busy:false},gone.signal).catch(() => undefined);
    const ask = (agent?: string) => { const own = randomUUID(); void post(key,"/asking",{id:own,tool:"Bash",about:{},agent},gone.signal).catch(() => undefined); return own; };
    try {
        await post(key,"/subagent",{event:"SubagentStart",id:"h1",type:"Explore"});
        const helper = ask("h1"), own = ask(), left = ask("h0");
        await vi.waitFor(() => { expect(host.asks.read(id)).toHaveLength(3); });
        void next(); await vi.waitFor(() => { expect(host.asks.read(id).map(a => a.id)).toEqual([helper]); }); expect(own).not.toBe(left);
        await post(key,"/subagent",{event:"SubagentStop",id:"h1",type:"Explore"}); expect(host.asks.read(id)).toEqual([]);
    } finally { gone.abort(); host.shutdown(); }
});

it("wakes a session of an automation twice for the same messages, and again when there is a new one", async () => {
    const {host,post} = await serve({}), {id,key} = host.open("claude",undefined,undefined,undefined,undefined,{origin:"automation"});
    const woken = async () => { const gone = AbortSignal.timeout(150); return await post(key,"/link/next",{busy:false},gone).then(r => r.json()).then((o: {op: string}) => o.op === "prompt",() => false); };
    try {
        expect(await woken()).toBe(false); await vi.waitFor(() => { expect(host.said.read(id).listens).toBe(true); });
        for (const text of ["하나","둘"]) {
            // The server notices a little later that the last request is gone.
            await new Promise(done => setTimeout(done,100));
            host.registry.send(undefined,id,text);
            expect([await woken(),await woken(),await woken(),await woken()]).toEqual([true,true,false,false]);
        }
    } finally { host.shutdown(); }
});

it("gives Claude a path as words, and says before anything is sent that a command belongs into the terminal", async () => {
    const {host,post} = await serve({}), claude = host.open("claude"), codex = host.open("codex");
    try {
        for (const {id} of [claude,codex]) host.said.asked(id,true);
        for (const text of ["/compact","/plugin:skill 하나","/검토 하나","  /help"]) expect(() => { host.said.say(claude.id,randomUUID(),text); }).toThrow(expect.objectContaining({code:"is-command"}));
        expect(host.said.read(claude.id).said).toEqual([]);
        for (const text of ["/home/me/a.ts 를 고쳐 줘","/가격/표 가 이상해","// 주석","/a.txt"]) {
            const own = randomUUID(); host.said.say(claude.id,own,text); host.said.say(claude.id,own,text);
            const order = await (await post(claude.key,"/link/next",{busy:false})).json() as {text: string};
            expect(order.text).toBe("Message: " + text); await post(claude.key,"/link/entered",{ids:[own]});
        }
        // The one of Codex reads everything as words.
        const own = randomUUID(); host.said.say(codex.id,own,"/compact"); expect(await (await post(codex.key,"/link/next",{busy:false})).json()).toMatchObject({text:"/compact"});
        await post(codex.key,"/link/refused",{ids:[own]}); expect(host.said.read(codex.id).said).toMatchObject([{reach:"refused"}]);
        await post(codex.key,"/link/refused",{ids:[own],unsure:true}); expect(host.said.read(codex.id).said).toMatchObject([{reach:"unsure"}]);
    } finally { host.shutdown(); }
});

it("tells tasks and decisions each for itself, and notes only what went out", async () => {
    const heard: string[] = [], long = "일".repeat(9000);
    let tasks = long;
    const {host,post} = await serve({tasks:{tools() {},briefing:() => tasks},threads:{tools() {},wakes:() => false,goesOn:() => false,briefing:(_s,_first,room) => { if (!room("결정")) return undefined; heard.push("결정"); return "결정"; }}});
    try {
        const {key} = host.open("codex"), prompt = async () => (await (await post(key,"/inbox",{confirm:true})).json() as {context: string}).context;
        expect(await prompt()).toBe("결정");
        tasks = "일"; expect(await prompt()).toBe("일\n결정"); expect(heard).toHaveLength(2);
    } finally { host.shutdown(); }
});

it("takes the longest report that its own tools allow", async () => {
    const {host,post} = await serve({}), {key} = host.open("claude");
    try { expect(await (await post(key,"/mcp",{jsonrpc:"2.0",id:1,method:"ping",params:{x:"\n".repeat(100_000)}})).text()).not.toContain("Invalid or unavailable"); } finally { host.shutdown(); }
});

it("lists no helper for the end of a request that Claude made for itself", async () => {
    const {registry,id} = await working(), helpers = () => registry.list().find(s => s.id === id)?.subagents ?? [];
    registry.subagent(id,"compact","","ended"); expect(helpers()).toEqual([]);
    registry.subagent(id,"h1","Explore","ended"); expect(helpers()).toEqual([{id:"h1",type:"Explore",state:"ended"}]);
    registry.subagent(id,"h2","","running"); registry.subagent(id,"h2","","ended"); expect(helpers()).toHaveLength(2);
});

it("no longer waits for the answer to a helper that has ended", async () => {
    const {registry,id} = await working(), state = () => registry.list().find(s => s.id === id)?.activity?.state, tool = (key: string, agent?: string) => ({key,...(agent ? {agent} : {})});
    registry.subagent(id,"h1","Explore","running");
    registry.heard(id,"PermissionRequest","",false,tool("a","h1")); registry.heard(id,"PermissionRequest","",false,tool("b"));
    registry.subagent(id,"h1","Explore","ended"); expect(state()).toBe("waiting");
    registry.heard(id,"PostToolUse","",false,tool("b")); expect(state()).toBe("working");
    registry.heard(id,"PermissionRequest","",false,tool("c","h2")); registry.subagent(id,"h1","Explore","ended"); expect(state()).toBe("waiting");
    registry.subagent(id,"h2","Explore","ended"); expect(state()).toBe("working");
});
