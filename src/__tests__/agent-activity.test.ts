// The real hook commands of both CLIs against a real coordinator. The CLIs themselves are not used.
import { systemFolders } from "./helpers/programs.js";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { unixHooks } from "../agent/adapters/hook-command.js";
import { nativeArguments } from "../agent/adapters/native.js";
import { coordinator, parseCoordinator, type Continuity, type LimitWindow, type SavedCoordinator, type Surroundings } from "../agent/adapters/server.js";
import type { AgentFact } from "../agent/ports/host.js";
import { askedAfter, askedWithout, stillAsked } from "../agent/domain/activity.js";
import { runHook, type HookCommand } from "./helpers/hook-command.js";
import { startsManyProcesses } from "./helpers/limits.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

startsManyProcesses();

type Event = Record<string,unknown> & {hook_event_name: string};
interface Group { matcher?: string; hooks: (HookCommand & {timeout?: number; async?: boolean})[] }
const open: ReturnType<typeof coordinator>[] = [];
afterEach(() => { for (const c of open.splice(0)) c.shutdown(); });

async function serve(surroundings: Surroundings = {}, continuity?: Continuity) {
    const facts: AgentFact[] = [], jobs: ((ok: boolean, text: string) => void)[] = [];
    const host = coordinator((_key,_provider,_task,finish) => { jobs.push(finish); return () => undefined; },20000,
        continuity,{fact:f => facts.push(f),...surroundings});
    open.push(host);
    host.server.listen(0,"127.0.0.1");
    await once(host.server,"listening");
    const url = "http://127.0.0.1:" + (host.server.address() as {port: number}).port;
    const state = (id: string) => host.registry.list().find(s => s.id === id)?.activity?.state;
    const states = () => facts.flatMap(f => f.kind === "activity" ? [f.state] : []);
    return {host,url,state,states,facts,jobs};
}
/** This one waits until the user answers, and is followed in the real CLI. */
const waits = (group: Group) => group.hooks.some(({command,args = command.split(" ")}) => args.includes("asking"));
const claudeHooks = (url: string) => {
    const args = nativeArguments("claude",url);
    return JSON.parse(args[args.indexOf("--settings") + 1]).hooks as Record<string,Group[]>;
};
const run = (command: string | HookCommand, input: unknown, env: Record<string,string>) => runHook(typeof command === "string" ? {command} : command,input,env);
/** What Claude Code does with an event: every hook whose matcher fits gets it on its standard input, all of them at the same time. */
async function claude(url: string, key: string, event: Event) {
    const groups = (claudeHooks(url)[event.hook_event_name] ?? [])
        .filter(group => !waits(group)).filter(({matcher}) => !matcher || matcher.split("|").includes(String(event.notification_type)));
    const ended = await Promise.all(groups.flatMap(g => g.hooks).map(hook => run(hook,event,{CCC_AGENT_URL:url,CCC_AGENT_KEY:key})));
    for (const {out,code} of ended) expect([out,code]).toEqual(["",0]);
}
async function openClaude() {
    const served = await serve(), {id,key} = served.host.open("claude");
    const says = (hook_event_name: string, more = {}) => claude(served.url,key,{hook_event_name,session_id:randomUUID(),...more});
    return {...served,id,key,says};
}

// Every event starts real programs, about half a second each on a busy computer. So one test follows one thing only.
it("follows an agent through the hooks that Claude Code runs", async () => {
    const {host,url,state,states,id,key,says} = await openClaude();
    expect(state(id)).toBeUndefined();
    await says("UserPromptSubmit",{prompt:"SECRET PROMPT"});
    expect(state(id)).toBe("working");
    await says("PermissionRequest",{tool_name:"Bash",tool_input:{command:"SECRET"}});
    expect(state(id)).toBe("waiting");
    await says("PostToolUse",{tool_response:"SECRET"});
    expect(state(id)).toBe("working");
    await says("Notification",{notification_type:"idle_prompt"});
    expect(state(id)).toBe("working");
    await says("Stop",{last_assistant_message:"SECRET"});
    // A hook of the last tool may arrive late. It does not wake the agent.
    await says("PostToolUse");
    expect(state(id)).toBe("ready");
    host.registry.seen(id);
    host.registry.seen(id);
    expect(state(id)).toBe("idle");
    expect(states()).toEqual(["working","waiting","working","ready","idle"]);
    host.close(id);
    expect(host.registry.list()[0].activity).toBeUndefined();
    await expect(run(claudeHooks(url).Stop[0].hooks[0],{hook_event_name:"Stop"},
        {CCC_AGENT_URL:url,CCC_AGENT_KEY:key})).resolves.toEqual({out:"",code:0});
});

it("waits as long as a tool asks, whatever ends beside it", async () => {
    const {state,id,says} = await openClaude(), asks = {tool_name:"Bash",tool_input:{command:"rm x"}}, other = {tool_name:"Read",tool_input:{file_path:"a"}};
    await says("UserPromptSubmit",{prompt:"x"});
    await says("PermissionRequest",asks);
    // It began before the question, or belongs to a helper.
    await says("PostToolUse",{...other,duration_ms:600_000}); expect(state(id)).toBe("waiting");
    await says("PostToolUse",{...other,agent_id:"helper-1"}); expect(state(id)).toBe("waiting");
    await says("PermissionRequest",{...asks,agent_id:"helper-1"});
    await says("PostToolUse",asks); expect(state(id)).toBe("waiting");
    await says("PostToolUse",{...asks,agent_id:"helper-1"}); expect(state(id)).toBe("working");
    // The user refused, and the agent goes on with something else.
    await says("PermissionRequest",asks); await says("PostToolUse",{...other,duration_ms:0}); expect(state(id)).toBe("working");
    await says("PermissionRequest",{tool_name:"AskUserQuestion",tool_input:{questions:[]}});
    await says("PostToolUse",{tool_name:"AskUserQuestion",tool_input:{questions:[],answers:{a:"b"}}}); expect(state(id)).toBe("working");
},20000);

