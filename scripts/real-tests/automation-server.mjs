// Automations on real servers, processes, shells and files from a built checkout, in temporary HOMEs.
// `services` uses the real plugin host, repositories and integrations. Stand-ins: Jira and GitLab, the provider CLIs on PATH, and in `processes` the server around the engine and one outside service (a file).
//   node scripts/real-tests/automation-server.mjs
import { strict as assert } from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gitlab, jira } from "./integration-standins.mjs";
import { turnOn, writeKit } from "./plugin-kit.cjs";
import { trialHome } from "./trial-home.cjs";

const self = fileURLToPath(import.meta.url), dist = join(self,"../../../dist");
const alive = pid => { try { process.kill(pid,0); return true; } catch { return false; } };
async function until(check, what, timeout = 60000) {
    for (const end = Date.now() + timeout; Date.now() < end; await delay(20)) { const value = await check(); if (value) return value; }
    throw new Error("Timed out: " + what);
}
const step = (id, type, input = {}, more = {}) => ({id,type,input,...more});

/** One process with the real engine and storage. Its only outside service is a file it appends to. */
async function worker(folder, at, command, argument) {
    const load = name => import(pathToFileURL(join(dist,name)).href);
    const {createAutomations} = await load("automation/composition/automations.js");
    const {localRegistry} = await load("automation/adapters/steps.js");
    const {nativeProjects} = await load("project/composition/native.js");
    const {createEvents} = await load("server/application/events.js");
    const {stableUuid} = await load("automation/adapters/platform.js");
    const report = error => { console.log("REPORT " + error.stack); };
    const projects = nativeProjects(), {project} = projects.open(folder);
    const file = join(process.env.HOME,"service");
    const lines = () => existsSync(file) ? readFileSync(file,"utf8").split("\n").filter(Boolean) : [];
    // "hang": the write arrives, its answer does not.
    const execute = async (input,{requestId}) => { appendFileSync(file,requestId + "\n"); if (input.hang && command === "crash") await new Promise(() => {}); return {output:{}}; };
    const plugins = localRegistry();
    plugins.registerBuiltin("fake","1",{steps:[
        {id:"fake/write",title:"",effect:"write",input:{type:"object"},output:{type:"object"},execute,reconcile:async (_i,{requestId}) => lines().includes(requestId) ? {output:{found:true}} : "not-done"},
        {id:"fake/blind",title:"",effect:"write",input:{type:"object"},output:{type:"object"},execute}]});
    const s = createAutomations({projects,sessions:{list:async () => ({sessions:[]})},events:createEvents(Date.now,report),services:{contributions:plugins},origin:() => "",report});
    if (command === "rule") {
        const {id,revision} = s.rules.create(stableUuid("r" + argument),{name:argument,project:project.id,draft:{trigger:{type:"event",settings:{event:argument}},limit:20,
            steps:[step("a","fake/write"),step("b","fake/" + (argument === "blind" ? "blind" : "write"),{hang:true}),step("c","fake/write")]}});
        s.rules.activate(id,revision);
        return process.exit(0);
    }
    await s.open();
    await delay(Math.max(0,at - Date.now()));
    const ids = [];
    if (command !== "resume") for (const n of argument.split(",")) ids.push(...(await s.receive({id:n,type:command === "crash" ? n : "many",project:project.id,data:{}})).runs);
    console.log("RUNS " + JSON.stringify(ids));
    if (command === "crash") return setInterval(() => {},1000); // killed by the test
    await s.engine.idle();
    // The other process may own some of the runs.
    await until(() => s.runs.list().every(r => r.ended || Object.values(r.activities).some(a => a.wait)),"finished runs");
    const [open] = s.runs.list().filter(r => !r.ended);
    if (open) s.engine.answer(open.id,"b#1",{choice:"done"});
    await s.engine.idle();
    console.log("STATE " + JSON.stringify(s.runs.list().map(r => ({event:r.event.id,outcome:r.ended?.outcome,how:r.activities.b?.how,asked:!!open && open.id === r.id}))));
    process.exit(0);
}

async function sandbox(name, run) {
    const home = realpathSync(mkdtempSync("/tmp/ccc-a-"));
    const children = new Set(), bin = join(home,"bin"), root = join(home,"work/app");
    mkdirSync(bin); mkdirSync(root,{recursive:true});
    const env = {...trialHome(home),CCC_PROGRAM_FOLDERS:"given",PATH:bin + ":/usr/bin:/bin:/usr/sbin:/sbin",SHELL:"/bin/sh",LANG:"en_US.UTF-8",CCC_AUTOMATION:"1",CCC_DEVICE_BROKER_AUTO_START:"0",SECRET_FOR_TEST:"do-not-leak"};
    const start = (...args) => { const child = spawn(process.execPath,args,{cwd:root,env,stdio:["ignore","pipe","pipe"]}); children.add(child); child.text = "";
        for (const stream of [child.stdout,child.stderr]) stream.on("data",chunk => { child.text += chunk; }); return child; };
    async function serve() {
        const child = start(join(dist,"index.js"),"agent","serve");
        const url = await until(() => { if (child.exitCode) throw new Error("Server failed: " + child.text); return /http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/.exec(child.text)?.[0]; },"server address");
        const origin = new URL(url).origin;
        const post = async (action,params = {}) => {
            const response = await fetch(url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:origin},body:JSON.stringify({action,...params})});
            return {status:response.status,value:await response.json()};
        };
        return {child,origin,post,async api(action,params) { const {status,value} = await post(action,params); if (status !== 200) throw new Error(action + ": " + JSON.stringify(value)); return value; },
            async kill() { const closed = once(child,"exit"); child.kill("SIGKILL"); await closed; }};
    }
    const owner = () => { const file = join(home,".ccc/server/pty/owner.json"); return existsSync(file) ? JSON.parse(readFileSync(file,"utf8")).identity.pid : undefined; };
    try { await run({home,bin,root,env,start,serve}); console.log("PASS " + name); }
    finally {
        for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        const pid = owner();
        if (pid && alive(pid)) { process.kill(pid,"SIGTERM"); await until(() => !alive(pid),"owner exit").catch(() => process.kill(pid,"SIGKILL")); }
        rmSync(home,{recursive:true,force:true,maxRetries:10,retryDelay:200});
    }
}
async function enable(server, project, name, draft) {
    let rule = await server.api("automationCreate",{requestId:randomUUID(),name,project,draft});
    assert.deepEqual(rule.problems,[]);
    if (rule.unread.length) rule = await server.api("automationReview",{rule:rule.id,hashes:rule.unread.map(u => u.hash)});
    return server.api("automationActivate",{rule:rule.id,revision:rule.revision});
}
const hook = (server, rule, delivery, body, headers) => fetch(server.origin + "/hooks/automation/" + rule,{method:"POST",body,headers:{"X-CCC-Delivery":delivery,...headers}});
async function settled(server, run, wanted, timeout) {
    let value;
    return until(async () => { value = await server.api("automationRun",{run}); return wanted.includes(value.status) && value; },"run state " + wanted,timeout)
        .catch(error => { throw new Error(error.message + " " + JSON.stringify([value.status,value.wait,value.steps.map(s => [s.id,s.activity?.state,s.activity?.error])])); });
}

