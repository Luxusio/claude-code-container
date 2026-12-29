import { systemFolders } from "./helpers/programs.js";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nativeArguments } from "../agent/adapters/native.js";
import { assigned, called, longestAssigned, maximumFields, overdue, questions, quietFor, reminder, startsWithin, type Field } from "../agent/domain/assignment.js";
import { nativeProjects } from "../project/composition/native.js";
import { delegatedJobs, sessionEnd } from "../server/adapters/jobs.js";
import { readCoordinator, serverDirectory } from "../server/adapters/state.js";
import { createEvents } from "../server/application/events.js";
import { delegation } from "../server/composition/delegation.js";
import { createSessions, type HostedProject } from "../server/composition/sessions.js";
import type { AccountService, AutomationService, Work } from "../server/presentation/services.js";
import { ownerClient } from "../terminal/adapters/owner-client.js";
import { preparePrivateDirectory } from "../terminal/adapters/state.js";
import { gone, launcher, stopOwner, temporaryHome } from "./helpers/terminal-owner.js";
import { trialHome } from "../../scripts/real-tests/trial-home.cjs";

// A real terminal owner, real processes, the real coordinator, its tools and the real hook commands. Only the CLI is a stand-in: it runs its Stop hooks
// like the documentation says and follows a script. How the real CLIs behave was not checked.
let home: string, project: string, conversations: Map<string,string>;
/** Which sessions got the tools for automations, and who began their turn. */
const offered = new Map<string,() => boolean>();
const automations = {tools:(_server: unknown, {session,asked}: {session: string; asked(): boolean}) => void offered.set(session,asked)} as unknown as AutomationService;
const servers: {stop(): void}[] = [];
const local = it.skipIf(process.platform === "win32");
/** Words of the task: `early` stops once before it reports, `silent` never reports, `mute` runs no hook, `wrong` tries a wrong value first, `stay` waits for the file `go`. */
const standIn = `const fs=require("node:fs"),{spawnSync}=require("node:child_process"),args=process.argv.slice(2),text=args.at(-1),home=process.env.HOME;
const note=x=>fs.appendFileSync(home+"/runs",JSON.stringify(x)+"\\n");
note({pid:process.pid,args,tty:process.stdout.isTTY===true});
const settings=args.includes("--settings")?JSON.parse(args[args.indexOf("--settings")+1]):undefined;
const hooks=event=>settings.hooks[event].flatMap(g=>g.hooks.map(h=>h.command));
const fire=(event,extra={})=>hooks(event).map(c=>spawnSync("/bin/sh",["-c",c],{input:JSON.stringify({hook_event_name:event,session_id:"0b0b0b0b-1111-4111-8111-111111111111",prompt:text,...extra}),encoding:"utf8"}).stdout).filter(Boolean).map(t=>JSON.parse(t));
const url=process.env.CCC_AGENT_URL,rpc=async(method,params)=>{const r=await fetch(url+"/mcp",{method:"POST",headers:{Authorization:"Bearer "+process.env.CCC_AGENT_KEY,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})});return (await r.json()).result;};
const report=(result,fields)=>rpc("tools/call",{name:"finish_task",arguments:{result,...(fields?{fields}:{})}});
const stop=extra=>{const out=fire("Stop",extra).filter(o=>o.decision);note({stopped:out});return out.length>0;};
(async()=>{
 setInterval(()=>{},1000);
 if(text.includes("mute"))return;
 fire("UserPromptSubmit");
 const tool=(await rpc("tools/list",{})).tools.find(t=>t.name==="finish_task");note({tool});
 if(text.includes("task_input"))note({input:JSON.parse((await rpc("tools/call",{name:"task_input",arguments:{}})).content[0].text)});
 if(text.includes("early")||text.includes("silent")){if(stop({background_tasks:text.includes("busy")?[{id:"x"}]:[]})&&text.includes("silent"))stop({background_tasks:text.includes("busy")?[{id:"x"}]:[]});}
 if(text.includes("decide")){note({asked:await rpc("tools/call",{name:"ask_user",arguments:{question:"어떻게 저장할까요?",choices:["파일","데이터베이스"],recommended:1,why:"여러 곳에서 씁니다."}})});
  const hook=hooks("Stop").map(c=>require("node:child_process").execFile("/bin/sh",["-c",c],(e,out)=>{if(!c.includes(" stopping "))return;if(!out)return note({over:true});note({answered:JSON.parse(out).reason});report("고른 방법대로 했습니다").then(()=>stop())}));
  hook.forEach(h=>h.stdin.end(JSON.stringify({hook_event_name:"Stop"})));return;}
 if(text.includes("silent")){while(!fs.existsSync(home+"/go"))await new Promise(r=>setTimeout(r,20));fire("UserPromptSubmit");}
 while(text.includes("stay")&&!fs.existsSync(home+"/go"))await new Promise(r=>setTimeout(r,20));
 if(text.includes("wrong"))note({refused:await report("x",{fixable:"yes"})});
 if(text.includes("again")){for(let i=0;i<5;i++)await report("x",{fixable:"yes"});await report("찾지 못함",{fixable:"unknown",level:"low"});return;}
 note({said:await report("원인: 만료",tool.inputSchema.properties.fields?{fixable:true,level:"high"}:undefined)});
 if(text.includes("goes on")){await new Promise(r=>setTimeout(r,5));fire("UserPromptSubmit");}
 stop();
})();`;
type Line = {input?: any; asked?: any; answered?: string; over?: boolean; pid?: number; args?: string[]; tty?: boolean; tool?: any; stopped?: {reason: string}[]; refused?: any; said?: any};
const lines = (): Line[] => existsSync(join(home,"runs")) ? readFileSync(join(home,"runs"),"utf8").trim().split("\n").map(l => JSON.parse(l) as Line) : [];