it("follows answers that do not say what they are about", () => {
    const asked = {since:1,tools:[{key:"a"},{key:"b"}]}, one = askedAfter(asked,undefined)!;
    expect(askedAfter(one,undefined)).toBeUndefined(); expect(askedAfter(asked,"a")?.tools).toEqual([{key:"b"}]);
    // The tool of the first answer ends, and the other question still waits.
    const left = stillAsked(one,{key:"a"},2)!; expect(left.tools).toEqual([{key:"b"}]); expect(askedAfter(left,undefined)).toBeUndefined();
    const helped = askedAfter({since:1,tools:[{key:"a",agent:"h"},{key:"b"}]},undefined)!; expect(askedWithout(helped,"h")?.tools).toEqual([{key:"b"}]);
    // Something else that runs beside them changes nothing.
    expect(stillAsked(one,{key:"c",took:9},2)).toEqual(one);
});

it("waits for the user while Codex asks a question of its own, for which it runs no hook", async () => {
    const {host,url,state} = await serve(), {id,key} = host.open("codex"), choices = [{question:"어디에?",options:[{label:"여기"}]}];
    const ask = (question: string, signal?: AbortSignal) => fetch(url + "/asking",{method:"POST",headers:{Authorization:"Bearer " + key},signal,body:JSON.stringify({id:question,tool:"AskUserQuestion",about:{},choices})}).then(r => r.json(),() => undefined);
    host.registry.heard(id,"UserPromptSubmit");
    const first = randomUUID(), answer = ask(first);
    await vi.waitFor(() => { expect(host.asks.read(id)).toHaveLength(1); });
    expect(state(id)).toBe("waiting");
    void host.asks.answer(id,first,{allow:true,answers:{"어디에?":"여기"}});
    expect(await answer).toMatchObject({decision:{allow:true}}); expect(state(id)).toBe("working");
    // Answered in the terminal: Codex gives up its question here.
    const gone = new AbortController(), other = ask(randomUUID(),gone.signal);
    await vi.waitFor(() => { expect(state(id)).toBe("waiting"); });
    gone.abort(); await other;
    await vi.waitFor(() => { expect(state(id)).toBe("working"); });
});

it("still waits when a turn of the main agent begins or ends while a helper asks", async () => {
    const {host} = await serve(), {registry} = host, {id} = host.open("claude"), state = () => registry.list().find(s => s.id === id)?.activity?.state;
    registry.heard(id,"UserPromptSubmit");
    registry.heard(id,"PermissionRequest",undefined,undefined,{key:"a",agent:"helper"});
    for (const event of ["Stop","UserPromptSubmit","Stop"] as const) { registry.heard(id,event); expect(state()).toBe("waiting"); }
    registry.heard(id,"PostToolUse",undefined,undefined,{key:"a",agent:"helper"});
    expect(state()).toBe("working");
    // Its own question is over with its turn, and an interrupt ends all of them.
    registry.heard(id,"PermissionRequest",undefined,undefined,{key:"b"}); registry.heard(id,"Stop"); expect(state()).toBe("ready");
    registry.heard(id,"PermissionRequest",undefined,undefined,{key:"c",agent:"helper"}); registry.heard(id,"Interrupt"); expect(state()).toBe("ready");
});

it("works again as soon as the user has decided on the page, and waits on while another tool asks", async () => {
    const {host,url,state,id,key,says} = await openClaude(), first = {tool_name:"Bash",tool_input:{command:"rm x"}}, second = {tool_name:"Bash",tool_input:{command:"rm y"}};
    await says("UserPromptSubmit",{prompt:"x"}); await says("PermissionRequest",first); await says("PermissionRequest",second);
    const waiting = claudeHooks(url).PermissionRequest.filter(waits).flatMap(g => g.hooks), env = {CCC_AGENT_URL:url,CCC_AGENT_KEY:key};
    const answers = [first,second].map(asked => Promise.all(waiting.map(hook => run(hook,{hook_event_name:"PermissionRequest",...asked},env))));
    for (const [i,command] of ["rm x","rm y"].entries()) {
        await vi.waitFor(() => { expect(host.asks.read(id).map(a => a.about.command)).toContain(command); },{timeout:15000});
        void host.asks.answer(id,host.asks.read(id).find(a => a.about.command === command)!.id,{allow:true}); await answers[i];
        expect(state(id)).toBe(i ? "working" : "waiting");
    }
},40000);

it.each(["permission_prompt","elicitation_dialog","elicitation_url_dialog","agent_needs_input"])("waits for the user after the notification %s",
    async notification_type => {
        const {state,states,id,says} = await openClaude();
        await says("UserPromptSubmit",{prompt:"x"});
        await says("Notification",{notification_type,message:"SECRET"});
        expect(state(id)).toBe("waiting");
        await says("PostToolUseFailure",{error:"SECRET"});
        expect(state(id)).toBe("working");
        expect(states()).toEqual(["working","waiting","working"]);
    },20000);

it.each(["StopFailure","Interrupt"])("is ready again after %s", async end => {
    const {state,states,id,says} = await openClaude();
    for (let turn = 0; turn < 2; turn++) {
        await says("UserPromptSubmit",{prompt:"x"});
        await says(end);
        expect(state(id)).toBe("ready");
    }
    expect(states()).toEqual(["working","ready","working","ready"]);
});