const processes = () => sandbox("two processes, the same events at the same moment; killed during a write",async ({home,root,start}) => {
    const work = async (...args) => { const child = start(self,"worker",root,...args.map(String)); return {child,done:once(child,"exit").then(([code]) => { assert.equal(code,0,child.text); assert(!child.text.includes("REPORT"),child.text); return child.text; })}; };
    const lines = () => readFileSync(join(home,"service"),"utf8").trim().split("\n");
    await (await work(0,"rule","many")).done;
    const events = Array.from({length:12},(_,n) => "event-" + n).join(",");
    const at = Date.now() + 1500;
    const pair = await Promise.all([work(at,"send",events),work(at,"send",events)]);
    const texts = await Promise.all(pair.map(p => p.done));
    const ids = texts.map(t => JSON.parse(/RUNS (.*)/.exec(t)[1]));
    assert.deepEqual(ids[0],ids[1]);
    assert.equal(new Set(ids[0]).size,12);
    assert.equal(lines().length,36,"three writes for each of the twelve events");
    assert.equal(new Set(lines()).size,36);
    // Which process created each run differs from run to run. The number of files does not.
    assert.equal(readdirSync(join(home,".ccc/server/automation-runs")).filter(f => /^[a-f0-9-]{36}\.json$/.test(f)).length,12);

    for (const kind of ["write","blind"]) {
        rmSync(join(home,"service"));
        await (await work(0,"rule",kind)).done;
        const child = start(self,"worker",root,"0","crash",kind);
        await until(() => existsSync(join(home,"service")) && lines().length === 2,"second write");
        child.kill("SIGKILL"); await once(child,"exit");
        const text = await (await work(0,"resume","x")).done;
        const run = JSON.parse(/STATE (.*)/.exec(text)[1]).find(r => r.event === kind);
        assert.deepEqual(run,{event:kind,outcome:"done",how:kind === "write" ? "reconciled" : "confirmed",asked:kind === "blind"});
        assert.equal(new Set(lines()).size,3);
        assert.equal(lines().length,3,"nothing was written twice");
    }
});

const crashes = () => sandbox("kill -9 of the server before, during and after a session start",async ({home,serve}) => {
    let server = await serve();
    const project = (await server.api("projectList")).projects[0].id;
    await server.api("projectTrust",{project,trusted:true});
    const rule = await enable(server,project,"세션",{trigger:{type:"webhook",settings:{}},limit:3,steps:[step("go","session.start",{runtime:"shell",environment:"local"}),step("note","transform",{id:"{{steps.go.session}}"})]});
    const {secret} = await server.api("automationWebhook",{rule:rule.id});
    const client = randomUUID(), auth = {Authorization:"Bearer " + secret}, seen = [];
    const runFile = () => readdirSync(join(home,".ccc/server/automation-runs")).filter(f => /^[a-f0-9-]{36}\.json$/.test(f));
    for (const wait of [0,40,"started","started","started","started",130,200,"ended"]) {
        const delivery = "d-" + seen.length, before = new Set(runFile());
        const sent = hook(server,rule.id,delivery,'{"n":1}',auth).then(r => r.status,() => 0);
        await until(() => runFile().some(f => !before.has(f)),"stored run");
        if (typeof wait === "string") {
            // The moment is a stored fact, not a time.
            const path = join(home,".ccc/server/automation-runs",runFile().find(f => !before.has(f))), end = Date.now() + 60000;
            while (!readFileSync(path,"utf8").includes(`"${wait}"`)) {
                assert(Date.now() < end,"the run stores " + wait);
                await new Promise(setImmediate);
            }
        } else await delay(wait);
        await server.kill();
        await sent;
        const file = runFile().find(f => !before.has(f)), facts = JSON.parse(readFileSync(join(home,".ccc/server/automation-runs",file),"utf8")).content.facts.map(f => f.type);
        seen.push(facts.at(-1));
        server = await serve();
        // Senders repeat a delivery that was not confirmed.
        const response = await hook(server,rule.id,delivery,'{"n":1}',auth);
        assert.equal(response.status,202);
        const {runs:[run]} = await response.json();
        assert.equal(run + ".json",file);
        const {steps} = await settled(server,run,["done"]);
        const {sessions} = await server.api("sessionList",{project});
        const mine = sessions.filter(s => s.requestId === steps[0].activity.requestId);
        assert.deepEqual([sessions.length,mine.length],[1,1],"one session after a kill at " + wait);
        assert.equal(steps[1].activity.output.id,mine[0].id);
        await server.api("sessionClaim",{project,id:mine[0].id,client});
        await server.api("sessionStop",{project,id:mine[0].id,client});
        await server.api("sessionForget",{project,id:mine[0].id});
    }
    console.log("  last stored fact at each kill: " + seen.join(" "));
    assert(seen.some(f => f === "created" || f === "admitted") && seen.includes("started") && seen.includes("ended"),"kills before, during and after the step");
});