beforeEach(() => {
    home = temporaryHome();
    conversations = new Map();
    offered.clear();
    vi.stubEnv("HOME",home);
    vi.stubEnv("PATH",join(home,"bin") + systemFolders);
    for (const name of ["CCC_PROFILE","CCC_CODEX_ACCOUNTS","CCC_CLAUDE_ACCOUNTS"]) vi.stubEnv(name,"");
    for (const folder of ["bin","app"]) mkdirSync(join(home,folder),{recursive:true});
    writeFileSync(join(home,"bin/claude"),"#!" + process.execPath + "\n" + standIn,{mode:0o755});
    preparePrivateDirectory(serverDirectory());
    project = nativeProjects().open(join(home,"app")).project.id;
});
afterEach(async () => {
    for (const s of servers.splice(0)) s.stop();
    await stopOwner(home);
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});
async function server() {
    const owner = ownerClient({launcher}), client = randomUUID(), events = createEvents(Date.now,e => { throw e; }), projects = nativeProjects(), entry = join(home,"none.cjs");
    let host: HostedProject | undefined, changes = 0;
    events.subscribe(e => { if (e.type === "delegate.changed") changes++; });
    const accounts = () => ({conversation:(session: string, id: string) => void conversations.set(session,id),conversationsOf:() => conversations}) as unknown as AccountService;
    const sessions = createSessions({projects,owner,entry,accounts,hosted:() => host,host:async () => host!});
    const jobs = delegatedJobs(owner,project,client);
    const work = delegation({projects,events,entry,client,sessions:() => sessions,accounts,automations:() => automations,started() { /* not needed */ },report:e => { throw e; }});
    let port = 0;
    const saved = readCoordinator(project), coordinator = work.coordinate(project,jobs,saved,() => port);
    coordinator.server.listen(saved?.port ?? 0,"127.0.0.1");
    await once(coordinator.server,"listening");
    port = (coordinator.server.address() as {port: number}).port;
    const watch = (session: string) => void sessionEnd(owner,project,session,() => coordinator.registry.confirm(session)).then(end => { if (end) coordinator.close(session,end.known ? "closed" : "unknown"); });
    host = {coordinator,port,watch};
    coordinator.save();
    for (const s of coordinator.registry.saved()) if (s.phase === "open") watch(s.id);
    const own = {stop() { coordinator.detach(); owner.close(); coordinator.server.closeAllConnections(); coordinator.server.close(); }};
    servers.push(own);
    return {service:work.service(() => host,async () => host!),sessions,registry:coordinator.registry,changes:() => changes,
        async stop() { servers.splice(servers.indexOf(own),1); own.stop(); await once(coordinator.server,"close").catch(() => undefined); }};
}
type Server = Awaited<ReturnType<typeof server>>;
const fields: Field[] = [{name:"fixable",title:"고칠 수 있음",type:"boolean"},{name:"level",title:"심각도",type:"choice",choices:["low","high"]}];
const work = (prompt: string, extra: Partial<Work> = {}): Work => ({requestId:randomUUID(),project,environment:"local",runtime:"claude",prompt,title:"알림 분석",...extra});
const row = async (s: Server, id: string) => (await s.sessions.list(project)).sessions.find(x => x.id === id);