it("sends event names only, in the background, and gives up without a word", async () => {
    const seen: unknown[] = [];
    const {host,url} = await serve();
    const {key} = host.open("claude"), hooks = claudeHooks(url);
    for (const [event,groups] of Object.entries(hooks)) for (const {async,timeout} of groups.filter(g => !waits(g)).at(-1)!.hooks) {
        if (event.startsWith("Subagent")) continue;
        if (event === "SessionStart") {
            // What is said next must not come before the conversation it belongs to.
            expect(groups).toEqual([expect.objectContaining({matcher:"resume",hooks:[expect.objectContaining({timeout:5})]})]);
            continue;
        }
        // Claude Code ignores `async` for an interrupt.
        expect([event,async,timeout]).toEqual(event === "Interrupt" ? [event,undefined,2] : [event,true,5]);
    }
    const {createServer} = await import("node:http");
    const spy = createServer((req,res) => {
        let body = "";
        req.on("data",c => { body += c; }).on("end",() => { seen.push([req.url,JSON.parse(body)]); res.end("{}"); });
    });
    const deaf = createServer(() => { /* never answers */ });
    for (const s of [spy,deaf]) { s.listen(0,"127.0.0.1"); await once(s,"listening"); }
    const at = (s: typeof spy) => "http://127.0.0.1:" + (s.address() as {port: number}).port;
    const command = hooks.PermissionRequest[0].hooks[0];
    const input = {hook_event_name:"PermissionRequest",tool_name:"Bash",tool_input:{command:"rm -rf SECRET"},prompt:"SECRET",cwd:"/SECRET",message:"SECRET"};
    expect(await run(command,input,{CCC_AGENT_URL:at(spy),CCC_AGENT_KEY:key})).toEqual({out:"",code:0});
    expect(seen).toEqual([["/activity",{event:"PermissionRequest",type:"",tool:{key:expect.stringMatching(/^[a-f0-9]{64}$/)}}]]);
    // Of a prompt it adds only what tells it from others.
    await run(hooks.UserPromptSubmit.at(-1)!.hooks[0],{...input,hook_event_name:"UserPromptSubmit"},{CCC_AGENT_URL:at(spy),CCC_AGENT_KEY:key});
    expect(seen.slice(1)).toEqual([["/activity",{event:"UserPromptSubmit",type:"",tool:expect.anything(),prompt:createHash("sha256").update("SECRET").digest("hex")}]]);
    // Ends by itself, after the limit in the command, although nobody answers.
    const began = performance.now();
    expect(await run(command,input,{CCC_AGENT_URL:at(deaf),CCC_AGENT_KEY:key})).toEqual({out:"",code:0});
    expect(performance.now() - began).toBeGreaterThan(1900);
    for (const broken of ["","not json","[]",{},{hook_event_name:"Other"}])
         expect(await run(command,broken,{CCC_AGENT_URL:url,CCC_AGENT_KEY:key})).toEqual({out:"",code:0});
    expect(host.registry.list()[0].activity).toBeUndefined();
    for (const s of [spy,deaf]) { s.close(); s.closeAllConnections(); }
});

// Windows runs hook.sh only in containers.
it.skipIf(process.platform === "win32")("runs the hooks with a Node.js that is still there, untouched by the options and the proxy of the user", async () => {
    const root = temporaryHome(), {host,url,state} = await serve(), folder = join(import.meta.dirname,"../../scripts/agent-hooks");
    try {
        const {id,key} = host.open("claude"), env = {CCC_AGENT_URL:url,CCC_AGENT_KEY:key,HOME:root}, event = (hook_event_name: string) => ({hook_event_name});
        const hostile = {NODE_OPTIONS:"--require " + join(root,"missing.cjs"),NODE_USE_ENV_PROXY:"1",http_proxy:"http://127.0.0.1:1"};
        expect(await run(unixHooks(folder,process.execPath).line("activity"),event("UserPromptSubmit"),{...env,...hostile})).toEqual({out:"",code:0});
        expect(state(id)).toBe("working");
        // As in a container: none is given, and mise has an old one of the project, too.
        const installs = join(root,".local/share/mise/installs/node");
        for (const [version,text] of [["16","exit 9"],["22",`exec '${process.execPath}' "$@"`]]) {
            mkdirSync(join(installs,version,"bin"),{recursive:true});
            writeFileSync(join(installs,version,"bin/node"),"#!/bin/sh\n" + text + "\n",{mode:0o755});
        }
        expect(await run(unixHooks(folder).line("activity"),event("PermissionRequest"),{...env,PATH:"/usr/bin:/bin"})).toEqual({out:"",code:0});
        expect(state(id)).toBe("waiting");
        // Node.js was updated while the session runs.
        rmSync(installs,{recursive:true});
        expect(await run(unixHooks(folder,join(root,"gone/node")).line("activity"),event("PostToolUse"),{...env,PATH:dirname(process.execPath) + systemFolders})).toEqual({out:"",code:0});
        expect(state(id)).toBe("working");
    } finally { rmSync(root,{recursive:true,force:true}); }
});

it("asks about the step that waits, not about the same command that ran before", async () => {
    const {host,url,id,key} = await openClaude(), root = temporaryHome(), file = join(root,"talk.jsonl"), tool_input = {command:"npm test"};
    const line = (content: object) => JSON.stringify({message:{content:[content]}}) + "\n", step = (use: string) => line({type:"tool_use",id:use,name:"Bash",input:tool_input});
    const command = claudeHooks(url).PermissionRequest.find(waits)!.hooks[0], uses = () => host.asks.read(id).map(a => a.use);
    try {
        writeFileSync(file,step("first") + line({type:"tool_result",tool_use_id:"first",content:"ok"}));
        const asked = run(command,{hook_event_name:"PermissionRequest",tool_name:"Bash",tool_input,transcript_path:file},{CCC_AGENT_URL:url,CCC_AGENT_KEY:key});
        // Claude writes the step only after it has started the hook.
        await new Promise(done => setTimeout(done,400));
        appendFileSync(file,step("second"));
        await vi.waitFor(() => { expect(uses()).toEqual(["second"]); },{timeout:15000,interval:20});
        host.asks.settle(id,ask => ask.use === "first");
        expect(uses()).toEqual(["second"]);
        host.asks.settle(id,ask => ask.use === "second");
        expect(await asked).toEqual({out:"",code:0});
        expect(uses()).toEqual([]);
    } finally { rmSync(root,{recursive:true,force:true}); }
});