const behaviour = () => sandbox("webhook, limit, answers after a restart, prompt as one argument, preview, hostile code",async ({home,bin,root,serve}) => {
    const cli = join(bin,"claude");
    writeFileSync(cli,"#!" + process.execPath + `\nrequire("node:fs").appendFileSync(process.env.HOME+"/argv",JSON.stringify(process.argv.slice(-1))+"\\n")`);
    chmodSync(cli,0o755);
    let server = await serve();
    const project = (await server.api("projectList")).projects[0].id;
    await server.api("projectTrust",{project,trusted:true});
    const rule = await enable(server,project,"질문",{trigger:{type:"webhook",settings:{}},limit:3,steps:[
        step("ask","ask",{question:"{{issue.key}} 시작?"}),step("go","session.start",{runtime:"claude",environment:"local",prompt:"/talos:develop {{issue.key}}"}),step("end","session.wait",{session:"{{steps.go.session}}"}),
        step("text","session.start",{runtime:"claude",environment:"local",prompt:"정리: {{issue.title}}"})]});
    const {secret,url} = await server.api("automationWebhook",{rule:rule.id});
    assert.equal(url,server.origin + "/hooks/automation/" + rule.id);
    const title = '$(touch pwned) `touch pwned` "; touch pwned #', body = key => JSON.stringify({issue:{key,title}});
    const signed = (delivery,text) => ({"X-CCC-Signature":"sha256=" + createHmac("sha256",secret).update(delivery + "." + text).digest("hex")});
    const status = async (...args) => (await hook(server,...args)).status;
    assert.equal(await status(rule.id,"x",body("A"),{Authorization:"Bearer wrong"}),401);
    assert.equal(await status(rule.id,"x",body("B"),signed("x",body("A"))),401,"changed content");
    assert.equal(await status(rule.id,"y",body("A"),signed("x",body("A"))),401,"changed delivery ID");
    assert.equal(await status(randomUUID(),"x",body("A"),{Authorization:"Bearer " + secret}),401);
    assert.equal(await status(rule.id,"x",body("A"),{Authorization:"Bearer " + secret,Origin:server.origin}),403,"no browser");
    assert.equal(await status(rule.id,"x","x".repeat(300000),{Authorization:"Bearer " + secret}),413);
    const responses = [];
    for (const key of ["K-1","K-2","K-3","K-4"]) {
        const twice = await Promise.all([1,2].map(() => hook(server,rule.id,"d-" + key,body(key),signed("d-" + key,body(key))).then(r => r.json())));
        assert.deepEqual(twice[0],twice[1]);
        responses.push(twice[0].runs[0]);
        await delay(30);
    }
    const states = async () => { const {runs} = await server.api("automationRuns",{rule:rule.id}); return responses.map(id => runs.find(r => r.id === id).status); };
    await until(async () => (await states()).join() === "answer,answer,answer,queued","three open runs and one that waits");
    assert.equal((await server.api("automationRuns",{rule:rule.id})).runs.length,4);
    await server.kill();
    server = await serve();
    assert.deepEqual(await states(),["answer","answer","answer","queued"]);
    const {wait} = await server.api("automationRun",{run:responses[0]});
    assert.equal(wait.question,"K-1 시작?");
    const replies = await Promise.all([1,2,3].map(() => server.post("automationAnswer",{run:responses[0],wait:wait.id,text:"네"})));
    assert.deepEqual(replies.map(r => r.value.result).sort(),["accepted","repeated","repeated"]);
    await settled(server,responses[0],["done"]);
    await until(async () => (await states()).join() === "done,answer,answer,answer","the fourth run takes the free place");
    const argv = await until(() => { const l = existsSync(join(home,"argv")) ? readFileSync(join(home,"argv"),"utf8").trim().split("\n") : []; return l.length === 2 && l.map(JSON.parse); },"two sessions");
    assert.deepEqual(argv,[["/talos:develop K-1"],["정리: " + title]]);
    assert(!existsSync(join(root,"pwned")) && !existsSync(join(home,"pwned")));

    // Preview: count everything it could have changed. The server stores that a session is over when somebody asks for the list.
    const links = join(home,".ccc/server/state/coordinator-" + project + ".json");
    await until(async () => {
        await server.api("sessionList",{project});
        const {keys,sessions} = JSON.parse(readFileSync(links,"utf8"));
        return !keys.length && sessions.length === 2 && sessions.every(s => s.over);
    },"the end of both sessions is stored");
    const files = () => execFileSync("/usr/bin/find",[home,"-type","f","-newer",join(home,"mark")],{encoding:"utf8"}).split("\n").filter(Boolean);
    // The server still notes the ends of the sessions. The preview comes after three quiet seconds.
    await until(async () => { writeFileSync(join(home,"mark"),""); await delay(3000); return !files().length; },"the server writes nothing more");
    const sessions = (await server.api("sessionList",{project})).sessions.length;
    const shown = await server.api("automationPreview",{rule:rule.id,project,draft:rule.definition,event:{type:"webhook",data:{issue:{key:"P-1",title:"미리"}}}});
    assert.deepEqual(shown.steps.map(s => s.state),["waits","ready","later","ready"]);
    assert.deepEqual(shown.steps[1].shows.arguments,["/talos:develop P-1"]);
    await delay(300);
    assert.deepEqual(files(),[],"a preview writes no file");
    assert.equal((await server.api("sessionList",{project})).sessions.length,sessions);
    assert.equal(readFileSync(join(home,"argv"),"utf8").trim().split("\n").length,2,"a preview starts no CLI");

    const manual = (code,grants = []) => enable(server,project,"코드",{trigger:{type:"manual",settings:{}},limit:3,steps:[step("code","code",{},{code,grants})]});
    const attempt = async (code,grants) => { const {id} = await manual(code,grants); const {run} = await server.api("automationStart",{rule:id,requestId:randomUUID()}); const value = await settled(server,run,["done","failed"]); return value.steps[0].activity; };
    assert.equal((await attempt("export default async () => { for (;;); }")).error.code,"time-limit");
    assert.equal((await attempt("export default async (ccc) => { for (;;) await ccc.call('delay',{minutes:0}); }",["delay"])).error.code,"limit");
    const env = await attempt("export default async () => { try { await import('node:fs') } catch (e) { return {type:typeof process,env:e.constructor.constructor('return process')().env} } }");
    assert.match(env.error.message,/Code generation/);
    assert(!JSON.stringify(env).includes("do-not-leak"));
    assert.equal((await server.api("projectList")).projects.length,1,"the server still answers");

    // An endless loop must end although its server is gone.
    const {id} = await manual("export default async () => { for (;;); }");
    await server.api("automationStart",{rule:id,requestId:randomUUID()});
    // Only the command lines of its own children: this computer has many processes, and the others are none of this check's business.
    const ps = (...args) => { try { return execFileSync("/bin/ps",args,{encoding:"utf8",maxBuffer:1 << 26}); } catch { return ""; } };
    const loop = await until(() => {
        const children = ps("-A","-o","pid=,ppid=").split("\n").map(l => l.trim().split(/\s+/)).filter(([,parent]) => parent === String(server.child.pid)).map(([pid]) => pid);
        return children.find(pid => ps("-p",pid,"-o","command=").includes("--permission"));
    },"code process");
    await server.kill();
    const since = Date.now();
    // The system ends it after 15 s of its own work (sandbox.ts). How long that takes depends on the other programs.
    const worked = () => ps("-p",loop,"-o","time=").trim().split(/[-:]/).reduce((sum,n) => sum * 60 + Number(n),0);
    await until(() => {
        const seconds = worked();
        assert(seconds < 25,"the orphaned loop has worked for " + seconds + " s");
        return !alive(Number(loop));
    },"end of the orphaned loop",600000);
    console.log("  orphaned loop ended after " + Math.round((Date.now() - since) / 1000) + " s");
    const stored = readdirSync(join(home,".ccc/server/automation")).map(f => join(home,".ccc/server/automation",f)).concat(join(home,".ccc/server/automation-runs"));
    for (const file of stored) assert.equal(statSync(file).mode & 0o077,0,file);
});