local("opens an ordinary session with the message, takes the reported values and ends it", async () => {
    const s = await server(), request = work("원인을 찾아줘 wrong",{fields}), [a,b] = await Promise.all([s.service.start(request),s.service.start(request)]);
    expect(b).toEqual(a);
    expect(await s.service.wait(project,a.session)).toEqual({state:"completed",answer:"원인: 만료",fields:{fixable:true,level:"high"}});
    const [run,{tool}] = lines();
    expect(run).toMatchObject({tty:true});
    expect(run.args!.at(-1)).toBe(assigned(request.prompt));
    expect(run.args).not.toContain("-p");
    expect(tool.inputSchema.properties.fields).toMatchObject({required:["fixable","level"],additionalProperties:false,properties:{fixable:{anyOf:[{type:"boolean"},{const:"unknown"}],description:expect.stringMatching(/^고칠 수 있음 .*unknown/)},level:{enum:["low","high"]}}});
    // The agent hears what was wrong and nothing of it was taken.
    expect(lines().find(l => l.refused)!.refused).toMatchObject({isError:true});
    await vi.waitFor(() => expect(lines().some(l => l.said && !l.said.isError)).toBe(true));
    expect(await gone(run.pid!)).toBe(true);
    await vi.waitFor(async () => expect(await row(s,a.session)).toMatchObject({state:"exited",origin:"automation",mode:"pty",title:"알림 분석 · Claude 1",agent:{phase:"completed",job:true}}));
    expect(s.registry.notifications()).toEqual([]);
    // Neither the task nor the result is in the state of the links.
    expect(JSON.stringify(readCoordinator(project))).not.toMatch(/원인/);
    // The next server still has the result, and it goes with the session.
    await s.stop();
    const next = await server();
    expect(await next.service.find(project,request.requestId)).toBe(a.session);
    expect(await next.service.start(request)).toEqual(a);
    expect(await next.service.outcome(project,a.session)).toMatchObject({answer:"원인: 만료",fields:{fixable:true}});
    await expect(next.service.start({...request,fields:[]})).rejects.toMatchObject({code:"conflict"});
    await next.sessions.remove({project,id:a.session});
    expect(readdirSync(join(home,".ccc/server/reports"))).toEqual([]);
    expect(lines().filter(l => l.pid)).toHaveLength(1);
});

