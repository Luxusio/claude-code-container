import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { StepContext } from "@ccc/plugin-sdk";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { shipped } from "../plugin/composition/kit.js";
import { serverWith, until } from "./helpers/plugins.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

const folder = fileURLToPath(new URL("../../plugins/slack",import.meta.url));
interface Message { ts: string; [key: string]: unknown }
/** Slack as far as its documents describe it. It is no proof about the real one. */
function slack() {
    const asked: {method: string; input: Record<string,string>; token?: string}[] = [], messages: Message[] = [];
    let next: ((method: string) => {status?: number; headers?: Record<string,string>; body?: object; drop?: "before" | "after"} | undefined) | undefined, count = 0;
    const http = createServer((req,res) => {
        let text = "";
        req.on("data",(chunk: Buffer) => { text += chunk.toString(); }).on("end",() => {
            const method = req.url!.slice("/api/".length), input = Object.fromEntries(new URLSearchParams(text));
            asked.push({method,input,token:req.headers.authorization});
            const special = next?.(method);
            if (special?.drop === "before") return void req.socket.destroy();
            const answer = special?.body ?? own(method,input);
            if (special?.drop === "after") return void req.socket.destroy();
            res.writeHead(special?.status ?? 200,{"content-type":"application/json",...special?.headers}).end(JSON.stringify(answer));
        });
    });
    function own(method: string, input: Record<string,string>): object {
        if (method === "auth.test") return {ok:true,url:"https://shop.slack.com/",team:"Shop",user:"ccc",user_id:"UBOT00001",bot_id:"BBOT00001"};
        if (method === "chat.postMessage") {
            const ts = (Date.now() / 1000).toFixed(3) + String(++count).padStart(3,"0");
            messages.push({ts,...(input.thread_ts ? {thread_ts:input.thread_ts} : {}),user:"UBOT00001",bot_id:"BBOT00001",text:input.text,metadata:JSON.parse(input.metadata) as object});
            return {ok:true,channel:input.channel,ts};
        }
        if (method === "conversations.history") return {ok:true,messages:messages.filter(m => !m.thread_ts && m.ts > (input.oldest ?? "")).toReversed()};
        if (method === "conversations.replies") return {ok:true,messages:messages.filter(m => m.ts === input.ts || m.thread_ts === input.ts)};
        if (method === "conversations.list") return input.cursor ? {ok:true,channels:[{id:"C00000002",name:"alerts-dev",is_member:false}]}
            : {ok:true,channels:[{id:"C00000001",name:"alerts",is_member:true},{id:"C00000003",name:"random",is_member:true}],response_metadata:{next_cursor:"two"}};
        return {ok:false,error:"unknown_method"};
    }
    return {http,asked,messages,answer(change: typeof next) { next = change; },url:() => "http://127.0.0.1:" + (http.address() as AddressInfo).port,
        posted:() => messages.filter(m => m.bot_id === "BBOT00001")};
}
let home: string, s: ReturnType<typeof serverWith>, service: ReturnType<typeof slack>;
beforeEach(async () => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    service = slack();
    await new Promise<void>(done => { (service.http as Server).listen(0,"127.0.0.1",done); });
    s = serverWith();
    await s.connect(folder);
    await s.call("pluginSettings",{plugin:"slack",values:{url:service.url()},secrets:{}});
    await s.call("pluginSettings",{plugin:"slack",values:{},secrets:{token:"xoxb-test"}});
});
afterEach(async () => {
    await s.feature.stop?.();
    service.http.closeAllConnections();
    service.http.close();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
const step = (id: string) => s.service.get("steps","slack/" + id)!;
const context = (more: Partial<StepContext> = {}): StepContext => ({run:"run-1",step:"s",requestId:"request-1",settings:{},signal:new AbortController().signal,
    call:async () => { throw new Error("No operation of CCC is expected."); },...more});
const channel = "C00000001", thread = "1700000000.000100";

it("sends text that cannot call anybody, and a preview sends nothing", async () => {
    const input = {to:channel,text:"끝났습니다 <!channel> & <https://a.example|b>"};
    expect(await step("send").preview!(input,context())).toEqual(input);
    expect(service.asked).toEqual([]);
    const result = await step("send").execute(input,context()) as {output: {ts: string; link: string}};
    expect(result.output.link).toBe("https://shop.slack.com/archives/C00000001/p" + result.output.ts.replace(".",""));
    expect(service.posted()[0].text).toBe("끝났습니다 &lt;!channel&gt; &amp; &lt;https://a.example|b&gt;");
    expect(service.asked.every(a => a.token === "Bearer xoxb-test")).toBe(true);
});

it("finds out whether a message arrived whose answer was lost, and never sends it by itself again", async () => {
    const input = {to:channel,text:"배포했습니다"};
    service.answer(method => method === "chat.postMessage" ? {drop:"after"} : undefined);
    await expect(step("send").execute(input,context())).rejects.toMatchObject({code:"unconfirmed"});
    service.answer(undefined);
    expect(await step("send").reconcile!(input,context())).toEqual({output:expect.objectContaining({channel,ts:service.posted()[0].ts})});
    expect(await step("send").reconcile!(input,context({requestId:"request-2"}))).toBe("not-done");
    // The bot may not read a direct message, so only the user can tell.
    expect(await step("send").reconcile!({...input,to:"U00000001"},context())).toBeUndefined();
    // More messages than were read.
    service.answer(method => method === "conversations.history" ? {body:{ok:true,messages:[],response_metadata:{next_cursor:"more"}}} : undefined);
    expect(await step("send").reconcile!(input,context({requestId:"request-2"}))).toBeUndefined();
    expect(service.asked.filter(a => a.method === "chat.postMessage")).toHaveLength(1);
});

it("waits when Slack limits it, and says what the user has to do", async () => {
    service.answer(method => method === "chat.postMessage" ? {status:429,headers:{"retry-after":"7"},body:{}} : undefined);
    const before = Date.now(), result = await step("send").execute({to:channel,text:"a"},context()) as {wait: {reason: string; until: number}};
    expect(result.wait.reason).toBe("limit");
    expect(result.wait.until - before).toBeGreaterThanOrEqual(7000);
    for (const [error,code,says] of [["not_in_channel","not-invited","/invite"],["invalid_auth","login","토큰"],["missing_scope","permission","chat:write"],["internal_error","unconfirmed","알 수 없습니다"]]) {
        service.answer(method => method === "chat.postMessage" ? {body:{ok:false,error,needed:"chat:write"}} : undefined);
        await expect(step("send").execute({to:channel,text:"a"},context()),error).rejects.toMatchObject({code,message:expect.stringContaining(says)});
    }
});

it("answers a thread once, whatever run or computer was first, but a run may go on in its own", async () => {
    service.messages.push({ts:thread,user:"U00000001",text:"장애"});
    const input = {channel,thread,text:"원인"};
    await step("reply").execute(input,context());
    await step("reply").execute({...input,text:"고쳤습니다"},context({requestId:"request-2"}));
    expect(service.posted().map(m => m.text)).toEqual(["원인","고쳤습니다"]);
    expect(await step("reply").execute(input,context({run:"run-2",requestId:"request-3"}))).toMatchObject({output:{skipped:true,ts:service.posted()[0].ts}});
    await step("reply").execute({...input,once:false},context({run:"run-2",requestId:"request-3"}));
    expect(service.posted()).toHaveLength(3);
    expect(await step("thread").execute({channel,thread},context())).toMatchObject({output:{count:4,text:expect.stringContaining("U00000001: 장애")}});
});

it("starts from new messages of the chosen author, reads alerts, and goes on where it stopped", async () => {
    const seconds = (ago: number) => (Date.now() / 1000 - ago).toFixed(6), found: {id: string; data: Record<string,unknown>}[] = [];
    const trigger = s.service.get("triggers","slack/message")!, watch = (settings: object) => {
        const end = new AbortController();
        trigger.watch({channel,from:"A00000001",without:"resolved",...settings},event => { found.push(event as typeof found[number]); },end.signal);
        return end;
    };
    const raised = vi.fn(() => "notice");
    (s.context.services as {inbox?: unknown}).inbox = {raise:raised,settle:() => undefined};
    service.messages.push({ts:seconds(60),app_id:"A00000001",text:"before it was turned on"});
    const end = watch({}), files = () => readdirSync(work).filter(f => f.startsWith("read-"));
    const work = await until(() => readdirSync(join(home,".ccc/server/plugins"),{recursive:true,encoding:"utf8"}).filter(f => /read-\w+\.json$/.test(f)).map(f => join(home,".ccc/server/plugins",f,".."))[0],"the place is kept");
    await until(() => service.asked.some(a => a.method === "conversations.history"),"the first reading");
    const at = seconds(0);
    service.messages.push({ts:at,app_id:"A00000001",subtype:"bot_message",attachments:[{title:"결제 실패",text:"5xx &gt; 3%",fields:[{title:"service",value:"shop-api"}]}]},
        {ts:seconds(-0.001),app_id:"A00000001",text:"Resolved: 결제 실패"},{ts:seconds(-0.002),user:"U00000009",text:"somebody else"},{ts:seconds(-0.003),app_id:"A00000001",subtype:"channel_join",text:"joined"});
    await until(() => found.length,"the alert",30000);
    expect(found).toEqual([{id:channel + ":" + at,data:{channel,ts:at,author:"A00000001",text:"결제 실패\n5xx > 3%\nservice: shop-api",fields:{service:"shop-api"},link:expect.stringContaining("/archives/C00000001/p")}}]);

    // As if CCC had been off for two hours.
    await until(() => (JSON.parse(readFileSync(join(work,files()[0]),"utf8")) as {at: string}).at > at,"the place is written");
    const file = join(work,files()[0]);
    end.abort();
    writeFileSync(file,JSON.stringify({at:seconds(7200),owner:"earlier"}));
    service.messages.splice(0,service.messages.length,{ts:seconds(5000),app_id:"A00000001",text:"too old"},{ts:seconds(600),app_id:"A00000001",text:"missed"});
    watch({});
    await until(() => found.length === 2,"the missed alert",30000);
    expect(found[1].data.text).toBe("missed");
    await until(() => raised.mock.calls.length,"a word about the old one");
    expect(raised).toHaveBeenCalledWith(expect.objectContaining({title:expect.stringContaining("1개")}));
},90000);

it("does not start without an author, and tells the user when a channel cannot be read", async () => {
    const trigger = s.service.get("triggers","slack/message")!, raised = vi.fn(() => "notice"), end = new AbortController();
    (s.context.services as {inbox?: unknown}).inbox = {raise:raised,settle:() => undefined};
    trigger.watch({channel,from:" "},() => undefined,end.signal);
    await until(async () => (await s.find("slack")).problem?.message.includes("누구의 글로"),"the reason on the card");
    service.answer(method => method === "conversations.history" ? {body:{ok:false,error:"not_in_channel"}} : undefined);
    trigger.watch({channel,from:"*"},() => undefined,end.signal);
    await until(() => raised.mock.calls.length,"a notice");
    expect(raised).toHaveBeenCalledWith(expect.objectContaining({kind:"failed",text:expect.stringContaining("/invite")}));
    end.abort();
});

it("gives agents what they need to set up an automation, and nothing that writes", async () => {
    service.messages.push({ts:"1700000000.000100",app_id:"A00000001",bot_id:"B00000001",username:"Grafana",text:"5xx"});
    const run = async (env: Record<string,string>, calls: [string,object][]) => {
        const child = spawn(process.execPath,[join(folder,"server.mjs")],{env:{PATH:process.env.PATH,...env},stdio:["pipe","pipe","inherit"]});
        let out = "";
        child.stdout.on("data",(chunk: Buffer) => { out += chunk.toString(); });
        for (const [i,[name,input]] of calls.entries()) child.stdin.write(JSON.stringify({jsonrpc:"2.0",id:i,method:"tools/call",params:{name,arguments:input}}) + "\n");
        child.stdin.write(JSON.stringify({jsonrpc:"2.0",id:99,method:"tools/list"}) + "\n");
        await until(() => out.trim().split("\n").length === calls.length + 1,"all answers");
        child.kill();
        const answers = out.trim().split("\n").map(line => JSON.parse(line) as {id: number; result: {isError?: boolean; content: {text: string}[]; tools: {name: string; annotations: object}[]}}).sort((a,b) => a.id - b.id);
        return {values:answers.slice(0,-1).map(a => JSON.parse(a.result.content[0].text) as Record<string,unknown>),tools:answers.at(-1)!.result.tools};
    };
    const {values:[{connected,createApp}],tools} = await run({},[["slack_status",{}]]);
    expect(tools.every(t => (t.annotations as {readOnlyHint: boolean}).readOnlyHint)).toBe(true);
    expect(connected).toBe(false);
    const link = new URL(createApp as string);
    expect(link.origin).toBe("https://api.slack.com");
    expect((JSON.parse(link.searchParams.get("manifest_json")!) as {oauth_config: {scopes: {bot: string[]}}}).oauth_config.scopes.bot).toContain("chat:write");
    const {values} = await run({SLACK_BOT_TOKEN:"xoxb-test",SLACK_URL:service.url()},[["slack_status",{}],["slack_channels",{name:"#alerts"}],["slack_history",{channel}]]);
    expect(values).toEqual([{connected:true,team:"Shop",url:"https://shop.slack.com/",bot:{name:"ccc",id:"UBOT00001"}},
        {channels:[expect.objectContaining({id:"C00000001",joined:true}),expect.objectContaining({id:"C00000002",joined:false})],matches:2},
        {messages:[expect.objectContaining({from:["B00000001","A00000001"],name:"Grafana",text:"5xx"})],more:false}]);
});

it("is offered until it is installed", async () => {
    expect(shipped("linux")).toEqual([expect.objectContaining({id:"slack",title:"Slack",path:expect.stringMatching(/plugins[\\/]slack$/)})]);
    expect((await s.call("pluginList") as unknown as {shipped: unknown[]}).shipped).toEqual([]);
});
