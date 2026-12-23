// Messages, links and children between real terminals of every runtime. Run from a built checkout:
//   node scripts/real-tests/messages-delegation.mjs
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { alive, sandbox, terminals, until } from "./messages-support.mjs";

const scenario = (name,run) => async () => {
    await sandbox(async box => {
        let server = await box.serve();
        const project = (await server.api("projectList")).projects[0].id;
        await server.api("projectTrust",{project,trusted:true});
        const replace = async (signal,between) => { await server.end(signal); between?.(); server = await box.serve(); };
        const view = session => server.api("messageList",{project,session});
        const code = async (action,params) => (await server.post(action,{project,...params})).value.code;
        const messagesOf = async (session,id) => (await view(session)).messages.find(m => m.id === id);
        const events = async () => JSON.stringify((await server.api("eventList",{after:0})).events);
        await run({...box,project,replace,view,code,messagesOf,events,api:(a,p) => server.api(a,{project,...p}),whole:(a,p) => server.api(a,p),...terminals(() => server,project),
            queue:join(box.home,".ccc/server/messages",project + ".json")});
    });
    console.log("PASS " + name);
};
const refused = (run,pattern) => assert.rejects(run,error => { assert.match(error.message,pattern); return true; });

const pairs = scenario("every pair of runtimes: messages, states and children",async ({open,api,code,view,messagesOf,runs,root,events}) => {
    const claude = [await open("claude"),await open("claude")], codex = [await open("codex"),await open("codex")];
    const agy = await open("antigravity"), shell = await open("shell");
    let n = 0;
    for (const [from,to] of [[claude[0],claude[1]],[codex[0],codex[1]],[claude[0],codex[0]],[codex[1],claude[1]]]) for (const [a,b] of [[from,to],[to,from]]) {
        const text = "한글 메시지 " + ++n + " $(touch hacked) 'x'", message_id = "pair-" + n, send = {id:b.id,message:text,message_id};
        if (n % 2) {
            await refused(() => a.tool("send_agent_message",send),/not allowed|Unknown session/);
            await api("messageLink",{session:a.id,other:b.id,enabled:true});
        }
        await a.tool("send_agent_message",send);
        assert.equal((await messagesOf(b.id,message_id)).state,"queued");
        const seen = await b.line("다음 질문");
        assert(seen.startsWith("prompt [다음 질문] Messages delivered by CCC") && seen.includes(text) && !seen.includes("repeated"),seen);
        assert.equal((await messagesOf(b.id,message_id)).state,"received","taking a message is not processing it");
        assert.equal(await b.line("또"),"prompt [또] -","a message arrives once");
        const outcome = n % 3 ? "processed" : "failed";
        await b.tool("report_agent_message",{message_id,outcome});
        const [state] = (await a.tool("get_message_states",{})).filter(m => m.id === message_id);
        assert.equal(state.state,outcome);
        assert(!("text" in state));
    }
    assert(!existsSync(join(root,"hacked")));
    // MCP inbox instead of the hook.
    await claude[0].tool("send_agent_message",{id:codex[0].id,message:"inbox",message_id:"by-tool"});
    assert.deepEqual((await codex[0].tool("read_agent_inbox",{})).map(m => [m.from,m.text]),[[claude[0].id,"inbox"]]);
    assert.equal((await messagesOf(codex[0].id,"by-tool")).state,"received");
    // No channel: say so, queue nothing.
    for (const t of [agy,shell]) {
        assert.equal(await code("messageSend",{session:t.id,requestId:randomUUID(),text:"x"}),"no-channel");
        assert.deepEqual([(await view(t.id)).session.receives,(await view(t.id)).session.delegates,(await view(t.id)).messages.length],[false,false,0]);
    }
    assert.equal(await code("messageLink",{session:claude[0].id,other:agy.id,enabled:true}),"no-channel");
    // Children: by the agents themselves, and by the user for those that cannot ask.
    for (const parent of [claude[0],codex[0],agy,shell]) for (const provider of ["claude","codex","antigravity"]) {
        const task = parent.name + " to " + provider;
        const id = parent === agy || parent === shell ? (await api("delegateStart",{session:parent.id,requestId:randomUUID(),runtime:provider,mode:"job",task})).id
            : (await parent.tool("spawn_agent",{provider,task})).id;
        await until(async () => (await api("delegateResult",{session:id})).phase === "completed",task);
        assert.equal((await api("delegateResult",{session:id})).result,"done:" + task);
        const {others} = await view(parent.id);
        assert.deepEqual([others.find(s => s.id === id).relation,(await api("sessionList")).sessions.find(s => s.id === id).parent],["child",parent.id]);
    }
    assert(runs().filter(r => r.job).length === 12 && runs().every(r => r.cwd === root));
    const ends = await claude[0].line("끝났나");
    assert.equal(ends.match(/completed\. Use get_agent_result/g).length,3,"the parent hears of each child once");
    // Only Claude announces its own helpers.
    await claude[0].line("!helper");
    assert.deepEqual((await view(claude[0].id)).session.subagents,[{id:"h1",type:"Explore",state:"running"}]);
    assert(!("subagents" in (await view(codex[0].id)).session));
    assert(!(await events()).includes("메시지"),"events carry no text");
});