local("tells the user when reports keep failing, and lets them decide what the agent could not find out", async () => {
    const s = await server(), {session} = await s.service.start(work("again",{fields}));
    expect(await s.service.wait(project,session)).toEqual({state:"completed",answer:"찾지 못함",fields:{fixable:"unknown",level:"low"}});
    expect(s.registry.notifications()).toMatchObject([{session,text:questions.wrong}]);
    await s.service.decide(project,session,"fixable",true);
    // A repetition and a value that the agent did know change nothing.
    await s.service.decide(project,session,"fixable",false);
    await s.service.decide(project,session,"level",false);
    expect((await s.service.outcome(project,session)).fields).toEqual({fixable:true,level:"low"});
});

local("asks an agent once that stops without a result, and then the user", async () => {
    const s = await server(), early = await s.service.start(work("early"));
    expect(await s.service.wait(project,early.session)).toEqual({state:"completed",answer:"원인: 만료",fields:{}});
    expect(lines().filter(l => l.stopped).map(l => l.stopped!.map(o => o.reason))[0]).toEqual([reminder]);
    const {session} = await s.service.start(work("silent"));
    await vi.waitFor(async () => expect(await s.service.outcome(project,session)).toEqual({state:"running",waiting:true}));
    expect(s.registry.notifications().filter(n => n.status === "new")).toMatchObject([{session,kind:"input",text:questions.silent}]);
    expect(await row(s,session)).toMatchObject({state:"running",activity:{state:"waiting"},agent:{job:false}});
    // The user opens it and goes on. Its question is settled by that.
    const before = s.changes();
    writeFileSync(join(home,"go"),"");
    expect(await s.service.wait(project,session)).toMatchObject({state:"completed"});
    expect(s.changes()).toBeGreaterThan(before);
    expect(s.registry.notifications().filter(n => n.status === "new")).toEqual([]);
});

local("keeps a session in which the user went on after the result", async () => {
    const s = await server(), {session} = await s.service.start(work("goes on"));
    expect(await s.service.wait(project,session)).toMatchObject({state:"completed"});
    await vi.waitFor(() => expect(lines().some(l => l.stopped)).toBe(true));
    await new Promise(next => setTimeout(next,300));
    expect(await row(s,session)).toMatchObject({state:"running",agent:{phase:"open",job:false}});
});

local("ends a cancelled one, and tells a session that ended without a result", async () => {
    const s = await server(), [one,two] = [await s.service.start(work("stay one")),await s.service.start(work("stay two"))];
    await vi.waitFor(() => expect(lines().filter(l => l.tool)).toHaveLength(2));
    const pid = (word: string) => lines().find(l => l.args?.at(-1)?.startsWith(word))!.pid!;
    await s.service.cancel(project,one.session);
    expect(await s.service.wait(project,one.session)).toEqual({state:"cancelled"});
    expect(await gone(pid("stay one"))).toBe(true);
    process.kill(pid("stay two"),"SIGKILL");
    expect(await s.service.wait(project,two.session)).toEqual({state:"failed",reason:"결과를 알리지 않고 세션이 끝났습니다."});
    await vi.waitFor(async () => expect((await row(s,one.session))?.agent).toMatchObject({phase:"cancelled",job:true}));
});

local("follows a running one across servers and takes its report there", async () => {
    const first = await server(), {session} = await first.service.start(work("stay",{fields}));
    await vi.waitFor(() => expect(lines().some(l => l.tool)).toBe(true));
    await first.stop();
    const second = await server();
    expect(await second.service.outcome(project,session)).toEqual({state:"running"});
    writeFileSync(join(home,"go"),"");
    expect(await second.service.wait(project,session)).toMatchObject({state:"completed",fields:{level:"high"}});
});

local("asks the user when the CLI never took the message or stays silent for long", async () => {
    const now = vi.spyOn(Date,"now"), at = Date.now(), s = await server();
    try {
        const {session} = await s.service.start(work("mute"));
        s.registry.look();
        expect(s.registry.notifications()).toEqual([]);
        now.mockReturnValue(at + startsWithin + 60_000);
        s.registry.look(); s.registry.look();
        expect(s.registry.notifications()).toMatchObject([{session,text:questions.start}]);
        expect(await s.service.outcome(project,session)).toEqual({state:"running",waiting:true});
    } finally { now.mockRestore(); }
});