const guards = () => sandbox("rules that start each other, completed work, dashboard, a kill while an answer is delivered, a commit from a terminal",async ({home,root,env,serve}) => {
    Object.assign(env,{GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_NOSYSTEM:"1",GIT_AUTHOR_NAME:"t",GIT_AUTHOR_EMAIL:"t@example.com",GIT_COMMITTER_NAME:"t",GIT_COMMITTER_EMAIL:"t@example.com"});
    const git = (...args) => execFileSync("git",args,{cwd:root,env,encoding:"utf8"}).trim();
    git("init","-q","-b","main"); git("commit","-q","--allow-empty","-m","first");
    let server = await serve();
    const project = (await server.api("projectList")).projects[0].id, client = randomUUID();
    await server.api("projectTrust",{project,trusted:true});
    const on = (event, ...steps) => ({trigger:{type:"event",settings:{event}},limit:3,steps});
    const runs = async rule => (await server.api("automationRuns",{rule:rule.id})).runs;
    const sessions = async () => (await server.api("sessionList",{project})).sessions;
    const shell = () => server.api("sessionStart",{project,environment:"local",runtime:"shell",client,requestId:randomUUID(),cols:80,rows:24});
    const loop = await enable(server,project,"되풀이",on("session.started",step("go","session.start",{runtime:"shell",environment:"local"})));
    const mine = await shell();
    await until(async () => (await sessions()).length === 2,"one session of the rule");
    await delay(2500);
    assert.deepEqual([(await sessions()).length,(await runs(loop)).length],[2,1]);
    await server.api("automationEnable",{rule:loop.id,enabled:false});

    const done = await enable(server,project,"완료 뒤",on("session.completed",step("note","transform",{session:"{{session}}"})));
    for (let i = 0; i < 2; i++) await server.api("sessionComplete",{project,id:mine.id,completed:true});
    const [completed] = await until(async () => { const r = await runs(done); return r[0]?.status === "done" && r; },"run after completed work");
    assert.equal((await runs(done)).length,1);
    assert.equal((await server.api("automationRun",{run:completed.id})).steps[0].activity.output.session,mine.id);

    const hand = await enable(server,project,"질문",{trigger:{type:"manual",settings:{}},limit:20,steps:[step("a","ask",{question:"계속?"}),step("t","transform",{x:1})]});
    assert.deepEqual((await server.api("dashboardCatalog")).automations.map(a => [a.title,a.enabled]),[["되풀이",false],["완료 뒤",true],["질문",true]]);
    const file = join(home,".ccc/server/inbox/notices.json"), ends = [];
    const stored = id => JSON.parse(readFileSync(file,"utf8")).content.find(n => n.id === id).state;
    for (let i = 0; i < 6; i++) {
        const {run} = await server.api("dashboardStart",{automation:hand.id,requestId:randomUUID()});
        await settled(server,run,["answer"]);
        const notice = await until(async () => (await server.api("inboxList")).notices.find(n => n.state === "open" && n.kind === "question"),"question");
        const sent = server.post("inboxAnswer",{id:notice.id,requestId:randomUUID(),revision:notice.revision,text:"네"}).catch(() => undefined);
        // Kill it as soon as the delivery has begun.
        for (const end = Date.now() + 5000; Date.now() < end && !stored(notice.id).startsWith("deliver"); await new Promise(setImmediate));
        await server.kill(); await sent;
        const at = stored(notice.id);
        server = await serve();
        await settled(server,run,["done"]);
        const after = await until(async () => { const n = (await server.api("inboxList")).notices.find(n => n.id === notice.id); return n.state !== "delivering" && n; },"delivered answer");
        assert.equal(after.state,"delivered");
        ends.push(at);
    }
    console.log("  state of the answer at each kill: " + ends.join(" "));
    assert(ends.includes("delivering"),"a kill in the middle of a delivery");
    const {rows} = await server.api("dashboardQuery",{query:"automationRuns",limit:3});
    assert.deepEqual(rows.map(r => [r.title,r.state]),[1,2,3].map(() => ["질문","done"]));

    const commits = await enable(server,project,"커밋",on("git.changed",step("note","transform",{head:"{{head}}"})));
    // Only a difference to an earlier look starts a run, and nothing tells when the first look was. So commits follow until one is seen.
    const heads = [];
    const [seen] = await until(async () => {
        git("commit","-q","--allow-empty","-m","from a terminal");
        heads.push(git("rev-parse","HEAD"));
        await delay(1000);
        const r = await runs(commits);
        return r.length && r;
    },"run after a commit in a terminal",180000);
    const {event} = await server.api("automationRun",{run:seen.id});
    assert.equal(event.data.outside,true);
    assert(heads.includes(event.data.head),"the run names a commit of the terminal");
});