const once = scenario("one message per ID; the queue survives a killed server and is deleted on delivery",async ({open,api,code,view,messagesOf,replace,queue,stored,home}) => {
    const a = await open("claude"), b = await open("codex");
    await api("messageLink",{session:a.id,other:b.id,enabled:true});
    const secret = "비밀 문장 하나", first = {id:b.id,message:secret,message_id:"m1"};
    await a.tool("send_agent_message",first);
    await a.tool("send_agent_message",first);
    await refused(() => a.tool("send_agent_message",{...first,message:"다른 내용"}),/already used/);
    const requestId = randomUUID(), mine = {session:b.id,requestId,text:"사용자 메시지"};
    assert.deepEqual((await Promise.all([1,2,3].map(() => api("messageSend",mine)))).map(m => m.state),["queued","queued","queued"]);
    assert.equal((await view(b.id)).session.queued,2);
    assert.deepEqual(stored(secret),[queue],"the text is in one file only");
    assert.equal(statSync(queue).mode & 0o777,0o600);

    await replace("SIGKILL");
    await a.tool("send_agent_message",first);
    await api("messageSend",mine);
    assert.equal((await view(b.id)).session.queued,2,"repeated after the server change");
    // The runtime asked, and the server died before the runtime confirmed: nobody knows whether it arrived.
    assert((await b.line("!take")).includes(secret));
    assert.equal((await messagesOf(b.id,"m1")).state,"queued");
    await replace("SIGKILL");
    const seen = await b.line("계속");
    assert(seen.includes(secret) && seen.includes("사용자 메시지"));
    assert.equal(seen.match(/"repeated":true/g).length,2,"a second hand-over is marked: " + seen);
    assert.equal((await messagesOf(b.id,"m1")).state,"received");
    assert(!existsSync(queue) && !stored(secret).length && !stored("사용자 메시지").length,"nothing is kept after the delivery");
    await a.tool("send_agent_message",first);
    await replace("SIGTERM");
    await a.tool("send_agent_message",first);
    assert.equal((await api("messageSend",mine)).state,"received");
    assert.equal(await b.line("또 있나"),"prompt [또 있나] -");
    const after = await messagesOf(b.id,"m1");
    assert(after.state === "received" && !("text" in after),"the state outlives the server, the text does not");
    // A lost queue file is reported as lost.
    await a.tool("send_agent_message",{...first,message_id:"m2"});
    await replace("SIGKILL",() => writeFileSync(queue,"{"));
    assert.equal((await messagesOf(b.id,"m2")).reason,"lost");
    await a.tool("send_agent_message",{...first,message_id:"m2"});
    assert((await b.line("다시")).includes(secret),"sending it again works");
    assert(!readdirSync(join(home,".ccc/server/messages")).length);
});