local("asks in the middle of its work, also through a new server, and goes on with the answer", async () => {
    const first = await server(), {session} = await first.service.start(work("decide"));
    await vi.waitFor(async () => expect(await first.service.outcome(project,session)).toEqual({state:"running",waiting:true}));
    const [question] = first.registry.notifications();
    expect(question).toMatchObject({kind:"input",status:"new",text:"어떻게 저장할까요?\n\n추천: 데이터베이스\n여러 곳에서 씁니다.",choices:[{id:"데이터베이스",label:"데이터베이스"},{id:"파일",label:"파일"}]});
    await first.stop();
    const second = await server();
    // The inbox keeps the question and gives it back.
    await new Promise(next => setTimeout(next,1500));
    second.registry.restore([question]);
    await new Promise(next => setTimeout(next,1200));
    expect(lines().filter(l => l.answered || l.over)).toEqual([]);
    const picked = vi.fn();
    second.registry.respond(question.id,"파일",picked);
    expect(await second.service.wait(project,session)).toMatchObject({state:"completed",answer:"고른 방법대로 했습니다"});
    expect(picked).toHaveBeenCalledOnce();
    const {answered} = lines().find(l => l.answered)!;
    expect(answered).toContain('"from":"operator","text":"파일"');
});

local("leaves the terminal to the user who answers there", async () => {
    const s = await server(), {session} = await s.service.start(work("decide"));
    await vi.waitFor(() => expect(s.registry.notifications()).toHaveLength(1));
    const [{id}] = s.registry.notifications();
    s.registry.typed(session); // nothing waits there yet
    await vi.waitFor(async () => expect((await row(s,session))?.agent).toBeDefined());
    await vi.waitFor(() => { s.registry.typed(session); expect(lines().some(l => l.over)).toBe(true); },{timeout:5000});
    // Nobody would hand over an answer from elsewhere now, so it is refused instead of kept.
    expect(() => s.registry.respond(id,"파일")).toThrow(/terminal/);
    s.registry.heard(session,"UserPromptSubmit");
    expect(await s.service.outcome(project,session)).toEqual({state:"running"});
});

it("waits longer for an agent that has work in the background", () => {
    const base = {fields:[],at:0};
    expect(overdue({...base,quiet:5},true,quietFor)).toBeUndefined();
    expect(overdue({...base,quiet:5},true,quietFor + 5)).toBe("silent");
    for (const over of [{reported:1},{cancelled:true},{question:"q"}]) expect(overdue({...base,quiet:5,...over},true,quietFor * 2)).toBeUndefined();
    expect(overdue(base,true,quietFor * 9)).toBeUndefined();
});

it("adds the report to the commands of a task only, without a question to the user for it", () => {
    const url = "http://127.0.0.1:1", prompt = {text:"x",mode:"terminal" as const};
    const claude = (reports?: boolean) => { const args = nativeArguments("claude",url,undefined,{...prompt,reports}); return JSON.parse(args[args.indexOf("--settings") + 1]) as {hooks: {Stop: unknown[]}; permissions?: unknown}; };
    const list = ["task_list","task_add","task_update","automation_guide","automation_show","automation_try","automation_save",
        "thread_list","thread_read","thread_start","thread_message","thread_done","decision_list","decision_add","file_show","folder_request","read_agent_inbox","report_agent_message","notify_operator","ask_user"].map(t => "mcp__ccc_agent__" + t);
    expect([claude().hooks.Stop.length,claude().permissions]).toEqual([1,{allow:list}]);
    expect([claude(true).hooks.Stop.length,claude(true).permissions]).toEqual([2,{allow:[...list,"mcp__ccc_agent__finish_task","mcp__ccc_agent__task_input"]}]);
    const codex = (reports?: boolean) => nativeArguments("codex",url,undefined,{...prompt,reports}).join("\n");
    expect(codex()).not.toContain("finish_task");
    expect(codex(true)).toContain('mcp_servers.ccc_agent.tools.finish_task.approval_mode="approve"');
    // Every hook that is not trusted would make Codex ask.
    expect([codex(),codex(true)].map(text => text.match(/config\.toml:stop:\d:0/g)!.length)).toEqual([2,3]);
    expect(assigned("/review 12")).toBe("/review 12");
    expect(assigned("").length).toBeLessThan(longestAssigned);
    expect(maximumFields).toBeGreaterThan(8);
});