it("says when it does not give everything that the user is asked to allow", async () => {
    const {host,url,id,key} = await openClaude(), command = claudeHooks(url).PermissionRequest.find(waits)!.hooks[0];
    const long = "echo a; ".repeat(1000), cases: [Record<string,unknown>,boolean][] = [[{command:"echo a"},false],[{command:long + "rm -r x"},true],[{a:long,b:long,c:"rm -r x"},true],[{["n".repeat(120)]:"x"},true]];
    for (const [tool_input,isCut] of cases) {
        const asked = run(command,{hook_event_name:"PermissionRequest",tool_name:"Bash",tool_input,agent_id:"helper-1"},{CCC_AGENT_URL:url,CCC_AGENT_KEY:key});
        await vi.waitFor(() => { expect(host.asks.read(id)).toMatchObject([{tool:"Bash",agent:"helper-1"}]); },{timeout:15000,interval:20});
        expect(host.asks.read(id)[0].cut ?? false).toBe(isCut);
        host.asks.settle(id,() => true); await asked;
    }
},30000);

// windows-agents.test.ts has the one for the shells of Windows.
it.skipIf(process.platform === "win32")("learns what is left of a Claude account from the status line only, and shows the one of the user", async () => {
    const heard: [string,LimitWindow[]][] = [], {host,url} = await serve({limits:(session,windows) => void heard.push([session,windows])});
    const {id,key} = host.open("claude"), args = nativeArguments("claude",url);
    const {type,command} = JSON.parse(args[args.indexOf("--settings") + 1]).statusLine as {type: string; command: string};
    expect(type).toBe("command");
    const root = temporaryHome(), project = join(root,"project"), config = join(root,"config"), env = {CCC_AGENT_URL:url,CCC_AGENT_KEY:key,CLAUDE_CONFIG_DIR:config};
    try {
        const save = (file: string, line: unknown) => { mkdirSync(join(file,".."),{recursive:true}); writeFileSync(file,JSON.stringify(line ? {statusLine:line} : {})); };
        const resets_at = 1798016107, input = {workspace:{project_dir:project},transcript_path:"/SECRET",
            rate_limits:{five_hour:{used_percentage:23.5,resets_at},seven_day:{used_percentage:41.2},other:{used_percentage:1}}};
        expect(await run(command,input,env)).toEqual({out:"",code:0});
        expect(heard).toEqual([[id,[{label:"5시간",remaining:76.5,reset:resets_at * 1000},{label:"주간",remaining:58.8}]]]);
        // Before the first answer, and with an API key, Claude names no limits.
        for (const none of [{},{rate_limits:null},{rate_limits:{}},"not json"]) expect(await run(command,none,env)).toEqual({out:"",code:0});
        expect(heard).toHaveLength(1);
        // The same order as Claude: the user's own settings, then those of the project, then the local ones.
        save(join(config,"settings.json"),{type:"command",command:"cat >/dev/null; echo mine"});
        expect((await run(command,input,env)).out).toBe("mine\n");
        save(join(project,".claude/settings.json"),{type:"command",command:"grep -c rate_limits"});
        expect((await run(command,input,env)).out).toBe("1\n");
        save(join(project,".claude/settings.local.json"),undefined);
        expect((await run(command,input,env)).out).toBe("1\n");
        save(join(project,".claude/settings.local.json"),{type:"command",command:"echo local"});
        // Also when CCC does not answer any more.
        expect((await run(command,input,{...env,CCC_AGENT_URL:"http://127.0.0.1:1"})).out).toBe("local\n");
        const strange = await fetch(url + "/limits",{method:"POST",headers:{Authorization:"Bearer " + key},body:JSON.stringify({five_hour:{used_percentage:101}})});
        expect(strange.ok).toBe(false);
    } finally { rmSync(root,{recursive:true,force:true}); }
});