const composing = scenario("a message leaves the user's unfinished input alone",async ({open,api,home,view}) => {
    const b = await open("claude"), log = join(home,"input-" + b.pid);
    // Hangul as an input method commits it, still without Enter.
    await b.type("안녕하"); await b.type("세"); await b.type("요 작업은 ");
    await until(() => readFileSync(log,"utf8") === "안녕하세요 작업은 ","typed text");
    for (let i = 0; i < 5; i++) await api("messageSend",{session:b.id,requestId:randomUUID(),text:"끼어들기 " + i + "\r\n"});
    await delay(600);
    assert.deepEqual(readFileSync(log),Buffer.from("안녕하세요 작업은 "),"not one byte was added");
    assert.equal((await view(b.id)).session.queued,5);
    await b.type("어때");
    const seen = await b.line("?");
    assert(seen.startsWith("prompt [안녕하세요 작업은 어때?] Messages delivered by CCC") && seen.includes("끼어들기 4"),seen);
    assert.deepEqual(readFileSync(log),Buffer.from(b.typed.join("")),"the terminal got what the user typed and nothing else");
});

const orphans = scenario("children outlive their parent and the server, keep their place and still report",async ({open,attach,api,code,view,replace,runs,home}) => {
    const parent = await open("claude"), request_id = randomUUID();
    const [job] = [(await parent.tool("spawn_agent",{provider:"codex",task:"wait and report"})).id];
    const ask = {provider:"claude",task:"같이 보자",mode:"terminal",request_id};
    const child = (await parent.tool("spawn_agent",ask)).id;
    assert.equal((await parent.tool("spawn_agent",ask)).id,child,"a repeated request opens no second terminal");
    await refused(() => parent.tool("spawn_agent",{...ask,task:"다른 일"}),/already started/);
    await refused(() => parent.tool("spawn_agent",{...ask,provider:"antigravity",request_id:randomUUID()}),/only as a job/);
    const seat = await attach(child,"child");
    await seat.wait(/<<ready claude>>/);
    assert.equal(runs().filter(r => r.last === "Delegated task:\n같이 보자").length,1);
    await seat.tool("send_agent_message",{id:parent.id,message:"시작했습니다"});
    assert((await parent.line("상태")).includes("시작했습니다"));

    const pid = runs().find(r => r.job).pid;
    await parent.stop();
    await until(async () => (await api("sessionList")).sessions.find(s => s.id === parent.id)?.agent.phase === "completed","parent end");
    await replace("SIGKILL");
    assert(alive(pid));
    const tree = async () => Object.fromEntries((await api("sessionList")).sessions.map(s => [s.id,s]));
    assert.deepEqual([(await tree())[job].parent,(await tree())[child].parent],[parent.id,parent.id]);
    await refused(() => seat.tool("send_agent_message",{id:parent.id,message:"듣고 있나요"}),/has ended/);
    await seat.tool("notify_operator",{kind:"input",text:"계속할까요?"});
    assert.equal(await seat.line("혼자서도"),"prompt [혼자서도] -","the child still works");
    writeFileSync(join(home,"go"),"");
    await until(async () => (await api("delegateResult",{session:job})).phase === "completed","orphan result");
    assert.match((await api("delegateResult",{session:job})).result,/has ended.*"id"/s);
    assert.equal(runs().filter(r => r.job).length,1,"the work ran once");
    assert.equal((await view(child)).others.find(s => s.id === parent.id).relation,"parent");
    assert.equal(await code("messageSend",{session:parent.id,requestId:randomUUID(),text:"x"}),"ended");

    // Another folder than the first one of the project. The parent has ended, and a server later its place still counts.
    const lib = join(home,"work/lib");
    mkdirSync(lib);
    const {checkouts} = await api("checkoutConnect",{path:lib}), there = await open("codex",undefined,{checkout:checkouts.find(c => c.path === lib).id});
    await there.stop();
    for (const mode of ["job","terminal"]) {
        await until(async () => (await api("sessionList")).sessions.find(s => s.id === there.id)?.agent?.phase === "completed","ended parent");
        await api("delegateStart",{session:there.id,requestId:randomUUID(),runtime:"claude",mode,task:"폴더 " + mode});
        assert.equal((await until(() => runs().find(r => r.last.endsWith("폴더 " + mode)),"child of an ended parent")).cwd,lib);
        await replace("SIGTERM");
    }
});

