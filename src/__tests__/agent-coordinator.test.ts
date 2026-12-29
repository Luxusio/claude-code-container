import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { once } from "node:events";
import { coordinator } from "../agent/adapters/server.js";
import { envelope } from "../agent/adapters/rpc.js";
import { conversationIn, failureIn, finalText, nativeArguments } from "../agent/adapters/native.js";
import { runHook, type HookCommand } from "./helpers/hook-command.js";

let host: ReturnType<typeof coordinator>;
let url: string;
const cancel = vi.fn();
const jobs: { key: string; finish: (ok:boolean | undefined,result:string) => void }[] = [];
beforeEach(async () => {
    jobs.length = 0;
    cancel.mockClear();
    host = coordinator((key, _provider, _text, finish) => { jobs.push({key,finish}); return cancel; }, 100);
    host.server.listen(0, "127.0.0.1");
    await once(host.server, "listening");
    url = "http://127.0.0.1:" + (host.server.address() as {port:number}).port;
});
afterEach(() => host.shutdown());

function post(path: string, data: object, key = host.admin) {
    return fetch(url + "/" + path, {method: "POST", headers: {
        Authorization: "Bearer " + key, "Content-Type": "application/json", Accept: "application/json, text/event-stream",
    },body: JSON.stringify(data)});
}
const woken = vi.fn((_session: string, waiting: {id: string; from: string}[]) => waiting.some(m => m.id.startsWith("ended:")));
let goes: boolean | "damaged" = true;
/** Again, in a project whose sessions CCC may wake. */
async function awake() {
    host.shutdown();
    host = coordinator((key, _provider, _text, finish) => { jobs.push({key,finish}); return cancel; }, 100, undefined, {threads:{tools() {},briefing:() => "",wakes:woken,goesOn:() => { if (goes === "damaged") throw new Error("The threads cannot be read."); return goes; }}});
    host.server.listen(0,"127.0.0.1"); await once(host.server,"listening");
    url = "http://127.0.0.1:" + (host.server.address() as {port:number}).port;
    const a = await open();
    return {a,next:(ms = 300) => nextFor(a.key,ms)};
}
const nextFor = (key: string, ms: number) => fetch(url + "/link/next",{method:"POST",headers:{Authorization:"Bearer " + key,"Content-Type":"application/json"},body:JSON.stringify({busy:false}),signal:AbortSignal.timeout(ms)})
    .then(async r => ((await r.json()) as {op: string}).op,() => "nothing");
async function open() { return await (await post("open", {provider: "claude"})).json() as {id:string;key:string}; }
async function tool(key:string,name:string,args:object) {
    const res = await post("mcp",{jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}},key);
    const payload = await res.json() as {result:{content:{text:string}[];isError?:boolean}};
    if (payload.result.isError) throw new Error("rejected: " + payload.result.content[0].text);
    return JSON.parse(payload.result.content[0].text);
}

it("queues Korean text, signals the terminal and consumes once via the real prompt hook", async () => {
    const a = await open();
    const response = await post("notify",{},a.key);
    const reader = response.body!.getReader();
    await reader.read();
    expect(Buffer.from((await reader.read()).value!).toString()).toContain(": keepalive");
    const params = {message:envelope(a.id,"한글 입력 중 👋\n$(echo injected)")};
    expect((await post("a2a",{id:"1",jsonrpc:"2.0",method:"SendMessage",params})).ok).toBe(true);
    let frames = "";
    while (!frames.includes("data: inbox")) {
        const next = await reader.read();
        if (next.done) throw new Error("SSE ended before delivery");
        frames += Buffer.from(next.value).toString();
    }
    await reader.cancel();
    expect(await (await post("preview",{id:a.id})).json()).toMatchObject([{from:"operator"}]);
    expect(await (await post("list",{})).json()).toMatchObject([{queued:1,retrieved:0}]);
    const args = nativeArguments("claude",url);
    const hook = JSON.parse(args[args.indexOf("--settings")+1]).hooks.UserPromptSubmit[0].hooks[0];
    const run = () => runHook(hook,"",{CCC_AGENT_URL:url,CCC_AGENT_KEY:a.key});
    const message = JSON.parse((await run()).out).hookSpecificOutput.additionalContext;
    expect(message).toContain("한글 입력 중 👋");
    expect(message).toContain("$(echo injected)");
    expect(await run()).toEqual({out:"",code:0});
    expect(await (await post("list",{})).json()).toMatchObject([{retrieved:1,queued:0}]);
});

