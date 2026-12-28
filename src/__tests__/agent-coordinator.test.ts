import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { once } from "node:events";
import { coordinator } from "../agent/adapters/server.js";
import { envelope } from "../agent/adapters/rpc.js";
import { nativeArguments, finalText } from "../agent/adapters/native.js";
import { runHook, type HookCommand } from "./helpers/hook-command.js";

let host: ReturnType<typeof coordinator>;
let url: string;
const cancel = vi.fn();
const jobs: { key: string; finish: (ok:boolean,result:string) => void }[] = [];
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
async function open() { return await (await post("open", {provider: "claude"})).json() as {id:string;key:string}; }
async function tool(key:string,name:string,args:object) {
    const res = await post("mcp",{jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}},key);
    const payload = await res.json() as {result:{content:{text:string}[];isError?:boolean}};
    if (payload.result.isError) throw new Error("rejected");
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