const permissions = scenario("links and creation are separate permissions that the user can take back",async ({open,api,code,view,messagesOf,queue,home,replace}) => {
    const a = await open("claude"), b = await open("codex");
    await api("messageLink",{session:a.id,other:b.id,enabled:true});
    await a.tool("send_agent_message",{id:b.id,message:"아직 읽지 않음",message_id:"late"});
    await api("messageLink",{session:b.id,other:a.id,enabled:false});
    assert.deepEqual([(await messagesOf(b.id,"late")).state,(await messagesOf(b.id,"late")).reason],["undeliverable","unlinked"]);
    assert(!existsSync(queue));
    assert.equal(await b.line("뭐 왔나"),"prompt [뭐 왔나] -");
    await refused(() => a.tool("send_agent_message",{id:b.id,message:"x"}),/not allowed|Unknown session/);
    // Creating is still allowed. A child can be cut off as well, without losing its place or its result.
    const child = (await a.tool("spawn_agent",{provider:"claude",task:"x",mode:"terminal"})).id;
    await api("messageLink",{session:a.id,other:child,enabled:false});
    await refused(() => a.tool("send_agent_message",{id:child,message:"x"}),/not allowed/);
    assert.equal((await view(a.id)).others.find(s => s.id === child).relation,"child");

    const {create} = (await view(a.id)).session;
    assert.deepEqual(create,{enabled:true,depth:3,children:3,runtimes:["claude","codex","antigravity"],environments:["local"]});
    assert.equal((await view(child)).session.create.depth,2);
    await refused(() => a.tool("spawn_agent",{provider:"codex",task:"x",environment:"docker"}),/environment "docker"/);
    await api("delegatePermit",{session:a.id,create:{...create,runtimes:["codex"],children:2}});
    await refused(() => a.tool("spawn_agent",{provider:"claude",task:"x"}),/may not start claude/);
    await a.tool("spawn_agent",{provider:"codex",task:"wait"});
    await refused(() => a.tool("spawn_agent",{provider:"codex",task:"x"}),/already has 2 active children/);
    await api("delegatePermit",{session:a.id,create:{...create,depth:1}});
    assert.equal((await view(child)).session.create.depth,0,"what a child may do shrinks with its parent");
    await api("delegatePermit",{session:a.id,create:{...create,enabled:false}});
    await replace("SIGTERM");
    await refused(() => a.tool("spawn_agent",{provider:"codex",task:"x"}),/may not create/);
    assert.equal(await code("delegatePermit",{session:a.id,create:{...create,depth:9}}),"bad-request");
    // The user is not bound by the limit of a session.
    const {id} = await api("delegateStart",{session:a.id,requestId:randomUUID(),runtime:"codex",mode:"job",task:"직접"});
    await until(async () => (await api("delegateResult",{session:id})).phase === "completed","child of the user");
    writeFileSync(join(home,"go"),"");
});

const bounded = scenario("only what the CLI shows counts as received, and one writer leaves room for others",async ({open,api,messagesOf,view}) => {
    for (const runtime of ["claude","codex"]) {
        const a = await open("claude"), b = await open(runtime);
        await api("messageLink",{session:a.id,other:b.id,enabled:true});
        const mine = [];
        for (let i = 0; i < 4; i++) { const requestId = randomUUID(); mine.push(requestId); await api("messageSend",{session:b.id,requestId,text:"긴 글 " + i + "x".repeat(8000)}); }
        for (let i = 0; i < 8; i++) await a.tool("send_agent_message",{id:b.id,message:"동료 " + i,message_id:runtime + i});
        await refused(() => a.tool("send_agent_message",{id:b.id,message:"하나 더"}),/Too many/);
        await api("messageSend",{session:b.id,requestId:randomUUID(),text:"사용자는 보낼 수 있음"});
        for (let i = 0; i < 4; i++) {
            const seen = await b.line("다음");
            assert(!seen.includes("PREVIEW ONLY") && seen.includes("긴 글 " + i) && seen.includes('"from":"operator"'),seen.slice(0,300));
            for (const [n,id] of mine.entries()) assert.equal((await messagesOf(b.id,id)).state,n <= i ? "received" : "queued");
        }
        assert((await b.line("끝")).includes("동료 7") || (await view(b.id)).session.queued === 0);
        assert.equal((await view(b.id)).session.queued,0);
    }
});

