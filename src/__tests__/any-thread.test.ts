// What makes Antigravity and OpenCode threads like the others: words go in, CCC knows what the agent does, and it reads the answer.
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { opencodeEnvironment } from "../agent/adapters/opencode.js";
import { coordinator } from "../agent/adapters/server.js";
import { doingOf } from "../agent/adapters/status-line.js";
import { createTypist, type Doing } from "../agent/application/typist.js";
import type { SaidOrder } from "../agent/application/said.js";
import { followed } from "../talk/adapters/followed.js";
import { keptTalks } from "../talk/adapters/kept.js";
import { Composer } from "../terminal/domain/composer.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

let home: string;
const ends: (() => unknown)[] = [];
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME",home); vi.stubEnv("USERPROFILE",home); vi.stubEnv("XDG_DATA_HOME",""); });
afterEach(async () => { for (const end of ends.splice(0)) await end(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

it("knows from the keys of the user whether something unsent may stand in a terminal", () => {
    const holds = (...inputs: string[]) => { const one = new Composer(); for (const input of inputs) one.read(input,1); return one.holds; };
    expect([holds(),holds("안녕"),holds("안녕","\r"),holds("ab","\x7f","\x7f"),holds("ab","\x03")]).toEqual([false,true,false,false,false]);
    // A pasted line break and a backslash before Enter send nothing.
    expect([holds("\x1b[200~a\rb\x1b[201~"),holds("\x1b[200~a\rb\x1b[201~","\r"),holds("a\\","\r")]).toEqual([true,false,true]);
    // An arrow can bring back an earlier text, and a command can show a list. Turning a page does neither.
    expect([holds("\x1b[A"),holds("/model","\r"),holds("/model","\r","\x1b"),holds("\x1b[5~")]).toEqual([true,true,false,false]);
});

it("understands the states of Antigravity, and waits in one that it does not know", () => {
    const doing = (state: string, asks = false, waits = 0) => doingOf({state,asks,waits,at:1}).doing;
    expect(["idle","working","tool_use","reviewing","authenticating","initializing","error","dreaming"].map(s => doing(s))).toEqual(["rests","works","works","works","begins","begins","failed","begins"]);
    expect([doing("tool_use",true),doing("idle",false,2)]).toEqual(["asks","works"]);
});

/** A CLI in a terminal, whose user may have begun something. It says what it does when the test lets it. */
function typed(before?: Doing) {
    const orders: SaidOrder[] = [], looked: number[] = [], log: unknown[] = [], state = {isFree:true,answers:true}, note = (name: string) => (...given: unknown[]) => { log.push([name,...given]); };
    let at = 0;
    const typist = createTypist({now:() => at,pause:ms => new Promise(done => { setTimeout(() => { at += ms; done(); },2); }),
        async next(_id, busy, signal, free) {
            for (;;) {
                if (signal.aborted) return {op:"none"};
                const i = orders.findIndex(o => o.op === "stop" ? busy : !busy);
                if (i >= 0 && (busy || await free())) return orders.splice(i,1)[0];
                await new Promise(done => { setTimeout(done,2); });
            }
        },
        entered:note("entered"),refused:note("refused"),back:note("back"),heard:note("heard"),shows:note("shows"),before:() => before,isStarting:() => false,
        messages:() => ({text:"소식",ids:["m1"]}),received:note("received"),last:() => undefined,report:note("report"),
        type:(_id,text,since) => { looked.push(since); if (text !== undefined && state.isFree) { log.push(["typed",text]); if (state.answers) say("works"); } return Promise.resolve(state.isFree); },
        interrupt:() => { log.push(["stopped"]); say("rests"); return Promise.resolve(); }});
    const say = (doing: Doing, conversation?: string) => { typist.hear("s",{doing,at:++at,conversation}); };
    ends.push(() => { typist.close(); });
    typist.begin("s");
    const seen = (...wanted: unknown[]) => vi.waitFor(() => { expect(log).toEqual(expect.arrayContaining(wanted)); });
    return {orders,looked,log,state,say,seen};
}
const prompt = (text: string, asUser = true): SaidOrder => ({op:"prompt",ids:["i"],text,asUser});

it("types what the user says once the CLI rests, and tells when its turn begins and ends", async () => {
    const {orders,log,say,seen} = typed();
    orders.push(prompt("안녕")); await new Promise(done => { setTimeout(done,30); });
    expect(log).toEqual([]);
    say("rests","c1"); await seen(["typed","안녕"],["entered","s",["i"]]); say("asks"); say("works"); say("rests");
    expect(log).toEqual([["shows","s","c1"],["typed","안녕"],["heard","s","UserPromptSubmit",true],["entered","s",["i"]],["heard","s","PermissionRequest"],["heard","s","PostToolUse"],["heard","s","Stop"]]);
});
it("leaves alone what the user began to type, and stops a turn only while there is one", async () => {
    const {orders,log,state,say,seen} = typed("rests");
    state.isFree = false; orders.push(prompt("안녕")); await new Promise(done => { setTimeout(done,30); });
    expect(log).toEqual([]);
    state.isFree = true; await seen(["entered","s",["i"]]);
    orders.push({op:"stop"}); await seen(["stopped"],["heard","s","Interrupt"]);
    expect(log.filter(l => (l as string[])[0] === "stopped")).toHaveLength(1); say("rests");
});
it("says that it is unsure when the CLI does not begin with what was typed, and adds waiting messages to a turn of CCC", async () => {
    const {orders,state,say,seen} = typed("rests");
    state.answers = false; orders.push(prompt("안녕")); await seen(["refused","s",["i"],true]);
    state.answers = true; orders.push(prompt("깨어나",false)); await seen(["typed","깨어나\n\n소식"],["received","s",["m1"]]); say("rests");
});

it("takes the key that answers a question for no draft", async () => {
    const {orders,looked,say,seen} = typed("works");
    say("asks"); expect(looked).toEqual([]);
    // The first state after the question has the time 2. A server that begins later could not tell that any more.
    say("works"); expect(looked).toEqual([2]);
    say("rests"); orders.push(prompt("안녕")); await seen(["entered","s",["i"]]);
    expect(looked.at(-1)).toBe(2); say("rests");
});

it("goes on with the terminals of Antigravity after the server was started again", async () => {
    const id = randomUUID(), look = vi.fn(() => Promise.resolve(true)), report = vi.fn();
    const saved = {port:1024,keys:[{hash:"a".repeat(64),id}],messages:[],external:{},commitRule:{},sessions:[{id,provider:"antigravity" as const,phase:"open" as const,retrieved:0,peers:[],activity:{state:"ready" as const,since:1}}]};
    const made = coordinator(() => () => undefined,20000,{saved,save:() => undefined,resume:() => () => undefined,report},{terminals:{type:look,interrupt:() => Promise.resolve()}});
    ends.push(() => { made.shutdown(); });
    await vi.waitFor(() => { expect(made.said.read(id).listens).toBe(true); });
    made.said.say(id,"r","안녕");
    await vi.waitFor(() => { expect(look).toHaveBeenCalledWith(id,"안녕",expect.any(Number)); });
    expect(report).not.toHaveBeenCalled();
});

/** Everything that a program sends to CCC. */
async function server(answer: (path: string, data: Record<string,unknown>) => object | undefined = () => ({})) {
    const sent: [string,Record<string,unknown>][] = [], made = createServer((req,res) => {
        let body = "";
        req.on("data",(part: Buffer) => { body += part.toString(); }).on("end",() => { const data = JSON.parse(body) as Record<string,unknown>; sent.push([req.url!,data]); const said = answer(req.url!,data); if (said) res.end(JSON.stringify(said)); });
    }).listen(0,"127.0.0.1");
    await once(made,"listening");
    ends.push(() => { made.closeAllConnections(); made.close(); });
    return {url:"http://127.0.0.1:" + (made.address() as AddressInfo).port,sent};
}
it("passes on from the status line only what the agent does, and still shows the one of the user", async () => {
    const {url,sent} = await server(), folder = join(home,".gemini/antigravity-cli"), key = "k" + randomUUID();
    mkdirSync(folder,{recursive:true}); writeFileSync(join(folder,"settings.json"),JSON.stringify({statusLine:{type:"command",command:"echo mine"}}));
    const child = spawn(process.execPath,[resolve("scripts/agent-hooks/hook.mjs"),"state"],{env:{...process.env,CCC_AGENT_URL:url,CCC_AGENT_KEY:key},stdio:["pipe","pipe","inherit"]});
    let shown = ""; child.stdout.on("data",(part: Buffer) => { shown += part.toString(); });
    child.stdin.end(JSON.stringify({agent_state:"tool_use",tool_confirmation_pending:true,pending_input_count:1,conversation_id:"c1",email:"someone@example.com"}));
    await once(child,"close");
    rmSync(resolve("scripts/states",createHash("sha256").update(key).digest("hex") + ".json"),{force:true});
    expect([shown.trim(),sent]).toEqual(["mine",[["/status",{state:"tool_use",asks:true,waits:1,at:expect.any(Number) as number,conversation:"c1"}]]]);
});

it("adds to the settings of OpenCode without taking anything of the user away", () => {
    const own = {model:"a/b",plugin:["mine"],mcp:{mine:{type:"local"}},permission:{bash:"ask",external_directory:"deny"}}, given = JSON.stringify(own);
    const of = (env: Record<string,string>, more = {}) => opencodeEnvironment({url:"http://h:1",link:"/opt/link a",conversation:"ses_1",folders:["/other"],plugins:["p"],...more},env).OPENCODE_CONFIG_CONTENT;
    const made = JSON.parse(of({OPENCODE_CONFIG_CONTENT:given})) as {plugin: [string,[string,Record<string,string>]]; mcp: object; permission: Record<string,unknown>};
    expect(made).toMatchObject({model:"a/b",plugin:["mine",["file:///opt/link%20a",{conversation:"ses_1"}]],permission:{bash:"ask",external_directory:{"*":"deny","/other":"allow","/other/**":"allow"}}});
    expect([Object.keys(made.mcp),Buffer.from(made.plugin[1][1].own,"base64").toString()]).toEqual([["mine","ccc_agent","p"],given]);
    // OpenCode replaces such a part of its settings, also in the middle of what the user said.
    expect(of({},{first:"{env:HOME} {file:a}"})).not.toMatch(/\{(?:env:HOME|file:)/);
    expect([of({OPENCODE_CONFIG_CONTENT:"no object"}),of({OPENCODE_CONFIG_CONTENT:"[]"})]).toEqual([undefined,undefined]);
});

function database(...lines: string[]) {
    const folder = join(home,".local/share/opencode"); mkdirSync(folder,{recursive:true});
    const db = new DatabaseSync(join(folder,"opencode.db"));
    for (const line of lines) db.exec(line);
    return db;
}
const talkOf = async () => (await keptTalks().read({runtime:"opencode",environment:"local",profile:"default"},"ses_1"))?.entries.map(({id:_id,at:_at,...e}) => e);
it("reads a conversation of OpenCode 1, without what CCC added for the model", async () => {
    const db = database("create table message (id text,session_id text,time_created integer,data text)","create table part (id text,message_id text,session_id text,time_created integer,data text)");
    const message = (id: string, at: number, data: object) => db.prepare("insert into message values (?,'ses_1',?,?)").run(id,at,JSON.stringify(data)), part = (id: string, of: string, at: number, data: object) => db.prepare("insert into part values (?,?,'ses_1',?,?)").run(id,of,at,JSON.stringify(data));
    message("m1",1,{role:"user"}); part("p2","m1",1,{type:"text",text:"고쳐 줘"}); part("p1","m1",1,{type:"text",text:"CCC says",synthetic:true});
    message("m2",2,{role:"assistant"}); part("p3","m2",3,{type:"tool",tool:"bash",state:{status:"completed",input:{command:"ls"}}}); part("p4","m2",4,{type:"text",text:"고쳤습니다"});
    message("m3",5,{role:"user"}); part("p5","m3",5,{type:"text",text:"또"}); message("m4",6,{role:"assistant",error:{name:"MessageAbortedError"}}); db.close();
    expect(await talkOf()).toEqual([{kind:"user",text:"고쳐 줘"},{kind:"step",tool:"Bash",about:"ls",state:"done"},{kind:"answer",text:"고쳤습니다"},{kind:"user",text:"또"},{kind:"note",what:"stopped"}]);
});
it("reads a conversation of OpenCode 2, and says why it got no answer", async () => {
    const db = database("create table session_message (id text,session_id text,type text,seq integer,time_created integer,data text)","create table session_part (message_id text,session_id text,ordinal integer,type text,call_id text,time_created integer,data text)");
    const message = (id: string, type: string, seq: number, data: object) => db.prepare("insert into session_message values (?,'ses_1',?,?,?,?)").run(id,type,seq,seq,JSON.stringify(data));
    message("m0","synthetic",1,{text:"CCC says"}); message("m1","user",2,{text:"고쳐 줘"}); message("m2","assistant",3,{}); message("m3","user",4,{text:"또"}); message("m4","assistant",5,{error:{type:"provider.rate-limit",status:429}});
    db.prepare("insert into session_part values ('m2','ses_1',0,'tool','c',3,?)").run(JSON.stringify({name:"shell",state:{status:"error",input:{command:"rm x"}}}));
    db.prepare("insert into session_part values ('m2','ses_1',1,'text',null,3,?)").run(JSON.stringify({text:"안 됩니다"})); db.close();
    expect(await talkOf()).toEqual([{kind:"user",text:"고쳐 줘"},{kind:"step",tool:"Bash",about:"rm x",state:"failed"},{kind:"answer",text:"안 됩니다"},{kind:"user",text:"또"},{kind:"failed",why:"limit"}]);
});

it("reads a conversation that somebody watches again only when it changed, and not more than once a second", async () => {
    let now = 0, stamp = "a", text = "하나"; const read = vi.fn(() => Promise.resolve({entries:[{id:"1",at:1,kind:"answer" as const,text}],more:false,missed:0,unanswered:false}));
    const {read:look} = followed({stamp:() => Promise.resolve(stamp),read},() => now), place = {runtime:"opencode",environment:"local",profile:"default"}, seen = async () => { const {version,entries} = (await look(place,"c"))!; return [version,"text" in entries[0] && entries[0].text,read.mock.calls.length]; };
    expect(await seen()).toEqual([1,"하나",1]); now = 5000; expect(await seen()).toEqual([1,"하나",1]);
    stamp = "b"; text = "둘"; expect(await seen()).toEqual([2,"둘",2]);
    now += 500; stamp = "c"; text = "셋"; expect(await seen()).toEqual([2,"둘",2]);
    now += 500; expect(await seen()).toEqual([3,"셋",3]);
});

/** The plugin of CCC, as OpenCode 1 loads it, with a stand-in for OpenCode. */
async function openCode(orders: object[], options: object = {}) {
    const {url,sent} = await server((path,{busy}) => path !== "/link/next" ? path === "/inbox" ? {context:"소식",ids:["m1"]} : {} : orders.length && ("stop" === (orders[0] as {op: string}).op) === busy ? orders.shift() : undefined);
    vi.stubEnv("CCC_AGENT_URL",url); vi.stubEnv("CCC_AGENT_KEY","k"); vi.resetModules();
    const calls: unknown[] = [], ok = (name: string) => (given: object) => { calls.push([name,given]); return Promise.resolve({data:{}}); };
    const path = "../../scripts/opencode-link/link.mjs", {default:plugin} = await import(path) as {default: {server(given: object, options: object): Promise<Record<string,(...given: unknown[]) => Promise<void>>>}};
    const hooks = await plugin.server({client:{_client:{post:ok("post")},postSessionIdPermissionsPermissionId:ok("permission"),session:{get:() => Promise.resolve({data:{}}),messages:() => Promise.resolve({data:[]}),promptAsync:ok("prompt"),abort:ok("abort")}}},{conversation:"ses_1",...options});
    ends.push(() => hooks.dispose());
    return {sent,calls,hooks,tell:(type: string, properties: object) => hooks.event({event:{type,properties:{sessionID:"ses_1",...properties}}}),
        events:() => sent.filter(([path]) => path === "/activity").map(([,data]) => data.event)};
}
it("says in OpenCode what the user wrote, hides from its window what is for the model only, and tells the end", async () => {
    const {sent,calls,hooks,tell,events} = await openCode([{op:"prompt",ids:["i"],text:"안녕"}]);
    await vi.waitFor(() => { expect(calls).toEqual([["prompt",{path:{id:"ses_1"},body:{parts:[{type:"text",text:"안녕"}]}}]]); });
    const parts: object[] = [{type:"text",text:"안녕"}]; await hooks["chat.message"]({sessionID:"ses_1"},{message:{id:"m"},parts});
    expect(parts[1]).toMatchObject({text:"소식",synthetic:true});
    await tell("session.status",{status:{type:"busy"}}); await tell("session.status",{status:{type:"idle"}});
    await vi.waitFor(() => { expect(events()).toEqual(["UserPromptSubmit","Stop"]); });
    expect(sent).toEqual(expect.arrayContaining([["/link/entered",{ids:["i"]}],["/received",{ids:["m1"]}]]));
});
it("stops OpenCode also if that was asked for before it had begun to work", async () => {
    const {calls,tell,events} = await openCode([{op:"prompt",ids:["i"],text:"천천히"},{op:"stop"}]), aborts = () => calls.filter(c => (c as string[])[0] === "abort").length;
    await vi.waitFor(() => { expect(aborts()).toBe(1); });
    // OpenCode took no notice, because nothing worked yet.
    await tell("session.status",{status:{type:"busy"}});
    expect(aborts()).toBe(2);
    await tell("session.error",{error:{name:"MessageAbortedError"}}); await tell("session.status",{status:{type:"idle"}});
    await vi.waitFor(() => { expect(events()).toContain("Interrupt"); });
    await tell("session.status",{status:{type:"busy"}});
    expect(aborts()).toBe(2);
});