it("passes on the conversation that the prompt hook of either CLI reads from its standard input, and nothing else", async () => {
    const heard: unknown[] = [], host = coordinator(() => () => {},20000,undefined,{conversation:(...report) => heard.push(report)});
    host.server.listen(0,"127.0.0.1"); await once(host.server,"listening");
    const address = "http://127.0.0.1:" + (host.server.address() as {port: number}).port, id = "019a0b6e-3c1f-7d20-9a55-0242ac120002";
    const agent = host.open("claude");
    const run = (hook: HookCommand, input: object) => runHook(hook,input,{CCC_AGENT_URL:address,CCC_AGENT_KEY:agent.key});
    const claude = nativeArguments("claude",address), codex = nativeArguments("codex",address);
    const own = JSON.parse(claude[claude.indexOf("--settings") + 1]).hooks.UserPromptSubmit[1].hooks[0] as HookCommand;
    const given = codex.find(a => a.startsWith("hooks.UserPromptSubmit="))!, line: string = JSON.parse([...given.matchAll(/command=("(?:[^"\\]|\\.)*")/g)][1][1]);
    // Without arguments of its own the one of Claude is a line for a shell, too.
    if (!own.args) expect(line).toBe(own.command);
    // The fields that both CLIs document for this event.
    for (const hook of [own,{command:line}]) {
        expect(await run(hook,{session_id:id,transcript_path:"/x.jsonl",cwd:"/",hook_event_name:"UserPromptSubmit",prompt:"SECRET"})).toEqual({out:"",code:0});
        expect(heard.splice(0)).toEqual([[agent.id,id]]);
    }
    for (const session_id of ["--dangerous","$(id)",7]) expect(await run(own,{session_id})).toEqual({out:"",code:0});
    expect(heard).toEqual([]);
    host.shutdown();
});

it("accepts a caller-bound MCP spawn, feedback and result, with no sibling or admin access", async () => {
    const a = await open(), b = await open();
    const child = await tool(a.key,"spawn_agent",{provider:"codex",task:"review"});
    expect((await post("list",{},a.key)).status).toBe(403);
    expect((await post("mcp",{},"invalid")).status).toBe(403);
    await expect(tool(b.key,"cancel_agent",child)).rejects.toThrow();
    await expect(tool(b.key,"send_agent_message",{...child,message:"no"})).rejects.toThrow();
    await tool(jobs[0].key,"send_agent_message",{id:a.id,message:"확인 요청"});
    expect(await tool(a.key,"read_agent_inbox",{})).toMatchObject([{from:child.id,text:"확인 요청"}]);
    jobs[0].finish(true,"verified");
    expect(await tool(a.key,"get_agent_result",child)).toMatchObject({result:"verified",phase:"completed"});
    await expect(tool(b.key,"get_agent_result",child)).rejects.toThrow();
    expect((await post("inbox",{},jobs[0].key)).status).toBe(403);
    expect(await (await post("list",{})).json()).toContainEqual(expect.objectContaining({id:child.id,parent:a.id}));
});

it("asks several AIs the same once each, and wakes the one that asked when all have ended", async () => {
    const {a,next} = await awake(), request = {agents:["codex","antigravity","claude"],question:"어디에 저장할까요?",request_id:"019a0b6e-3c1f-7d20-9a55-0242ac120002"};
    expect(await next()).toBe("nothing");
    const {asked,next:then} = await tool(a.key,"ask_agents",request) as {asked: {agent: string; id: string}[]; next: string};
    expect(then).toContain("End your turn"); expect(jobs).toHaveLength(3);
    expect((await tool(a.key,"ask_agents",request) as {asked: unknown}).asked).toEqual(asked); expect(jobs).toHaveLength(3);
    // Nothing more fits now. That is said for this one, and nothing else is lost.
    expect((await tool(a.key,"ask_agents",{...request,agents:["codex"],request_id:"019a0b6e-3c1f-7d20-9a55-0242ac120003"}) as {asked: unknown[]}).asked).toEqual([{agent:"codex",not_asked:expect.stringContaining("3 active children")}]);
    jobs[0].finish(true,"서버"); jobs[1].finish(false,"Quota exceeded");
    expect(await next()).toBe("nothing");
    await expect(tool(jobs[2].key,"ask_agents",{...request,request_id:"019a0b6e-3c1f-7d20-9a55-0242ac120004"})).resolves.toEqual({asked:request.agents.map(agent => ({agent,not_asked:expect.stringContaining("may not create")}))});
    // What another session sent is no reason to go on before all are there.
    const other = await open(); host.registry.link(a.id,other.id,true); await tool(other.key,"send_agent_message",{id:a.id,message:"x"});
    expect(await next()).toBe("nothing");
    expect(host.registry.waiting(a.id).length).toBe(3); expect(woken.mock.lastCall![1]).toMatchObject([{from:other.id}]);
    jobs[2].finish(true,"브라우저");
    expect(await next()).toBe("prompt");
    expect(await tool(a.key,"get_agent_result",{id:asked[1].id,wait:true})).toMatchObject({provider:"antigravity",phase:"failed",result:"Quota exceeded"});
    expect(host.registry.notifications()).toEqual([]);
});

const ask = async (key: string, n: number, more = {}) => ((await tool(key,"ask_agents",{agents:["codex"],question:"x",request_id:"019a0b6e-3c1f-7d20-9a55-0242ac1200" + (30 + n),...more})) as {asked: {agent: string; id: string; not_asked?: string}[]}).asked;
const prompted = (key: string) => fetch(url + "/inbox",{method:"POST",headers:{Authorization:"Bearer " + key},body:JSON.stringify({confirm:true})}).then(async r => (await r.json()) as {context: string; ids: string[]});
const took = (key: string, ids: string[]) => fetch(url + "/received",{method:"POST",headers:{Authorization:"Bearer " + key},body:JSON.stringify({ids})});

it("gives the answers of other AIs a turn of their own, and again until they are read", async () => {
    const {a,next} = await awake(); expect(await next()).toBe("nothing");
    const [{id}] = await ask(a.key,1); jobs[0].finish(true,"서버");
    // The user wrote just then. Among their words the news would be passed over.
    expect((await prompted(a.key)).ids).toEqual([]);
    expect(await next()).toBe("prompt"); const first = await prompted(a.key);
    expect(first).toMatchObject({ids:["ended:" + id],context:expect.stringContaining("tell them in this turn")}); await took(a.key,first.ids);
    // CCC stopped before the answer was read.
    expect(await next()).toBe("prompt"); expect((await prompted(a.key)).ids).toEqual(first.ids);
    await tool(a.key,"get_agent_result",{id}); await vi.waitFor(() => { expect(host.registry.waiting(a.id)).toEqual([]); });
    expect(await next()).toBe("nothing");
});

it("does not hold one question back for another one, nor the answers for one that takes long", async () => {
    const now = vi.spyOn(Date,"now"); let at = 1e12; now.mockImplementation(() => at);
    try {
        const {a,next} = await awake(); expect(await next(100)).toBe("nothing");
        const [slow] = await ask(a.key,2,{agents:["antigravity"]}), [quick] = await ask(a.key,3); jobs[1].finish(true,"빠른 답");
        expect(await next()).toBe("prompt"); await tool(a.key,"get_agent_result",{id:quick.id}); jobs[0].finish(true,"x"); expect(await next()).toBe("prompt"); await tool(a.key,"get_agent_result",{id:slow.id});
        const both = await ask(a.key,4,{agents:["antigravity","codex"]}); jobs[3].finish(true,"답"); at += 80_000; expect(await next(100)).toBe("nothing");
        at += 10_000; expect(await next()).toBe("prompt"); await tool(a.key,"get_agent_result",{id:both[1].id}); expect(host.registry.result(a.id,both[0].id).phase).toBe("running");
    } finally { now.mockRestore(); }
});

it("says at once who could not be asked, and takes a question of several pages", async () => {
    const {a} = await awake(), asked = ask(a.key,5,{agents:["codex","claude"],question:"가".repeat(20_000)}); await vi.waitFor(() => { expect(jobs).toHaveLength(2); });
    jobs[0].finish(false,"codex is not installed on this computer.");
    expect(await asked).toEqual([{agent:"codex",not_asked:"codex is not installed on this computer."},{agent:"claude",id:expect.any(String)}]);
    await vi.waitFor(() => { expect(host.registry.waiting(a.id)).toEqual([]); });
});

it("still hands the messages over with a prompt when the threads of the project cannot be read", async () => {
    const {a} = await awake(); await nextFor(a.key,100); await ask(a.key,10); jobs[0].finish(true,"답"); await vi.waitFor(() => { expect(host.registry.waiting(a.id)).toHaveLength(1); });
    goes = "damaged"; try {
        const answer = await post("inbox",{confirm:true},a.key); expect([answer.status,await answer.text()]).toEqual([200,expect.stringContaining("ended:")]);
        expect((await tool(a.key,"list_child_agents",{}))).toBeDefined();
    } finally { goes = true; }
});

it("shows a session that only waits for other AIs as working, not as something to look at", async () => {
    const {a} = await awake(), state = () => host.registry.list().find(s => s.id === a.id)!.activity?.state;
    await ask(a.key,6); host.registry.heard(a.id,"UserPromptSubmit",undefined,true); host.registry.heard(a.id,"Stop"); expect(state()).toBe("working");
    jobs[0].finish(true,"답"); expect(state()).toBe("ready");
});

it("hands what was asked on to the session that goes on with the conversation", async () => {
    const {a} = await awake(), [read] = await ask(a.key,7), [unread] = await ask(a.key,8), [late] = await ask(a.key,9);
    jobs[0].finish(true,"gelesen"); await tool(a.key,"get_agent_result",{id:read.id}); await vi.waitFor(() => { expect(host.registry.waiting(a.id)).toEqual([]); });
    host.close(a.id); jobs[1].finish(true,"서버");
    const b = await open(); host.registry.carry(a.id,b.id); jobs[2].finish(undefined,"x");
    expect(host.registry.waiting(b.id).map(m => m.id)).toEqual(["ended:" + unread.id,"ended:" + late.id]);
    expect(await tool(b.key,"get_agent_result",{id:unread.id})).toMatchObject({result:"서버"});
    expect(await tool(b.key,"get_agent_result",{id:late.id})).toMatchObject({phase:"unknown",result:expect.stringContaining("interrupted")});
});

it("begins no turn for an end that the session knows already, nor for a terminal that was closed", async () => {
    const {a,next} = await awake(), start = async (more = {}) => (await tool(a.key,"spawn_agent",{provider:"codex",task:"일",...more}) as {id: string}).id;
    expect(await next()).toBe("nothing");
    const read = await start(), waited = tool(a.key,"get_agent_result",{id:read,wait:true}); jobs[0].finish(true,"끝");
    expect(await waited).toMatchObject({result:"끝"}); await vi.waitFor(() => { expect(host.registry.waiting(a.id)).toEqual([]); }); expect(await next()).toBe("nothing");
    const cancelled = await start(); await tool(a.key,"cancel_agent",{id:cancelled}); jobs[1].finish(false,"x"); expect(await next()).toBe("nothing");
    const {id} = host.open("codex",a.id); host.close(id); expect(await next()).toBe("nothing");
    // The answer came before the end that was asked for.
    const late = await start(); await tool(a.key,"cancel_agent",{id:late}); jobs[2].finish(true,"가".repeat(40000)); expect(await next()).toBe("prompt");
    expect(await tool(a.key,"get_agent_result",{id:late})).toMatchObject({phase:"completed",note:expect.stringContaining("left out its middle")});
});

it("tells a session that nothing will wake to wait for the answers", async () => {
    const {a,next} = await awake(); expect(await next()).toBe("nothing");
    goes = false; try { expect((await tool(a.key,"ask_agents",{agents:["codex"],question:"x",request_id:"019a0b6e-3c1f-7d20-9a55-0242ac120005"}) as {next: string}).next).toContain("wait"); } finally { goes = true; }
});

it("does not go on for its jobs without end while the user is away", async () => {
    const now = vi.spyOn(Date,"now"); let at = 1e12, woken = 0; now.mockImplementation(() => at);
    try {
        const {a,next} = await awake();
        for (let i = 0; i < 22; i++) { await tool(a.key,"spawn_agent",{provider:"codex",task:"일"}); jobs[i].finish(true,"끝"); at += 10_000; if (await next(100) === "prompt") woken++; await tool(a.key,"read_agent_inbox",{}); }
        expect(woken).toBe(20);
        const next20 = async (n: number) => (await tool(a.key,"ask_agents",{agents:["codex"],question:"x",request_id:"019a0b6e-3c1f-7d20-9a55-0242ac12000" + n}) as {next: string}).next;
        expect(await next20(6)).toContain("wait"); jobs[22].finish(true,"끝");
        host.registry.heard(a.id,"UserPromptSubmit",undefined,true); expect(await next20(7)).toContain("wakes"); jobs[23].finish(true,"끝");
        await tool(a.key,"spawn_agent",{provider:"codex",task:"일"}); jobs[24].finish(true,"끝"); expect(await next()).toBe("prompt");
    } finally { now.mockRestore(); }
});

it("lets the session of an automation go on for its jobs as often as any other", async () => {
    const now = vi.spyOn(Date,"now"); let at = 1e12, woken = 0; now.mockImplementation(() => at);
    try {
        await awake(); const {key} = host.open("claude",undefined,"local",undefined,undefined,{origin:"automation"});
        for (let i = 0; i < 22; i++) { await tool(key,"spawn_agent",{provider:"codex",task:"일"}); jobs[i].finish(true,"끝"); at += 10_000; if (await nextFor(key,100) === "prompt") woken++; await tool(key,"read_agent_inbox",{}); }
        expect(woken).toBe(20);
    } finally { now.mockRestore(); }
});

it("does not take the answer that a job still runs for one about its end", async () => {
    const {a,next} = await awake(), {id} = await tool(a.key,"spawn_agent",{provider:"codex",task:"일"}) as {id: string}, read = host.registry.result.bind(host.registry);
    // It ends while that answer is on its way.
    const result = vi.spyOn(host.registry,"result").mockImplementationOnce((...given) => { const running = {...read(...given)}; jobs[0].finish(true,"끝"); return running; });
    expect(await tool(a.key,"get_agent_result",{id})).toMatchObject({phase:"running"}); result.mockRestore();
    expect(await next()).toBe("prompt");
});

it("reads the answer, the conversation and the reason of a failure from what each CLI writes", () => {
    const agy = JSON.stringify({conversation_id:"c-1",status:"SUCCESS",response:"네"},null,2);
    expect([finalText("antigravity","Starting\n" + agy),conversationIn(agy)]).toEqual(["네","c-1"]);
    expect(failureIn("antigravity",JSON.stringify({status:"ERROR",response:"",error:"no login"}))).toBe("no login");
    const claude = JSON.stringify({type:"result",is_error:true,result:"Please run /login"});
    expect([finalText("claude",claude),failureIn("claude",claude)]).toEqual([undefined,"Please run /login"]);
    expect(failureIn("codex",[{type:"thread.started",thread_id:"t-1"},{type:"turn.failed",error:{message:"limit"}}].map(e => JSON.stringify(e)).join("\n"))).toBe("limit");
});

it("lets a run that is only asked change no files", () => {
    const given = {text:"묻기",mode:"job",reads:true} as const;
    expect(nativeArguments("codex","http://x",undefined,given)).toEqual(expect.arrayContaining(["--sandbox=read-only","--skip-git-repo-check"]));
    expect(nativeArguments("codex","http://x",undefined,given,[],{},true)).toContain('windows.sandbox="unelevated"'); expect(nativeArguments("codex","http://x",undefined,given,[],{},false).join(" ")).not.toContain("windows.sandbox");
    expect(nativeArguments("codex","http://x",undefined,{text:"일",mode:"job"})).not.toContain("--skip-git-repo-check");
    expect(nativeArguments("claude","http://x",undefined,given)).toEqual(expect.arrayContaining(["--permission-mode=dontAsk","--disallowedTools=Edit,Write,NotebookEdit"]));
    expect(nativeArguments("claude","http://x",undefined,{text:"일",mode:"job"}).join(" ")).not.toContain("--disallowedTools");
});

it("bounds active jobs and keeps cancellation pending until process exit", async () => {
    const task = {provider:"claude",text:"test"};
    const first = await (await post("spawn",task)).json() as {id:string};
    await post("spawn",task); await post("spawn",task);
    expect((await post("spawn",task)).status).toBe(400);
    await post("cancel",first);
    expect(cancel).toHaveBeenCalledOnce();
    expect(await (await post("result",first)).json()).toMatchObject({phase:"cancelling"});
    jobs[0].finish(false,"interrupted");
    expect(await (await post("result",first)).json()).toMatchObject({phase:"cancelled"});
    expect((await post("spawn",task)).ok).toBe(true);
});

it("keeps the answer of a job that ended by itself after nobody could stop it", async () => {
    const job = await (await post("spawn",{provider:"claude",text:"test"})).json() as {id:string};
    await post("cancel",job);
    jobs.at(-1)!.finish(true,"done after all");
    expect(await (await post("result",job)).json()).toMatchObject({phase:"completed",result:"done after all"});
    expect(host.registry.outcome(job.id)).toEqual({state:"completed",answer:"done after all"});
});

it("remembers the folder and profile that a terminal of the user names, and opens one that names none", async () => {
    const place = {checkout:"30000000-0000-4000-8000-000000000001",profile:"work"};
    const [named,older] = await Promise.all([{provider:"claude",...place},{provider:"claude"}].map(async data => (await (await post("open",data)).json() as {id: string}).id));
    expect(host.registry.place(named)).toEqual({...place,environment:"docker"});
    expect(host.registry.place(older)).toEqual({environment:"docker"});
});

it("extracts final provider output without treating CLI chatter as a result", () => {
    expect(finalText("claude",'noise\n{"type":"result","result":"ok"}')).toBe("ok");
    expect(finalText("codex",'{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}')).toBe("ok");
    expect(finalText("antigravity",'{"response":"ok"}')).toBe("ok");
    expect(finalText("codex","initialized")).toBeUndefined();
});

it("limits two-way messaging to operator-linked terminals and revokes on unlink and close", async () => {
    const a = await open(), b = await open(), c = await open();
    const pair = {id:a.id,peer:b.id};
    const send = (from:typeof a, to:typeof b) => tool(from.key,"send_agent_message",{id:to.id,message:"한글"});
    await expect(send(a,b)).rejects.toThrow();
    expect((await post("link",pair,a.key)).status).toBe(403);
    expect((await post("link",pair)).ok).toBe(true);
    await send(a,b); await send(b,a);
    expect(await tool(b.key,"read_agent_inbox",{})).toMatchObject([{from:a.id,text:"한글"}]);
    expect(await tool(a.key,"read_agent_inbox",{})).toMatchObject([{from:b.id,text:"한글"}]);
    await expect(send(c,b)).rejects.toThrow();
    await expect(tool(a.key,"get_agent_result",{id:b.id})).rejects.toThrow();
    await post("unlink",pair);
    await expect(send(b,a)).rejects.toThrow();
    await post("link",pair);
    await post("close",{key:a.key});
    await expect(send(b,a)).rejects.toThrow();
});

it("pins trust to the constant Codex submission hook without a global override", () => {
    const args = nativeArguments("codex","http://localhost:9876");
    expect(args.join(" ")).not.toContain("bypass-hook-trust");
    const state = args.find(a => a.startsWith("hooks.state="))!;
    const hashes = state.matchAll(/"(?:\/<session-flags>\/|C:\\\\<session-flags>\\\\)config\.toml:(\w+:\d+:0)"=\{trusted_hash="sha256:([a-f0-9]{64})"\}/g);
    const trusted = new Map([...hashes].map(([,key,hash]) => [key,hash]));
    expect([...trusted.keys()]).toEqual(["user_prompt_submit:0:0","user_prompt_submit:1:0","user_prompt_submit:2:0",
        "post_tool_use:0:0","permission_request:0:0","stop:0:0","stop:1:0","interrupt:0:0"]);
    // What Codex hashes, written out by hand after codex-rs/hooks/src/engine/discovery.rs.
    const hash = (text: string) => createHash("sha256").update(text).digest("hex");
    const setting = (event: string) => args.find(a => a.startsWith("hooks." + event + "="))!;
    const commands = (event: string) => [...setting(event).matchAll(/command=("(?:[^"\\]|\\.)*")/g)].map(m => m[1]);
    const [inbox,conversation,activity] = commands("UserPromptSubmit");
    const submit = `"event_name":"user_prompt_submit"`;
    expect(trusted.get("user_prompt_submit:0:0")).toBe(hash(`{${submit},"hooks":[{"async":false,"command":${inbox},"timeout":600,"type":"command"}]}`));
    expect(trusted.get("user_prompt_submit:1:0")).toBe(hash(`{${submit},"hooks":[{"async":false,"command":${conversation},"timeout":600,"type":"command"}]}`));
    for (const [key,event] of [["user_prompt_submit:2:0","UserPromptSubmit"],["post_tool_use:0:0","PostToolUse"],
        ["permission_request:0:0","PermissionRequest"],["stop:0:0","Stop"]]) {
        expect(setting(event)).toContain(activity + ",timeout=5,async=true}");
        const label = key.split(":")[0];
        expect(trusted.get(key)).toBe(hash(`{"event_name":"${label}","hooks":[{"async":true,"command":${activity},"timeout":5,"type":"command"}]}`));
    }
    // The question about the limits of the account, which takes longer.
    const limits = commands("Stop")[1];
    expect(setting("Stop")).toContain(limits + ",timeout=30,async=true}");
    expect(trusted.get("stop:1:0")).toBe(hash(`{"event_name":"stop","hooks":[{"async":true,"command":${limits},"timeout":30,"type":"command"}]}`));
    // Codex runs this one in the foreground and allows it three seconds at most.
    expect(setting("Interrupt")).toBe(`hooks.Interrupt=[{hooks=[{type="command",command=${activity},timeout=2}]}]`);
    expect(trusted.get("interrupt:0:0")).toBe(hash(`{"event_name":"interrupt","hooks":[{"async":false,"command":${activity},"timeout":2,"type":"command"}]}`));
});

it("keeps operator requests separate and sends a single reply to the requesting session", async () => {
    const a = await open(), b = await open();
    const message = {kind:"input",text:"어느 브랜치인가요?"};
    const request = await tool(a.key, "notify_operator", message);
    expect(await tool(a.key, "notify_operator", message)).toEqual(request);
    expect((await post("notifications",{},b.key)).status).toBe(403);
    expect((await post("respond",request,a.key)).status).toBe(403);
    expect(await tool(a.key,"read_agent_inbox",{})).toEqual([]);
    expect(await (await post("notifications",{})).json()).toMatchObject([{...message,session:a.id,status:"new"}]);
    const results = await Promise.all([1,2].map(() => post("respond",{...request,reply:"main"})));
    expect(results.map(r=>r.status).sort()).toEqual([200,400]);
    expect(await tool(b.key,"read_agent_inbox",{})).toEqual([]);
    expect(await tool(a.key,"read_agent_inbox",{})).toEqual([{id:expect.any(String),from:"operator",text:"main"}]);
    expect(await (await post("notifications",{})).json()).toMatchObject([{status:"queued"}]);
});

it("expires pending requests on close and reports job outcomes without copying result text", async () => {
    const a = await open();
    const question = await tool(a.key,"notify_operator",{kind:"conflict",text:"충돌"});
    await post("close",{key:a.key});
    expect((await post("respond",{...question,reply:"late"})).ok).toBe(false);
    for (const ok of [false,true]) {
        await post("spawn",{provider:"codex",text:"test"});
        jobs.at(-1)!.finish(ok,"private result");
    }
    const rows = await (await post("notifications",{})).json();
    expect(rows).toMatchObject([{kind:"completed"},{kind:"failed"},{status:"closed"}]);
    expect(JSON.stringify(rows)).not.toContain("private result");
    expect(await (await post("respond",{id:rows[0].id})).json()).toEqual({status:"read"});
});