const retried = scenario("a refused child can be asked for again; an uncertain one is never called a success",async ({whole,open,api,code,view,runs,home,replace,stored}) => {
    const shell = await open("shell"), parent = await open("claude"), jobs = [];
    const job = requestId => ({session:shell.id,requestId,runtime:"codex",mode:"job",task:"wait"});
    for (let i = 0; i < 8; i++) jobs.push((await api("delegateStart",job(randomUUID()))).id);
    const again = job(randomUUID());
    assert.equal(await code("delegateStart",again),"limit");
    writeFileSync(join(home,"go"),"");
    for (const id of jobs) await until(async () => (await api("delegateResult",{session:id})).phase === "completed","job");
    const {id} = await api("delegateStart",again);
    assert.equal((await api("delegateStart",again)).id,id);

    // The CLI is missing at first.
    const codex = join(home,"bin/codex"), ask = {provider:"codex",mode:"terminal",task:"설치 뒤 시작",request_id:randomUUID()};
    renameSync(codex,codex + "-away");
    await refused(() => parent.tool("spawn_agent",ask),/not installed/);
    assert(!(await view(parent.id)).others.some(s => s.relation === "child"));
    renameSync(codex + "-away",codex);
    const child = (await parent.tool("spawn_agent",ask)).id;
    await until(() => runs().filter(r => r.last.endsWith("설치 뒤 시작")).length === 1,"the task runs after all");
    assert.equal((await parent.tool("spawn_agent",ask)).id,child);

    // The next server would open the creator again under a new ID. Here the same creator repeats its request.
    const current = await whole("pageSettings");
    delete current.problem;
    await whole("pageSettingsApply",{expected:current,candidate:{...current,sessions:{nameFromPrompt:true,...current.sessions,restore:false}}});

    // The server dies after it registered the child and before a terminal existed. Without an owner that window is wide.
    const owner = JSON.parse(readFileSync(join(home,".ccc/server/pty/owner.json"),"utf8")).identity.pid;
    process.kill(owner,"SIGTERM");
    await until(() => !alive(owner),"owner exit");
    const requestId = randomUUID();
    const lost = {session:shell.id,requestId,runtime:"claude",mode:"terminal",task:"도중에 끊김"};
    const asked = api("delegateStart",lost).catch(() => undefined);
    // Not the copy that is still being written: a server that ends before it has its name has registered nothing.
    await until(() => stored(requestId).some(f => f.endsWith(".json")),"registered child");
    await replace("SIGKILL");
    await asked;
    const dead = await until(async () => (await api("sessionList")).sessions.find(s => s.parent === shell.id && !s.agent?.job),"lost child");
    await until(async () => (await api("sessionList")).sessions.find(s => s.id === dead.id)?.agent?.phase === "unknown","honest phase");
    assert.equal(await code("delegateStart",lost),"uncertain");
    assert(!runs().some(r => r.last.endsWith("도중에 끊김")));
    assert.notEqual((await api("delegateStart",{...lost,requestId:randomUUID()})).id,dead.id);

    // The same for a session of the page. It leaves no trace, and the page's repetition opens it once.
    const {pid} = JSON.parse(readFileSync(join(home,".ccc/server/pty/owner.json"),"utf8")).identity;
    process.kill(pid,"SIGTERM");
    await until(() => !alive(pid),"owner exit");
    const states = join(home,".ccc/server/state"), saved = () => readdirSync(states).filter(f => /^coordinator-.*\.json$/.test(f)).flatMap(f => JSON.parse(readFileSync(join(states,f),"utf8")).sessions).filter(s => s.provider === "codex" && s.phase === "open" && !s.request);
    const plain = {environment:"local",runtime:"codex",client:randomUUID(),cols:80,rows:24,requestId:randomUUID()}, before = saved().length;
    const opening = api("sessionStart",plain).catch(() => undefined);
    const ghost = (await until(() => saved().length > before && saved(),"registered session")).at(-1).id;
    await replace("SIGKILL");
    await opening;
    const listed = async () => (await api("sessionList",{})).sessions.map(s => s.id);
    assert(!(await listed()).includes(ghost),"a session that never opened is not listed");
    const opened = await api("sessionStart",plain);
    assert.equal((await api("sessionStart",plain)).id,opened.id);
    assert((await listed()).includes(opened.id));
});