it("puts only plain words behind a command of Claude, because skills can run them in a shell", () => {
    const skill = {plugin:"ops",command:"cause"}, message = (input: string, provider = "claude") => called(provider,skill,input);
    for (const plain of ["PROJ-12","결제 실패 원인을 찾아 줘. 5분 안에!","shop/api#31 a@b.c"]) expect(message(plain)).toEqual({message:"/ops:cause " + plain});
    for (const risky of ["1; rm -rf x","a\nb","$(id)","!`id`","x --repo y","/other","x /other","x @/etc/hosts","a | b","\"a","-x","a > b","a & b"])
        expect(message(risky)).toEqual({message:expect.stringMatching(/^\/ops:cause Read the input [\w ]+ first\.$/),kept:risky});
    expect(message("a\n`b`","codex")).toEqual({message:assigned("$ops:cause a\n`b`")});
    expect(called("claude",{command:"review"},"x").message).toBe("/review x");
    expect([message(" "),called("codex",skill,"")]).toEqual([{message:"/ops:cause"},{message:assigned("$ops:cause")}]);
});

local("hands the input of a skill over with a tool, keeps it until the report, and asks for the result when the agent stops", async () => {
    const s = await server(), request = work("알림: `id`; $HOME\n<b>",{skill:{plugin:"ops",command:"cause"}}), {session} = await s.service.start(request);
    expect(await s.service.wait(project,session)).toMatchObject({state:"completed"});
    expect(lines()[0].args!.at(-1)).toMatch(/^\/ops:cause Read/);
    expect(lines().find(l => l.input)!.input).toEqual({input:request.prompt});
    expect(readdirSync(join(home,".ccc/server/reports"))).toEqual([session + ".json"]);
    await expect(s.service.start({...request,skill:{plugin:"ops",command:"other"}})).rejects.toMatchObject({code:"conflict"});
    await expect(s.service.start(work("x",{runtime:"antigravity",skill:{command:"a"}}))).rejects.toMatchObject({code:"unsupported"});
});

local("goes on in the conversation of earlier work, once its session has ended", async () => {
    const s = await server(), {session} = await s.service.start(work("goes on"));
    expect(await s.service.wait(project,session)).toMatchObject({state:"completed"});
    await vi.waitFor(() => expect(conversations.get(session)).toBeDefined());
    const next = work("고쳐 줘",{continues:session});
    await expect(s.service.start(next)).rejects.toMatchObject({code:"conversation-open"});
    process.kill(lines()[0].pid!,"SIGKILL");
    await vi.waitFor(async () => expect((await row(s,session))?.state).toBe("exited"));
    // The refused request left nothing behind and may try again.
    const {session:second} = await s.service.start(next);
    expect(await s.service.wait(project,second)).toMatchObject({state:"completed"});
    expect(lines().filter(l => l.args)[1].args!.slice(-3)).toEqual(["--resume",conversations.get(session),assigned("고쳐 줘")]);
    await expect(s.service.start(work("x",{continues:randomUUID()}))).rejects.toMatchObject({code:"conversation-unknown"});
    expect(nativeArguments("codex","http://x",undefined,{text:"말",mode:"terminal"},[],{conversation:["resume","id"]}).slice(-3)).toEqual(["resume","id","말"]);
});

