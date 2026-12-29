import { spawn } from "node:child_process";
import { getEventListeners } from "node:events";
import type { Server } from "node:http";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { AutomationTrigger, StepContext } from "@ccc/plugin-sdk";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readyMade } from "../automation/domain/ready.js";
import { shipped, shippedNow } from "../plugin/composition/kit.js";
import { serverWith, until } from "./helpers/plugins.js";
import { slackPlugin as folder, slackService } from "./helpers/slack.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

let home: string, s: ReturnType<typeof serverWith>, service: ReturnType<typeof slackService>;
beforeEach(async () => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    service = slackService();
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

it("fits the ready automations that an agent fills in", () => {
    const slack = readyMade.filter(r => r.needs.some(n => n.startsWith("slack/")));
    expect(slack).not.toEqual([]);
    for (const {definition:{trigger,steps}} of slack) {
        const known = s.service.get("triggers",trigger.type)!;
        expect(known.settings!.map(x => x.key)).toEqual(expect.arrayContaining(Object.keys(trigger.settings)));
        // Every value of the event that a step names.
        const names = [...JSON.stringify(steps).matchAll(/\{\{(\w+)\}\}/g)].map(m => m[1]);
        expect(Object.keys((known.output as {properties: object}).properties)).toEqual(expect.arrayContaining(names));
        for (const {type,input} of steps.filter(x => x.type.startsWith("slack/"))) {
            const {properties,required} = s.service.get("steps",type)!.input as {properties: object; required: string[]};
            expect(Object.keys(properties)).toEqual(expect.arrayContaining(Object.keys(input)));
            expect(Object.keys(input)).toEqual(expect.arrayContaining(required));
        }
    }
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

it("waits as well when Slack limits what a step reads", async () => {
    service.messages.push({ts:thread,user:"U00000001",text:"장애"});
    for (const limited of ["auth.test","conversations.replies"]) {
        service.answer(method => method === limited ? {status:429,headers:{"retry-after":"7"},body:{}} : undefined);
        const waits = {wait:{reason:"limit",key:"slack",until:expect.any(Number)}};
        expect(await step("reply").execute({channel,thread,text:"원인"},context()),limited).toEqual(waits);
        if (limited === "conversations.replies") expect(await step("thread").execute({channel,thread},context())).toEqual(waits);
    }
    service.answer(method => method === "conversations.replies" ? {body:{ok:false,error:"not_in_channel"}} : undefined);
    await expect(step("thread").execute({channel,thread},context())).rejects.toMatchObject({code:"not-invited"});
    expect(service.posted()).toEqual([]);
});

it("keeps the first and the newest of a long thread and says what is missing", async () => {
    const read = async () => (await step("thread").execute({channel,thread},context()) as {output: {text: string; count: number; cut: boolean}}).output;
    const answers = (many: number, long: number) => Array.from({length:many},(_,i) => ({ts:"1700000001." + String(i).padStart(6,"0"),thread_ts:thread,user:"U00000002",text:"답글" + i + " " + "가".repeat(long)}));
    service.messages.push({ts:thread,user:"U00000001",text:"장애"},...answers(3,10));
    const short = await read();
    expect(short).toMatchObject({count:4,cut:false});
    expect(short.text).not.toContain("줄였습니다");
    service.messages.splice(1,3,...answers(30,1000));
    const long = await read(), kept = [...long.text.matchAll(/답글(\d+) /g)].map(m => Number(m[1]));
    expect(long).toMatchObject({count:31,cut:true});
    expect(long.text.length).toBeLessThanOrEqual(19000);
    expect(long.text).toMatch(/^U00000001: 장애\n\n\(가운데 답글 \d+개는 줄였습니다\)\n\n/);
    expect(kept).toEqual(Array.from({length:kept.length},(_,i) => 30 - kept.length + i));
    expect(kept.length).toBeGreaterThan(15);
    expect(long.text).toContain("답글 " + (30 - kept.length) + "개는");
    // Neither a long first message nor a long newest one takes the place of the other.
    service.messages.splice(0,service.messages.length,{ts:thread,user:"U00000001",text:"장애" + "나".repeat(14000)},...answers(2,14000));
    const large = await read();
    expect(large.text.length).toBeLessThanOrEqual(19000);
    expect(large.text).toMatch(/^U00000001: 장애.*가운데 답글 1개는.*답글1 가/s);
    // Slack lists the oldest first, so the newest are those that were not read.
    service.answer(method => method === "conversations.replies" ? {body:{ok:true,messages:[{ts:thread,user:"U00000001",text:"장애"}],response_metadata:{next_cursor:"more"}}} : undefined);
    expect(await read()).toMatchObject({cut:true,text:expect.stringMatching(/최신 답글은 읽지 못했습니다\)$/)});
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
    expect(found).toEqual([{id:channel + ":" + at,at:Math.round(Number(at) * 1000),data:{channel,ts:at,author:"A00000001",text:"결제 실패\n5xx > 3%\nservice: shop-api",fields:{service:"shop-api"},link:expect.stringContaining("/archives/C00000001/p")}}]);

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

it("tells what it read last once more when it begins again, because CCC may have ended before it stored that", async () => {
    const seconds = (ago: number) => (Date.now() / 1000 - ago).toFixed(6), found: string[] = [], raised = vi.fn(() => "notice");
    (s.context.services as {inbox?: unknown}).inbox = {raise:raised,settle:() => undefined};
    const watch = () => { const end = new AbortController(); s.service.get("triggers","slack/message")!.watch({channel,from:"A00000001"},event => { found.push((event.data as {text: string}).text); },end.signal); return end; };
    const end = watch(), work = await until(() => readdirSync(join(home,".ccc/server/plugins"),{recursive:true,encoding:"utf8"}).find(f => /read-\w+\.json$/.test(f)),"the place is kept");
    await until(() => service.asked.some(a => a.method === "conversations.history"),"the first reading");
    end.abort();
    writeFileSync(join(home,".ccc/server/plugins",work),JSON.stringify({at:seconds(30),owner:"earlier"}));
    service.messages.splice(0,service.messages.length,{ts:seconds(3000),app_id:"A00000001",text:"long done"},{ts:seconds(60),app_id:"A00000001",text:"perhaps lost"},{ts:seconds(5),app_id:"A00000001",text:"new"});
    watch();
    await until(() => found.includes("new"),"the new one",30000);
    expect(found).toEqual(["perhaps lost","new"]);
},60000);

it("tells again what it reported before a long break, but not what it left out as too old", async () => {
    const seconds = (ago: number) => (Date.now() / 1000 - ago).toFixed(6), found: string[] = [], raised = vi.fn(() => "notice");
    (s.context.services as {inbox?: unknown}).inbox = {raise:raised,settle:() => undefined};
    const watch = () => { const end = new AbortController(); s.service.get("triggers","slack/message")!.watch({channel,from:"A00000001"},event => { found.push((event.data as {text: string}).text); },end.signal); return end; };
    const end = watch(), work = await until(() => readdirSync(join(home,".ccc/server/plugins"),{recursive:true,encoding:"utf8"}).find(f => /read-\w+\.json$/.test(f)),"the place is kept");
    await until(() => service.asked.some(a => a.method === "conversations.history"),"the first reading");
    end.abort();
    writeFileSync(join(home,".ccc/server/plugins",work),JSON.stringify({at:seconds(7200),late:seconds(7400),owner:"earlier"}));
    service.messages.splice(0,service.messages.length,...[[7500,"left out"],[7300,"perhaps lost"],[5000,"too old"],[5,"new"]].map(([ago,text]) => ({ts:seconds(ago as number),app_id:"A00000001",text})));
    watch();
    await until(() => found.includes("new") && raised.mock.calls.length,"the new one and the notice",30000);
    expect(found).toEqual(["perhaps lost","new"]);
    expect(raised).toHaveBeenCalledWith(expect.objectContaining({title:expect.stringContaining("1개")}));
},60000);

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

/** The trigger in this process, for what cannot be seen or waited for from outside. */
async function inside(raise: (input: {title: string; text: string}) => void) {
    const {activate} = await import(pathToFileURL(join(folder,"main.mjs")).href) as {activate(context: object): void};
    let trigger!: AutomationTrigger;
    activate({settings:{token:"xoxb-test",url:service.url()},signal:new AbortController().signal,call:async (_name: string, input: {title: string; text: string}) => { raise(input); },
        register:(kind: string, item: AutomationTrigger) => { if (kind === "triggers") trigger = item; }});
    return trigger;
}

it("leaves nothing on the signal of a trigger that asks for years", async () => {
    const trigger = await inside(() => undefined), {signal} = new AbortController();
    for (let i = 0; i < 3; i++) await trigger.past!({channel,from:"*"},50,signal);
    expect(getEventListeners(signal,"abort")).toEqual([]);
});

it("tells once about each time that a channel cannot be read, whatever failed first", async () => {
    const told: string[] = [], end = new AbortController(), before = process.cwd();
    const refused = {ok:false,error:"not_in_channel"}, lost = "lost", fine = {ok:true,messages:[]};
    let next: object | string = lost, asked = 0;
    // No real connection: it has timers of its own, and would answer after a time that nothing here controls.
    vi.stubGlobal("fetch",async (address: URL) => {
        if (!address.pathname.endsWith("/conversations.history")) return Response.json({ok:true,user_id:"UBOT00001",url:"https://shop.slack.com/"});
        asked++;
        if (typeof next === "string") throw new TypeError(next);
        return Response.json(next);
    });
    process.chdir(home);
    vi.useFakeTimers({toFake:["setTimeout","clearTimeout"]});
    const look = async (answer: object | string) => {
        const already = asked;
        next = answer;
        while (asked === already) { await vi.advanceTimersByTimeAsync(10000); await new Promise(done => setImmediate(done)); }
        // Until it rests again, all of this look is over.
        while (!vi.getTimerCount()) await new Promise(done => setImmediate(done));
    };
    try {
        const trigger = await inside(({text}) => { told.push(text); });
        trigger.watch({channel,from:"*"},() => undefined,end.signal);
        await look(lost);
        expect(told).toEqual([]);
        await look(refused);
        expect(told).toEqual([expect.stringContaining("/invite")]);
        await look(refused);
        for (let i = 0; i < 7; i++) await look(lost);
        expect(told).toHaveLength(1);
        await look(fine);
        for (let i = 0; i < 5; i++) await look(lost);
        expect(told).toHaveLength(1);
        await look(lost);
        await look(lost);
        expect(told).toEqual([expect.anything(),expect.stringContaining("연결하지 못했습니다")]);
    } finally {
        end.abort();
        vi.unstubAllGlobals();
        vi.useRealTimers();
        process.chdir(before);
    }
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

it("is followed in the folder of the CCC that runs, not in that of an earlier one", () => {
    expect(shippedNow("slack","C:\\CCC\\runtime\\old\\dist\\plugins\\slack")).toBe(folder);
    expect(shippedNow("slack","/home/me/plugins/slack")).toBe("/home/me/plugins/slack");
    expect(shippedNow("other","/opt/ccc/dist/plugins/other")).toBe("/opt/ccc/dist/plugins/other");
});

it("offers channels, people and authors by their present names, and says what is missing", async () => {
    const list = async (from: string, given: object = {}) => (await s.call("pluginChoices",{from:"slack/" + from,given})) as unknown as {code?: string; message?: string; uses: string[]; choices: {value: string; label: string}[]};
    const labels = async (from: string, given?: object) => Object.fromEntries((await list(from,given)).choices.map(c => [c.value,c.label]));
    expect(await labels("channel")).toEqual({C00000001:"#alerts",C00000003:"#random",G00000004:"🔒 ops"});
    service.rename("incidents");
    expect(await labels("place")).toEqual({C00000001:"#incidents",C00000003:"#random",G00000004:"🔒 ops",U00000001:"민수 (DM)"});
    expect(await labels("author")).toEqual({"*":"채널의 모두"});
    service.messages.push({ts:"1700000000.000001",user:"U00000001",text:"a"},{ts:"1700000001.000001",bot_id:"B00000001",app_id:"A00000001",username:"Grafana",text:"b"},{ts:"1700000002.000001",bot_id:"B00000001",app_id:"A00000001",username:"Grafana",text:"c"});
    expect(await labels("author",{channel})).toEqual({"*":"채널의 모두",U00000001:"민수",A00000001:"Grafana (앱)"});
    expect((await list("author")).uses).toEqual(["channel"]);
    service.answer(() => ({body:{ok:false,error:"invalid_auth"}}));
    expect(await list("channel")).toMatchObject({message:expect.stringContaining("토큰")});
    expect(await list("nothing")).toMatchObject({code:"not-found"});
});

it("shows for a trial what it would have reported before, the newest first, and starts nothing", async () => {
    service.messages.push({ts:"1700000000.000100",app_id:"A00000001",text:"first"},{ts:"1700000001.000100",user:"U00000009",text:"other"},{ts:"1700000002.000100",app_id:"A00000001",text:"second"},{ts:"1700000003.000100",app_id:"A00000001",text:"Resolved"});
    const trigger = s.service.get("triggers","slack/message")!, settings = {channel,from:"A00000001",without:"resolved"}, {signal} = new AbortController();
    expect(await trigger.past!(settings,50,signal)).toMatchObject([{id:channel + ":1700000002.000100",at:1700000002000,data:{text:"second"}},{data:{text:"first"}}]);
    expect(await trigger.past!(settings,1,signal)).toHaveLength(1);
    expect(service.posted()).toEqual([]);
});