const delegated = () => sandbox("a job delegated to an agent: once after kill -9 at any moment, its answer, cancel, an unknown end, a missing container",async ({home,bin,env,serve}) => {
    // Never the user's Docker, whatever this server looks for.
    env.DOCKER_HOST = "unix:///nonexistent";
    // Stand-in for the CLI in its terminal. It reports with the tool of CCC, a held one as soon as its file exists, and tries again while no server runs.
    writeFileSync(join(bin,"codex"),"#!" + process.execPath + `
if (process.argv[2] === "app-server") process.exit(1);
// Not fetch: Node.js throws an error that nobody can catch if the server dies just when the connection opens.
const ask = (url,{headers,body}) => new Promise((done,fail) => { require("node:http").request(url,{method:"POST",agent:false,headers},r => {
    let text = ""; r.on("data",d => { text += d; }).on("error",fail).on("end",() => done({ok:r.statusCode < 300,text}));
}).on("error",fail).end(body); });
const fs = require("node:fs"), text = process.argv.at(-1).split("\\n\\n(This task")[0], [,name] = /hold (\\S+)/.exec(text) ?? [];
fs.appendFileSync(process.env.HOME + "/jobs",JSON.stringify({text,pid:process.pid,name}) + "\\n");
if (text.includes("fail")) process.exit(3);
const end = async () => { for (;;) try {
    const r = await ask(process.env.CCC_AGENT_URL + "/mcp",{headers:{Authorization:"Bearer " + process.env.CCC_AGENT_KEY,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},
        body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"finish_task",arguments:{result:"답: " + text}}})});
    // Like a real agent it reads the answer. CCC may ask it to report again.
    const said = r.text;
    if (r.ok && !JSON.parse(said).result.isError) process.exit(0);
    fs.appendFileSync(process.env.HOME + "/refused",JSON.stringify({name,said}) + "\\n");
    throw new Error("refused");
} catch { await new Promise(next => setTimeout(next,50)); } };
if (name) { const w = setInterval(() => { if (fs.existsSync(process.env.HOME + "/go-" + name)) { clearInterval(w); end(); } },20); } else end();`,{mode:0o755});
    const jobs = name => existsSync(join(home,"jobs")) ? readFileSync(join(home,"jobs"),"utf8").trim().split("\n").map(l => JSON.parse(l)).filter(j => !name || j.name === name) : [];
    const go = name => writeFileSync(join(home,"go-" + name),"");
    let server = await serve();
    const again = async () => { await server.kill(); server = await serve(); };
    const project = (await server.api("projectList")).projects[0].id;
    await server.api("projectTrust",{project,trusted:true});
    const job = (prompt,more = {}) => ({runtime:"codex",environment:"local",prompt,...more});
    const definition = {trigger:{type:"manual",settings:{}},limit:20,steps:[step("work","session.delegate",job("일: hold {{name}} {{text}}")),step("note","transform",{said:"{{steps.work.answer}}"})]};
    const text = '$(touch pwned) "; touch pwned #';
    const shown = await server.api("automationPreview",{project,draft:definition,event:{type:"manual",data:{name:"preview",text}}});
    assert.deepEqual(shown.steps.map(s => s.state),["ready","later"]);
    const rule = await enable(server,project,"맡기기",definition);
    const start = (name,requestId = randomUUID(),of = rule) => server.api("automationStart",{rule:of.id,requestId,input:{name,text}});
    const at = (run,id = "work") => run.steps.find(s => s.id === id).activity;
    const answer = (run,choice) => server.api("automationAnswer",{run:run.id,wait:run.wait.id,choice});
    await delay(300);
    assert.deepEqual([jobs().length,(await server.api("sessionList",{project})).sessions.length],[0,0],"a preview starts nothing");

    // Its time ends while the server is killed again and again.
    const limited = await enable(server,project,"최대 시간",{trigger:{type:"manual",settings:{}},limit:3,steps:[step("work","session.delegate",job("hold t1",{minutes:1}))]}), begun = Date.now();
    const {run:timed} = await start("x",undefined,limited);
    await until(() => jobs("t1").length,"process with a time limit");

    const folder = join(home,".ccc/server/automation-runs"), ways = [];
    const files = () => existsSync(folder) ? readdirSync(folder).filter(f => /^[a-f0-9-]{36}\.json$/.test(f)) : [];
    const spin = async check => { for (const end = Date.now() + 10000; Date.now() < end && !check(); await new Promise(setImmediate)); };
    for (const [n,wait] of [0,5,15,30,60,100,160,250,"runs","waits","answered"].entries()) {
        const name = "k" + n, requestId = randomUUID(), before = new Set(files());
        const sent = start(name,requestId).catch(() => undefined);
        await spin(() => files().some(f => !before.has(f)));
        const path = join(folder,files().find(f => !before.has(f))), facts = () => JSON.parse(readFileSync(path,"utf8")).content.facts;
        if (wait === "runs") await until(() => jobs(name).length,"process of the job");
        else if (wait === "waits" || wait === "answered") { await until(() => facts().at(-1).type === "waiting","waiting run"); if (wait === "answered") { await until(() => jobs(name).length,"process of the job"); go(name); await delay(25); } }
        else { await spin(() => facts().some(f => f.type === "started")); await delay(wait); }
        await server.kill(); await sent;
        ways.push(facts().at(-1).type + (jobs(name).length ? "+" : "-"));
        server = await serve();
        const {run} = await start(name,requestId);
        assert.equal(run + ".json",path.split("/").at(-1),"the same run");
        let value = await settled(server,run,["event","unconfirmed","done"]);
        go(name);
        // The server died between its note and the process: nobody can tell, so the user is asked and nothing is repeated.
        if (value.status === "unconfirmed") { assert.equal(jobs(name).length,0,"asked although the job runs"); ways[n] += "?"; await answer(value,"retry"); }
        value = await settled(server,run,["done"]);
        assert.equal(jobs(name).length,1,"one job after a kill at " + wait);
        assert.deepEqual([at(value).output.answer,at(value,"note").output.said,at(value).output.untrusted],["답: 일: hold " + name + " " + text,"답: 일: hold " + name + " " + text,true]);
    }
    console.log("  last stored fact at each kill, + if the process existed, ? if the user was asked: " + ways.join(" "));
    assert.equal(existsSync(join(home,"pwned")) || existsSync(join(home,"work/app/pwned")),false);

    // The run names its session while it waits, and a cancel ends the process, also in a later server.
    const {run:first} = await start("c1"), waiting = await settled(server,first,["event"]);
    assert.deepEqual([waiting.wait.cause,(await server.api("sessionList",{project})).sessions.some(s => s.id === waiting.wait.session && s.state === "running")],["job",true]);
    await until(() => jobs("c1").length,"process to cancel");
    await server.api("automationPause",{run:first});
    await again();
    assert(alive(jobs("c1")[0].pid),"a pause leaves the job alone");
    await server.api("automationCancel",{run:first});
    await until(() => !alive(jobs("c1")[0].pid),"end of the cancelled job");

    const over = at(await settled(server,timed,["failed"],90000));
    assert.deepEqual([over.error.code,typeof over.error.details.session,alive(jobs("t1")[0].pid),jobs("t1").length],["time-limit","string",false,1]);
    assert.match(over.error.message,/최대 시간 1분/);
    console.log("  the job with a limit of 1 minute failed " + Math.round((over.attempts.at(-1).endedAt - begun) / 1000) + " s after its start: " + over.error.message);

    // The end of the terminal owner takes the outcome with it.
    const {run:lost} = await start("u1");
    await settled(server,lost,["event"]);
    await until(() => jobs("u1").length,"process that is lost");
    process.kill(JSON.parse(readFileSync(join(home,".ccc/server/pty/owner.json"),"utf8")).identity.pid,"SIGKILL");
    const asked = await settled(server,lost,["unconfirmed"]);
    assert.match(asked.wait.question,/알 수 없습니다/);
    assert(asked.wait.session);
    await answer(asked,"stop");
    await delay(500);
    assert.equal(jobs("u1").length,1);
    if (alive(jobs("u1")[0].pid)) go("u1");

    const failing = await enable(server,project,"실패",{trigger:{type:"manual",settings:{}},limit:3,steps:[step("work","session.delegate",job("fail"))]});
    const failed = at(await settled(server,(await start("x",undefined,failing)).run,["failed"]));
    assert.deepEqual([failed.error.code,typeof failed.error.details.session],["job-failed","string"]);
    const boxed = await enable(server,project,"컨테이너",{trigger:{type:"manual",settings:{}},limit:3,steps:[step("work","session.delegate",job("안녕",{environment:"docker"}))]});
    const held = await settled(server,(await start("x",undefined,boxed)).run,["limit"]);
    assert.equal(held.wait.cause,"container");
    assert(!jobs().some(j => j.text === "안녕"));
    console.log("  without Docker the run waits: " + held.wait.question);
});