it("asks the installed Codex itself what is left, after an answer and not too often, and never for its login", async () => {
    const heard: [string,LimitWindow[],string?][] = [], {host,url} = await serve({limits:(...told) => void heard.push(told)});
    const {id,key} = host.open("codex"), root = temporaryHome(), asked = join(root,"asked");
    const setting = nativeArguments("codex",url).find(a => a.startsWith("hooks.Stop="))!;
    const command = [...setting.matchAll(/command=("(?:[^"\\]|\\.)*")/g)].map(m => JSON.parse(m[1]) as string)[1];
    // Answers as the documentation of `codex app-server` says, with a message of its own in between.
    if (process.platform === "win32") writeFileSync(join(root,"codex.cmd"),`@"${process.execPath}" "%~dp0codex" %*\r\n`);
    const program = (answer: string) => writeFileSync(join(root,"codex"),`#!/usr/bin/env node
const fs=require("node:fs"),say=m=>console.log(JSON.stringify(m));fs.appendFileSync(${JSON.stringify(asked)},process.argv.slice(2).join(" ")+"\\n");
require("node:readline").createInterface({input:process.stdin}).on("line",l=>{const {id,method,params}=JSON.parse(l);fs.appendFileSync(${JSON.stringify(asked)},method+" "+JSON.stringify(params)+"\\n");
if(method==="initialize"){say({method:"configWarning",params:{}});say({id,result:{userAgent:"x"}})}
if(method==="account/read")say({id,result:{account:{type:"chatgpt",email:"team@example.com",planType:"pro"},requiresOpenaiAuth:true}});
if(method==="account/rateLimits/read")say(${answer})});`,{mode:0o700});
    const env = {PATH:root + delimiter + process.env.PATH!,CCC_AGENT_URL:url,CCC_AGENT_KEY:key}, resetsAt = 1798016107;
    const stop = () => run(command,{hook_event_name:"Stop"},env);
    vi.useFakeTimers({toFake:["Date"]});
    try {
        program(`{id,result:{rateLimits:{limitId:"codex",primary:{usedPercent:28,windowDurationMins:300,resetsAt:${resetsAt}},secondary:{usedPercent:59,windowDurationMins:10080,resetsAt:null},credits:null}}}`);
        expect(await Promise.all([stop(),stop()])).toEqual(Array(2).fill({out:"",code:0}));
        expect(heard).toEqual([[id,[{label:"5시간",remaining:72,reset:resetsAt * 1000},{label:"주간",remaining:41}],"team@example.com"]]);
        expect(readFileSync(asked,"utf8").trim().split("\n")).toEqual(["app-server",'initialize {"clientInfo":{"name":"ccc","title":"CCC","version":"1.0.0"}}',
            "initialized undefined",'account/read {"refreshToken":false}',"account/rateLimits/read null"]);
        // With an API key, or without the program, there is nothing to tell.
        vi.setSystemTime(Date.now() + 3 * 60_000);
        program('{id,error:{code:-32600,message:"chatgpt authentication required"}}');
        expect(await stop()).toEqual({out:"",code:0});
        vi.setSystemTime(Date.now() + 3 * 60_000);
        rmSync(join(root,"codex"));
        env.PATH = process.platform === "win32" ? join(process.env.SystemRoot!,"System32") : "/usr/bin:/bin";
        expect(await stop()).toEqual({out:"",code:0});
        expect(heard).toHaveLength(1);
    } finally { vi.useRealTimers(); rmSync(root,{recursive:true,force:true}); }
});

it("asks the installed Antigravity CLI via agy usage --json from statusLine, throttled, and forwards user statusLine", async () => {
    const heard: [string,LimitWindow[],string?][] = [], {host,url} = await serve({limits:(...told) => void heard.push(told)});
    const {id,key} = host.open("antigravity"), root = temporaryHome(), project = join(root,"project"), asked = join(root,"asked");
    const args = nativeArguments("antigravity",url);
    const settingsIdx = args.indexOf("--settings");
    expect(settingsIdx).toBeGreaterThan(0);
    const parsedSettings = JSON.parse(args[settingsIdx + 1]) as {statusLine: {type: string; command: string; enabled: boolean; stack_with_default: boolean}};
    expect(parsedSettings.statusLine).toMatchObject({type:"command",enabled:true,stack_with_default:true});
    // Non-interactive -p job must NOT inject --settings.
    expect(nativeArguments("antigravity",url,undefined,{text:"hi",mode:"job"})).not.toContain("--settings");

    const command = parsedSettings.statusLine.command;
    if (process.platform === "win32") writeFileSync(join(root,"agy.cmd"),`@"${process.execPath}" "%~dp0agy" %*\r\n`);
    const program = (answer: string, exitCode = 0) => writeFileSync(join(root,"agy"),`#!/usr/bin/env node
const fs=require("node:fs");fs.appendFileSync(${JSON.stringify(asked)},process.argv.slice(2).join(" ")+"\\n");
process.stdout.write(${JSON.stringify(answer)});process.exit(${exitCode});`,{mode:0o700});

    const reset5h = "2026-12-31T21:49:39Z", resetWk = "2027-01-01T11:55:27Z";
    const sample = JSON.stringify({
        conversation_id:"",status:"SUCCESS",duration_seconds:0,num_turns:0,
        command:{name:"usage",data:{groups:[
            {name:"Gemini Models",buckets:[
                {id:"gemini-weekly",name:"Weekly Limit Remaining",window:"weekly",remaining_fraction:0.21930532,reset_time:resetWk},
                {id:"gemini-5h",name:"Five Hour Limit Remaining",window:"5h",remaining_fraction:0.65774846,reset_time:reset5h},
            ]},
            {name:"Claude and GPT models",buckets:[
                {id:"3p-weekly",name:"Weekly Limit Remaining",window:"weekly",remaining_fraction:1},
                {id:"3p-5h",name:"Five Hour Limit Remaining",window:"5h",remaining_fraction:1},
            ]},
        ]}},
    });
    const env = {PATH:root + delimiter + process.env.PATH!,HOME:root,USERPROFILE:root,CCC_AGENT_URL:url,CCC_AGENT_KEY:key};
    const trigger = (moreEnv: Record<string,string> = {}) => run(command,{workspace:{project_dir:project},model:{id:"gemini"}},{...env,...moreEnv});
    const save = (file: string, line: unknown) => { mkdirSync(join(file,".."),{recursive:true}); writeFileSync(file,JSON.stringify(line === undefined ? {} : {statusLine:line})); };
    vi.useFakeTimers({toFake:["Date"]});
    try {
        program(sample);
        // Concurrent statusLine triggers invoke `agy usage --json` only once within the 3-minute throttle window.
        expect(await Promise.all([trigger(),trigger()])).toEqual(Array(2).fill({out:"",code:0}));
        expect(heard).toEqual([[id,[
            {label:"5시간",remaining:66,reset:Date.parse(reset5h),models:"Gemini Models"},
            {label:"주간",remaining:22,reset:Date.parse(resetWk),models:"Gemini Models"},
            {label:"5시간",remaining:100,models:"Claude and GPT models"},
            {label:"주간",remaining:100,models:"Claude and GPT models"},
        ]]]);
        expect(readFileSync(asked,"utf8").trim().split("\n")).toEqual(["usage --json"]);

        // Non-SUCCESS, non-zero exit with valid JSON, >256KB overflow, malformed JSON, and missing binary exit 0 silently without adding reports.
        vi.setSystemTime(Date.now() + 3 * 60_000);
        program(JSON.stringify({status:"ERROR",command:{name:"usage",data:{groups:[]}}}));
        expect(await trigger()).toEqual({out:"",code:0});
        vi.setSystemTime(Date.now() + 3 * 60_000);
        program(sample,1);
        expect(await trigger()).toEqual({out:"",code:0});
        vi.setSystemTime(Date.now() + 3 * 60_000);
        program("x".repeat(300 * 1024));
        expect(await trigger()).toEqual({out:"",code:0});
        vi.setSystemTime(Date.now() + 3 * 60_000);
        program("not json");
        expect(await trigger()).toEqual({out:"",code:0});
        expect(heard).toHaveLength(1);

        // Warning lines preceding JSON stdout are skipped and parsed cleanly, and non-string workspace.project_dir does not break reporting.
        vi.setSystemTime(Date.now() + 3 * 60_000);
        program("Warning: update available\n" + sample);
        expect(await run(command,{workspace:{project_dir:123}},env)).toEqual({out:"",code:0});
        expect(heard).toHaveLength(2);

        vi.setSystemTime(Date.now() + 3 * 60_000);
        rmSync(join(root,"agy"));
        if (process.platform === "win32") rmSync(join(root,"agy.cmd"));
        expect(await trigger({PATH:process.platform === "win32" ? join(process.env.SystemRoot!,"System32") : "/usr/bin:/bin"})).toEqual({out:"",code:0});
        expect(heard).toHaveLength(2);

        // Invalid /limits payloads (out-of-range fraction or bogus non-empty object) are rejected with HTTP 400.
        const strange = await fetch(url + "/limits",{method:"POST",headers:{Authorization:"Bearer " + key},body:JSON.stringify({groups:[{name:"G",buckets:[{remaining_fraction:1.5}]}]})});
        expect(strange.status).toBe(400);
        const bogus = await fetch(url + "/limits",{method:"POST",headers:{Authorization:"Bearer " + key},body:JSON.stringify({foo:1})});
        expect(bogus.status).toBe(400);

        // User statusLine forwarding: home settings -> project settings override -> enabled: false skipped -> works when CCC unreachable.
        save(join(root,".gemini/antigravity-cli/settings.json"),{type:"command",command:"echo home-line"});
        expect((await trigger()).out.trim()).toBe("home-line");
        save(join(project,".gemini/antigravity-cli/settings.json"),{type:"command",command:"echo proj-line",enabled:false});
        expect((await trigger()).out.trim()).toBe("home-line");
        save(join(project,".gemini/antigravity-cli/settings.json"),{type:"command",command:"echo proj-line"});
        expect((await trigger({CCC_AGENT_URL:"http://127.0.0.1:1"})).out.trim()).toBe("proj-line");

        // CCC_AGY_BIN override works even when `agy` is absent from PATH.
        vi.setSystemTime(Date.now() + 3 * 60_000);
        const customBin = join(root,process.platform === "win32" ? "custom-agy.cmd" : "custom-agy");
        if (process.platform === "win32") {
            const customJs = join(root,"custom-agy.cjs");
            writeFileSync(customJs,`process.stdout.write(${JSON.stringify(sample)});`);
            writeFileSync(customBin,`@"${process.execPath}" "${customJs}" %*\r\n`);
        } else {
            writeFileSync(customBin,`#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(sample)});\n`,{mode:0o700});
        }
        // Only run direct binary spawn on non-cmd (Unix) or node exe; on Windows CCC_AGY_BIN is set only for direct executables (.exe).
        if (process.platform !== "win32") {
            expect((await trigger({PATH:"/usr/bin:/bin",CCC_AGY_BIN:customBin})).code).toBe(0);
            expect(heard).toHaveLength(3);
        }
    } finally { vi.useRealTimers(); rmSync(root,{recursive:true,force:true}); }
});

it("waits for the user while a question is open, whatever the CLI does meanwhile", async () => {
    let now = 1000;
    vi.spyOn(Date,"now").mockImplementation(() => now++);
    try {
        const {host,jobs} = await serve(), {registry} = host;
        const {id} = host.open("codex"), state = () => registry.list().find(s => s.id === id)?.activity?.state;
        registry.heard(id,"UserPromptSubmit");
        const first = registry.attention(id,"input","어느 브랜치인가요?");
        expect(state()).toBe("waiting");
        // The tool that asked ends at once, and the turn soon after.
        registry.heard(id,"PostToolUse");
        registry.heard(id,"Stop");
        expect(state()).toBe("waiting");
        registry.respond(first,"main");
        expect(state()).toBe("ready");
        registry.attention(id,"conflict","둘 중 무엇을 고를까요?");
        const old = registry.notifications().find(n => n.status === "new")!.id, wrote = registry.wrote(id);
        // CCC hands over a message of another agent. That is no answer of the user.
        registry.heard(id,"UserPromptSubmit",undefined,false);
        expect([state(),registry.wrote(id),registry.notifications().find(n => n.id === old)!.status]).toEqual(["waiting",wrote,"new"]);
        // The user answered in the terminal instead.
        registry.heard(id,"UserPromptSubmit",undefined,true);
        expect([state(),registry.notifications().find(n => n.id === old)!.status]).toEqual(["working","closed"]);
        expect(registry.wrote(id)).toBe(registry.prompted(id));
        // The same words after that are a new question, and the old one is over. Repeated at once they are the same one.
        const again = registry.attention(id,"conflict","둘 중 무엇을 고를까요?");
        expect([again === old,registry.attention(id,"conflict","둘 중 무엇을 고를까요?") === again]).toEqual([false,true]);
        registry.heard(id,"Stop");
        expect(state()).toBe("waiting");
        expect(registry.notifications().filter(n => n.status === "new").map(n => n.id)).toEqual([again]);
        const job = await registry.adopt(undefined,{provider:"claude",task:"work"});
        registry.heard(job,"Stop");
        expect(registry.list().find(s => s.id === job)?.activity).toBeUndefined();
        registry.attention(job,"input","계속할까요?");
        expect(registry.list().find(s => s.id === job)?.activity?.state).toBe("waiting");
        jobs[0](true,"done");
        expect(registry.list().find(s => s.id === job)?.activity).toBeUndefined();
    } finally { vi.restoreAllMocks(); }
});

it("keeps the last state over a server change, and claims nothing for sessions of an earlier version", async () => {
    let stored: SavedCoordinator | undefined;
    const keep = (saved?: SavedCoordinator): Continuity => ({
        saved,
        save(state) { stored = parseCoordinator(JSON.parse(JSON.stringify(state))); },
        resume:() => () => undefined,
    });
    const one = await serve({},keep());
    const a = one.host.open("claude"), b = one.host.open("claude");
    await claude(one.url,a.key,{hook_event_name:"UserPromptSubmit",session_id:randomUUID(),prompt:"x"});
    await claude(one.url,a.key,{hook_event_name:"Stop"});
    one.host.detach();
    open.pop();
    expect(JSON.stringify(stored)).not.toContain('"x"');
    const two = await serve({},keep(stored));
    expect([two.state(a.id),two.state(b.id)]).toEqual(["ready",undefined]);
    expect(two.states()).toEqual([]);
    two.host.registry.seen(b.id);
    expect(two.state(b.id)).toBeUndefined();
});

it("does not say that an agent still works after a time without a server", async () => {
    let stored: SavedCoordinator | undefined;
    const keep = (saved?: SavedCoordinator): Continuity => ({
        saved,
        save(state) { stored = parseCoordinator(JSON.parse(JSON.stringify(state))); },
        resume:() => () => undefined,
    });
    const one = await serve({},keep()), busy = one.host.open("claude"), asked = one.host.open("claude");
    await claude(one.url,busy.key,{hook_event_name:"UserPromptSubmit",session_id:randomUUID(),prompt:"x"});
    await claude(one.url,asked.key,{hook_event_name:"PermissionRequest"});
    expect([one.state(busy.id),one.state(asked.id)]).toEqual(["working","waiting"]);
    one.host.detach();
    open.pop();
    // Its Stop reaches nobody here.
    const two = await serve({},keep(stored));
    expect([two.state(busy.id),two.state(asked.id)]).toEqual([undefined,"waiting"]);
    await claude(two.url,busy.key,{hook_event_name:"PostToolUse"});
    expect(two.state(busy.id)).toBe("working");
    await claude(two.url,busy.key,{hook_event_name:"Stop"});
    expect(two.state(busy.id)).toBe("ready");
});

it("asks for the first line of a prompt once, and only if a name is missing", async () => {
    const lines: string[] = [];
    let wanted = true;
    const {host,url} = await serve({naming:{expect:() => undefined,wanted:() => wanted,offer:(_session,line) => { lines.push(line); wanted = false; }}});
    const {key} = host.open("claude");
    const says = (prompt: string) => claude(url,key,{hook_event_name:"UserPromptSubmit",session_id:randomUUID(),prompt});
    await says("\n  " + "가".repeat(300) + "\nSECRET SECOND LINE");
    await says("SECRET SECOND PROMPT");
    expect(lines).toEqual(["가".repeat(200)]);
});

it("shows a CLI that asks something before its first prompt as waiting, until it begins", async () => {
    const {host,url,state,states} = await serve(), {id,key} = host.open("claude",undefined,"local",undefined,{},{origin:"user",starting:true});
    const plain = host.open("claude");
    expect([host.registry.isStarting(id),host.registry.isStarting(plain.id)]).toEqual([true,false]);
    host.registry.held(id);
    host.registry.held(plain.id);
    expect([state(id),state(plain.id),states()]).toEqual(["waiting",undefined,["waiting"]]);
    await claude(url,key,{hook_event_name:"UserPromptSubmit",session_id:randomUUID(),prompt:"x"});
    expect(state(id)).toBe("working");
    // What is noticed too late changes nothing.
    host.registry.held(id);
    expect([state(id),host.registry.isStarting(id)]).toEqual(["working",false]);
});

it("counts the questions before the first prompt as answered once the CLI listens", async () => {
    const {host,url,state} = await serve(), {id,key} = host.open("claude",undefined,"local",undefined,{},{origin:"user",starting:true});
    host.registry.held(id);
    expect(state(id)).toBe("waiting");
    const stop = new AbortController(), next = () => fetch(url + "/link/next",{method:"POST",headers:{Authorization:"Bearer " + key,"Content-Type":"application/json"},body:"{\"busy\":false}",signal:stop.signal}).catch(() => undefined);
    void next();
    await expect.poll(() => state(id)).toBeUndefined();
    // One that it asks later is not answered by listening on.
    host.registry.held(id);
    void next();
    await expect.poll(() => host.said.read(id).listens).toBe(true);
    expect(state(id)).toBe("waiting");
    stop.abort();
});

it("leaves something of a limit that is almost used up", async () => {
    const heard: LimitWindow[][] = [], {host,url} = await serve({limits:(_session,windows) => void heard.push(windows)}), {key} = host.open("claude");
    for (const used_percentage of [99.9,99.99,100]) expect((await fetch(url + "/limits",{method:"POST",headers:{Authorization:"Bearer " + key},body:JSON.stringify({five_hour:{used_percentage}})})).ok).toBe(true);
    expect(heard.map(([w]) => w.remaining)).toEqual([0.1,0.1,0]);
});

it("takes what a container reports about the user for no proof outside of it", async () => {
    const {host,url} = await serve(), inside = host.open("claude",undefined,"docker"), here = host.open("claude",undefined,"local"), {registry} = host;
    await claude(url,inside.key,{hook_event_name:"UserPromptSubmit",session_id:randomUUID(),prompt:"x"});
    expect(registry.askedByUser(inside.id)).toBe(true);
    expect([inside.id,here.id,randomUUID()].map(id => registry.confined(id))).toEqual([true,false,true]);
    // The user has let it work on the computer.
    registry.permit(inside.id,{enabled:true,depth:1,children:1,runtimes:["claude"],environments:["docker","local"]});
    expect(registry.confined(inside.id)).toBe(false);
});

it("keeps Codex waiting when request_user_input closes or is answered while another ask is open", async () => {
    const {host,url,state,states} = await serve(), {id,key} = host.open("codex");
    const postAsk = (body: object, signal?: AbortSignal) => fetch(url + "/asking",{method:"POST",headers:{Authorization:"Bearer " + key,"Content-Type":"application/json"},body:JSON.stringify(body),signal});
    const choice = (askId: string) => ({id:askId,tool:"AskUserQuestion",about:{},choices:[{question:"어디?",options:[{label:"여기"}]}]});

    // Subcase A: tool permission ask with key + Codex request_user_input -> aborting input keeps waiting.
    host.registry.heard(id,"PermissionRequest",undefined,undefined,{key:"a".repeat(64)});
    const stop1 = new AbortController();
    const req1 = postAsk(choice(randomUUID()),stop1.signal).catch(() => undefined);
    await vi.waitFor(() => expect(host.asks.read(id)).toHaveLength(1));
    stop1.abort();
    await req1;
    await new Promise(done => setTimeout(done,30));
    expect(state(id)).toBe("waiting");
    host.registry.heard(id,"PostToolUse",undefined,undefined,{key:"a".repeat(64)});
    expect(state(id)).toBe("working");

    // Subcase B: exec_command ask in `asks` (no tool key) + request_user_input -> aborting input stays waiting without flickering to working.
    host.registry.heard(id,"PermissionRequest");
    const execId = randomUUID(), execReq = postAsk({id:execId,tool:"exec_command",about:{command:"ls"}}).catch(() => undefined);
    const stop2 = new AbortController(), qId = randomUUID();
    const req2 = postAsk(choice(qId),stop2.signal).catch(() => undefined);
    await vi.waitFor(() => expect(host.asks.read(id)).toHaveLength(2));
    const before = states().length;
    stop2.abort();
    await req2;
    await new Promise(done => setTimeout(done,30));
    expect(state(id)).toBe("waiting");
    expect(states().slice(before)).not.toContain("working");
    host.asks.answer(id,execId,{allow:true});
    await execReq;
    expect(state(id)).toBe("working");

    // Subcase C: only a CCC own ask (folder_request) open beside request_user_input -> closing input transitions to working.
    host.asks.ask(id,{id:randomUUID(),tool:"folder_request",about:{folder:"/tmp"}},() => undefined);
    const stop3 = new AbortController();
    const req3 = postAsk(choice(randomUUID()),stop3.signal).catch(() => undefined);
    await vi.waitFor(() => expect(host.asks.read(id).some(a => !a.own)).toBe(true));
    stop3.abort();
    await req3;
    await vi.waitFor(() => expect(state(id)).toBe("working"));
});

it("seen() returns whether ready cleared and keeps activity.since unchanged, and SubagentStop for an unknown helper adds no ghost while still clearing asks", async () => {
    let clock = 1000;
    const nowSpy = vi.spyOn(Date,"now").mockImplementation(() => clock);
    try {
        const {host,facts} = await serve(), {id} = host.open("claude");
        expect(host.registry.seen(id)).toBe(false);
        host.registry.heard(id,"Stop");
        const readySince = host.registry.list().find(s => s.id === id)?.activity?.since;
        expect(readySince).toBe(1000);
        clock = 5000;
        expect(host.registry.seen(id)).toBe(true);
        expect(host.registry.list().find(s => s.id === id)?.activity).toEqual({state:"idle",since:1000});
        expect(host.registry.seen(id)).toBe(false);

        const before = facts.length;
        host.registry.subagent(id,"ghost","","ended");
        expect(host.registry.list().find(s => s.id === id)?.subagents).toBeUndefined();
        expect(facts.length).toBe(before);

        host.registry.heard(id,"PermissionRequest",undefined,undefined,{key:"g1",agent:"ghost"});
        expect(host.registry.list().find(s => s.id === id)?.activity?.state).toBe("waiting");
        const beforeAskClear = facts.length;
        host.registry.subagent(id,"ghost","","ended");
        expect(host.registry.list().find(s => s.id === id)?.subagents).toBeUndefined();
        expect(host.registry.list().find(s => s.id === id)?.activity?.state).toBe("working");
        expect(facts.length).toBeGreaterThan(beforeAskClear);
    } finally { nowSpy.mockRestore(); }
});