local("offers automations only where the user speaks, and knows whose words began the turn", async () => {
    const s = await server(), own = await s.service.start(work("stay",{said:true})), given = await s.service.start(work("silent"));
    await vi.waitFor(() => expect(lines().filter(l => l.tool)).toHaveLength(2));
    // The user wrote the first one on the page. The other one is the work of an automation.
    expect([...offered.keys()]).toEqual([own.session]);
    expect([own,given].map(x => s.registry.askedByUser(x.session))).toEqual([true,false]);
    expect(await row(s,own.session)).toMatchObject({origin:"user"});
    // Now they write in that session as well.
    await vi.waitFor(async () => expect(await s.service.outcome(project,given.session)).toEqual({state:"running",waiting:true}));
    writeFileSync(join(home,"go"),"");
    await vi.waitFor(() => expect(s.registry.askedByUser(given.session)).toBe(true));
    await s.service.wait(project,own.session);
});

local("knows the conversation of Codex after more output than is kept", async () => {
    const owner = ownerClient({launcher}), client = randomUUID(), jobs = delegatedJobs(owner,project,client,undefined,20), finish = vi.fn();
    servers.push({stop:() => owner.close()});
    const script = `const say = e => console.log(JSON.stringify(e)); say({type:"thread.started",thread_id:"talk-2"});
        setTimeout(() => { say({type:"item.completed",item:{type:"command_execution",aggregated_output:"x".repeat(400000)}}); say({type:"item.completed",item:{type:"agent_message",text:"ok"}}); },1500);`;
    jobs.launch(randomUUID(),"codex",finish,async () => ({label:"Job",size:{cols:80,rows:24},
        command:{file:process.execPath,args:["-e",script],cwd:home,env:{PATH:process.env.PATH!,...trialHome(home)},mode:"pipe"},
        refs:{checkouts:[client],cwdRef:client,environment:"local",profile:"default",runtime:"codex"}}));
    await vi.waitFor(() => expect(finish.mock.calls).toEqual([[true,"ok","talk-2"]]),{timeout:10000});
});

local("keeps the answer of a job that was cancelled just as it ended", async () => {
    const owner = ownerClient({launcher}), client = randomUUID(), jobs = delegatedJobs(owner,project,client,undefined,20);
    servers.push({stop:() => owner.close()});
    const run = (id: string, script: string) => {
        const finish = vi.fn();
        jobs.launch(id,"claude",finish,async () => ({label:"Job",size:{cols:80,rows:24},
            command:{file:process.execPath,args:["-e",script],cwd:home,env:{PATH:process.env.PATH!,...trialHome(home)},mode:"pipe"},
            refs:{checkouts:[client],cwdRef:client,environment:"local",profile:"default",runtime:"claude"}}));
        return finish;
    };
    const done = randomUUID(), again = vi.fn(), answer = run(done,`console.log(JSON.stringify({type:"result",result:"ok",session_id:"talk-1"}))`);
    await vi.waitFor(() => expect(answer.mock.calls).toEqual([[true,"ok","talk-1"]]),{timeout:5000});
    // The next server resumes it and hears the request before the end.
    jobs.resume(done,"claude",again)();
    await vi.waitFor(() => expect(again).toHaveBeenCalledWith(true,"ok","talk-1"),{timeout:10000});
    const running = randomUUID(), first = run(running,"setInterval(()=>{},1000)"), stopped = vi.fn();
    await vi.waitFor(async () => expect(await owner.call("settled",{project,id:running,wait:0})).toMatchObject({state:"running"}),{timeout:10000});
    jobs.resume(running,"claude",stopped)();
    for (const finish of [first,stopped]) await vi.waitFor(() => expect(finish.mock.calls[0]?.slice(0,2)).toEqual([false,expect.any(String)]),{timeout:10000});
});