const services = () => sandbox("with the real plugin host, repositories, issue trigger and merge requests",async ({home,bin,root,env,serve}) => {
    const token = "tok-" + randomUUID(), tracker = await jira(token,[1,2].map(n => ({key:"AB-" + n,title:"이슈 " + n,versions:["TMF 5.1"],cycle:"정기"}))), lab = await gitlab(token);
    try {
        Object.assign(env,{GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_NOSYSTEM:"1",GIT_AUTHOR_NAME:"t",GIT_AUTHOR_EMAIL:"t@example.com",GIT_COMMITTER_NAME:"t",GIT_COMMITTER_EMAIL:"t@example.com"});
        const git = (...args) => execFileSync("git",args,{cwd:root,env,encoding:"utf8"}).trim();
        git("init","-q","-b","develop"); git("commit","-q","--allow-empty","-m","first");
        writeFileSync(join(bin,"claude"),"#!/bin/sh\nfor last; do :; done\nprintf '%s|%s\\n' \"$PWD\" \"$last\" >> \"$HOME/argv\"\nexec /bin/cat\n",{mode:0o755});
        const source = join(home,"publish"), file = join(home,"published");
        mkdirSync(source);
        // Its outside service is a file. `crash` ends the process after the write, before the answer.
        const release = version => {
            writeKit(source,{name:"test.publish",title:"Publish",version,provides:["steps"],main:`import { appendFileSync, existsSync, readFileSync } from "node:fs";
const file = ${JSON.stringify(file)};
export function activate(c) {
  c.register("steps",{id:"write",title:"쓰기",effect:"write",input:{type:"object",properties:{crash:{type:"boolean"}}},output:{type:"object",properties:{version:{type:"string"}}},
    async execute(input,{requestId}) { appendFileSync(file,requestId + "\\n"); if (input.crash) process.exit(3); return {output:{version:"${version}"}}; },
    async reconcile(input,{requestId}) { return existsSync(file) && readFileSync(file,"utf8").includes(requestId) ? {output:{version:"${version}",found:true}} : "not-done"; }});
  c.register("steps",{id:"confirm",title:"확인",effect:"read",input:{type:"object"},output:{type:"object",properties:{version:{type:"string"}}},
    async execute(input,{answer}) { return answer ? {output:{version:"${version}",choice:answer.choice}} : {wait:{reason:"approval",key:"go",question:"배포할까요?",choices:[{id:"yes",label:"예"}]}}; }});
}`});
        };
        release("1.0.0");
        let server = await serve();
        const [{id:project,checkouts:[main]}] = (await server.api("projectList")).projects;
        await turnOn(server.api,source);
        await server.api("projectTrust",{project,trusted:true});
        const installed = () => server.api("pluginList").then(l => l.plugins[0]);
        await until(async () => (await installed()).state === "running","plugin");
        const jiraId = (await server.api("integrationConnectionSave",{kind:"jira-server",name:"Jira",baseUrl:tracker.url})).id;
        await server.api("integrationTokenSet",{id:jiraId,token,baseUrl:tracker.url});
        const {repositories:[repository]} = await server.api("automationChoices",{project});
        assert(repository,"the connected repository is offered");

        const steps = [step("prepare","repository.prepare",{repositories:[{repository:repository.id,mode:"fork",base:"develop",branch:"work/{{issue.key}}"}]}),
            step("go","session.start",{runtime:"claude",environment:"local",checkout:"{{steps.prepare.checkouts.0.checkout}}",checkouts:"{{steps.prepare.folders}}",prompt:"/talos:develop {{issue.key}}"}),
            step("write","test.publish/write",{crash:true}),step("confirm","test.publish/confirm"),step("last","test.publish/write")];
        const definition = {trigger:{type:"issue.assigned",settings:{connection:"Jira",query:"assignee = currentUser()",everySeconds:30}},limit:3,steps};
        const shown = await server.api("automationPreview",{project,draft:definition,event:{type:"issue.assigned",data:{issue:{key:"AB-1"},connection:jiraId}}});
        assert.deepEqual(shown.steps.map(s => s.state),["ready","later","unavailable","unavailable","unavailable"]);
        assert.equal(git("worktree","list").split("\n").length,1,"a preview makes no worktree");
        const rule = await enable(server,project,"이슈",definition);
        const runs = async () => (await server.api("automationRuns",{rule:rule.id})).runs;
        await until(async () => { const r = await runs(); return r.length === 2 && r.every(x => x.status === "approval"); },"two issues that wait for approval",120000).catch(async error => {
            throw new Error(error.message + " " + JSON.stringify(await Promise.all((await runs()).map(r => server.api("automationRun",{run:r.id}).then(v => [v.status,v.steps.map(s => [s.id,s.activity?.state,s.activity?.error])])))) + server.child.text.replace(/http\S+/g,""));
        });
        const lines = path => readFileSync(path,"utf8").trim().split("\n");
        assert.deepEqual(lines(join(home,"argv")).map(l => l.split("|")[1]).sort(),["/talos:develop AB-1","/talos:develop AB-2"]);
        assert(lines(join(home,"argv")).every(l => l.split("|")[0] !== root),"each session works in its own copy");
        assert.equal(lines(file).length,2,"a write whose process died is looked up, not repeated");
        const [first,second] = await Promise.all((await runs()).map(r => server.api("automationRun",{run:r.id})));
        const at = (run, id) => run.steps.find(s => s.id === id).activity;
        assert.equal(at(first,"write").how,"reconciled");

        // An update while both runs wait, and a server that dies.
        release("2.0.0");
        await server.api("pluginReload",{plugin:"test.publish"});
        await until(async () => { const e = await installed(); return e.versions.find(v => v.revision === e.active).version === "2.0.0"; },"new version");
        await server.kill();
        server = await serve();
        for (const run of [first,second]) await server.api("automationAnswer",{run:run.id,wait:at(run,"confirm").wait.id,choice:"yes"});
        for (const run of [first,second]) {
            const ended = await settled(server,run.id,["done"]);
            assert.deepEqual([at(ended,"confirm").output,at(ended,"last").output,at(ended,"last").operationVersion],[{version:"1.0.0",choice:"yes"},{version:"1.0.0"},"1.0.0"]);
        }
        assert.equal((await installed()).inUse,0,"ended runs keep no copy");
        const quick = (name,...list) => enable(server,project,name,{trigger:{type:"manual",settings:{}},limit:3,steps:list});
        const go = async ({id},input = {}) => (await server.api("automationStart",{rule:id,requestId:randomUUID(),input})).run;
        assert.equal(at(await settled(server,await go(await quick("새 버전",step("a","test.publish/write"))),["done"]),"a").output.version,"2.0.0");

        // Refusals of the repository service stay readable.
        const taken = await quick("사용 중인 브랜치",step("a","repository.prepare",{repositories:[{repository:repository.id,mode:"fork",branch:"develop"}]}));
        const refused = at(await settled(server,await go(taken),["failed"]),"a");
        assert.equal(refused.error.code,"branch-in-use");
        assert.equal(refused.error.details.branch,"develop");

        // The server dies while a working copy is made.
        const fork = await quick("사본",step("a","repository.prepare",{repositories:[{repository:repository.id,mode:"fork",base:"develop",branch:"kill/{{n}}"}]}));
        const ways = [];
        for (const [n,pause] of [[1,0],[2,20],[3,60],[4,120],[5,250]]) {
            const run = await go(fork,{n});
            const path = join(home,".ccc/server/automation-runs",run + ".json");
            await until(() => /"started"/.test(readFileSync(path,"utf8")),"started step");
            await delay(pause);
            await server.kill();
            server = await serve();
            const ended = await settled(server,run,["done"]);
            ways.push(at(ended,"a").attempts.length);
            assert.equal(git("worktree","list").split("\n").filter(l => l.includes("[kill/" + n + "]")).length,1);
        }
        console.log("  attempts per interrupted working copy: " + ways.join(" "));

        // The company's own mapping decides the project. The rule belongs to none.
        await server.api("integrationMappingSave",{revision:0,mapping:{solutionField:"fixVersions",cycleField:"Release Cycle",runtime:"claude",profile:"default",environment:"local",prompt:"/talos:develop {{issue.key}}",
            solutions:[{id:randomUUID(),name:"TMF",match:["TMF *"],project,repositories:[{repository:repository.id,mode:"fork",bases:[{cycle:"정기",branch:"develop"},{cycle:"비정기",branch:"hotfix"}]}]}]}});
        const hub = await server.api("integrationConnectionSave",{kind:"gitlab",name:"GitLab",baseUrl:lab.url});
        await server.api("integrationTokenSet",{id:hub.id,token,baseUrl:lab.url});
        const flow = await enable(server,undefined,"전체",{trigger:{type:"manual",settings:{}},limit:3,steps:[step("start","issue.start",{issue:"{{key}}",connection:"Jira"}),step("wait","session.wait",{session:"{{steps.start.session}}"}),
            step("merge","merge-request.create",{repository:"group/sub/app",source:"work/{{key}}",target:"develop",title:"{{key}} 개발",connection:"GitLab"})]});
        const run = await go(flow,{key:"AB-1"});
        const waiting = await settled(server,run,["event"]);
        const session = at(waiting,"start").output.session, client = randomUUID();
        lab.faults.push({match:"POST",lose:true});
        await server.api("sessionClaim",{project,id:session,client});
        await server.api("sessionInput",{project,id:session,client,data:"\x04"});
        const ended = await settled(server,run,["done","failed","unconfirmed"]);
        assert.equal(ended.status,"done",JSON.stringify(ended.steps.at(-1)));
        assert.equal(lab.merges.length,1);
        assert.equal(lab.requests.filter(r => r.method === "POST").length,1,"the lost answer led to a look, not to a second request");
        assert.equal(at(ended,"merge").output.source,"work/AB-1");
        // The queue of the integration must not start an issue whose run was cancelled.
        await server.api("automationEnable",{rule:rule.id,enabled:false});
        tracker.issues.push(...[3,4].map(n => ({key:"AB-" + n,title:"이슈 " + n,versions:["TMF 5.1"],cycle:"정기"})));
        const issue = await enable(server,undefined,"이슈만",{trigger:{type:"manual",settings:{}},limit:3,steps:[step("start","issue.start",{issue:"{{key}}",connection:"Jira"})]});
        await server.api("integrationLimitSave",{limit:1});
        const third = at(await settled(server,await go(issue,{key:"AB-3"}),["done"]),"start");
        const fourth = await go(issue,{key:"AB-4"});
        assert.equal((await settled(server,fourth,["limit"])).wait.cause,"places");
        assert((await server.api("inboxList")).notices.some(n => n.kind === "limit" && n.state === "open"));
        await server.api("automationCancel",{run:fourth});
        await server.api("sessionClaim",{project,id:third.output.session,client});
        await server.api("sessionInput",{project,id:third.output.session,client,data:"\x04"});
        await until(async () => (await server.api("sessionList",{project})).sessions.find(s => s.id === third.output.session).state === "exited","end of the third issue");
        await delay(2000);
        assert(!lines(join(home,"argv")).some(l => l.endsWith("AB-4")),"a cancelled issue stays unstarted");
        assert(!(await server.api("inboxList")).notices.some(n => n.kind === "limit" && n.state === "open"));
        assert.equal(third.targets.length,1);
        assert(!JSON.stringify(ended).includes(token) && !server.child.text.includes(token));
        assert.equal(main.id.length,36);
    } finally { tracker.close(); lab.close(); }
});

async function main() {
    const wanted = process.argv.slice(2), all = {processes,crashes,behaviour,guards,delegated,services};
    for (const [name,run] of Object.entries(all)) if (!wanted.length || wanted.includes(name)) try { await run(); }
    catch (error) { console.error("FAIL " + name,String(error.stack).replace(/\/[a-f0-9]{48}/g,"/[key]")); process.exitCode = 1; }
}
if (process.argv[2] === "worker") await worker(process.argv[3],Number(process.argv[4]),process.argv[5],process.argv[6]);
else await main();