const honest = scenario("a fetched message is not called undelivered; a job of a shell has a real environment",async ({open,api,code,view,messagesOf,runs,home,replace}) => {
    const a = await open("claude"), b = await open("codex");
    await api("messageLink",{session:a.id,other:b.id,enabled:true});
    for (const message_id of ["m1","m2"]) await a.tool("send_agent_message",{id:b.id,message:"해 주세요",message_id});
    assert((await b.line("!take")).includes("해 주세요"));
    await replace("SIGKILL");
    await api("messageLink",{session:a.id,other:b.id,enabled:false});
    assert.deepEqual([(await messagesOf(b.id,"m1")).state,(await messagesOf(b.id,"m1")).reason],["unconfirmed","unlinked"]);
    await b.tool("report_agent_message",{message_id:"m1",outcome:"processed"});
    assert.equal((await a.tool("get_message_states",{})).find(m => m.id === "m1").state,"processed");
    await b.stop();
    assert.equal((await messagesOf(b.id,"m2")).state,"unconfirmed");

    const shell = await open("shell"), start = (task,environment) => api("delegateStart",{session:shell.id,requestId:randomUUID(),runtime:"claude",mode:"job",task,...(environment ? {environment} : {})});
    const {id} = await start("wait delegate");
    const {session} = await view(id);
    assert.deepEqual([session.environment,session.create.environments],["local",["local"]]);
    await api("delegatePermit",{session:id,create:{...session.create,environments:[]}});
    writeFileSync(join(home,"go"),"");
    await until(async () => (await api("delegateResult",{session:id})).phase === "completed","delegating job");
    assert.match((await api("delegateResult",{session:id})).result,/refused .*environment "local"/);
    const free = (await start("delegate")).id;
    await until(async () => (await api("delegateResult",{session:free})).phase === "completed","allowed job");
    assert.match((await api("delegateResult",{session:free})).result,/delegated \{"id"/);
    await until(() => runs().some(r => r.last.endsWith("grandchild")),"grandchild");
    assert.equal(runs().filter(r => r.last.endsWith("grandchild")).length,1);
});

const archived = scenario("an archived project refuses every kind of child alike and keeps nothing of it",async ({open,api,code,runs}) => {
    const parent = await open("claude"), shell = await open("shell");
    const ask = (session,mode,requestId = randomUUID()) => ({session,requestId,runtime:"codex",mode,environment:"local",task:"late"});
    const before = ask(shell.id,"job"), {id} = await api("delegateStart",before);
    await until(async () => (await api("delegateResult",{session:id})).phase === "completed","job before the archive");
    const known = (await api("sessionList")).sessions.length, count = runs().length;
    await api("projectArchive",{archived:true});
    for (const session of [parent.id,shell.id]) for (const mode of ["job","terminal"]) assert.equal(await code("delegateStart",ask(session,mode)),"archived",mode);
    for (const mode of ["job","terminal"]) await refused(() => parent.tool("spawn_agent",{provider:"codex",task:"late",mode}),/^Restore the project before starting a session\.$/);
    assert.deepEqual([(await api("sessionList")).sessions.length,runs().length],[known,count]);
    assert.equal((await api("delegateStart",before)).id,id,"a repeated request still finds its child");
    await api("projectArchive",{archived:false});
    for (const mode of ["job","terminal"]) assert((await api("delegateStart",ask(parent.id,mode))).id);
});

const chosen = process.argv[2];
const all = {pairs,once,composing,orphans,permissions,bounded,retried,honest,archived};
const results = await Promise.allSettled(Object.entries(all).filter(([name]) => !chosen || name === chosen).map(([,run]) => run()));
for (const result of results) if (result.status === "rejected") {
    console.error("FAIL",String(result.reason.stack).replace(/\/[a-f0-9]{48}/g,"/[key]"));
    process.exitCode = 1;
}
