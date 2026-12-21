// Automations on real servers, processes, shells and files from a built checkout, in temporary HOMEs.
// Stand-ins: the provider CLI on PATH, and in `processes` the server around the engine and one outside service (a file).
//   node scripts/real-tests/automation-server.mjs
import { strict as assert } from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const self = fileURLToPath(import.meta.url), dist = join(self,"../../../dist");
const alive = pid => { try { process.kill(pid,0); return true; } catch { return false; } };
async function until(check, what, timeout = 15000) {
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
    const extensions = localRegistry();
    extensions.registerBuiltin("fake","1",{steps:[
        {id:"write",title:"",effect:"write",input:{type:"object"},output:{type:"object"},execute,reconcile:async (_i,{requestId}) => lines().includes(requestId) ? {output:{found:true}} : "not-done"},
        {id:"blind",title:"",effect:"write",input:{type:"object"},output:{type:"object"},execute}]});
    const s = createAutomations({projects,sessions:{list:async () => ({sessions:[]})},events:createEvents(Date.now,report),services:{extensions},origin:() => "",report});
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
    const env = {HOME:home,PATH:bin + ":/usr/bin:/bin:/usr/sbin:/sbin",SHELL:"/bin/sh",LANG:"en_US.UTF-8",CCC_DEVICE_BROKER_AUTO_START:"0",SECRET_FOR_TEST:"do-not-leak"};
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
    const owner = () => { const file = join(home,".ccc/run/pty/owner.json"); return existsSync(file) ? JSON.parse(readFileSync(file,"utf8")).identity.pid : undefined; };
    try { await run({home,bin,root,env,start,serve}); console.log("PASS " + name); }
    finally {
        for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        const pid = owner();
        if (pid && alive(pid)) { process.kill(pid,"SIGTERM"); await until(() => !alive(pid),"owner exit").catch(() => process.kill(pid,"SIGKILL")); }
        rmSync(home,{recursive:true,force:true});
    }
}
async function enable(server, project, name, draft) {
    let rule = await server.api("automationCreate",{requestId:randomUUID(),name,project,draft});
    assert.deepEqual(rule.problems,[]);
    if (rule.unread.length) rule = await server.api("automationReview",{rule:rule.id,hashes:rule.unread.map(u => u.hash)});
    return server.api("automationActivate",{rule:rule.id,revision:rule.revision});
}
const hook = (server, rule, delivery, body, headers) => fetch(server.origin + "/hooks/automation/" + rule,{method:"POST",body,headers:{"X-CCC-Delivery":delivery,...headers}});
const settled = (server, run, wanted) => until(async () => { const value = await server.api("automationRun",{run}); return wanted.includes(value.status) && value; },"run state " + wanted);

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
    const rule = await enable(server,project,"세션",{trigger:{type:"webhook",settings:{}},limit:3,steps:[step("go","ccc-automation/session-start",{runtime:"shell",environment:"local"}),step("note","transform",{id:"{{steps.go.session}}"})]});
    const {secret} = await server.api("automationWebhook",{rule:rule.id});
    const client = randomUUID(), auth = {Authorization:"Bearer " + secret}, seen = [];
    const runFile = () => readdirSync(join(home,".ccc/server/automation-runs")).filter(f => /^[a-f0-9-]{36}\.json$/.test(f));
    for (const wait of [0,40,"started","started","started","started",130,200,500]) {
        const delivery = "d-" + seen.length, before = new Set(runFile());
        const sent = hook(server,rule.id,delivery,'{"n":1}',auth).then(r => r.status,() => 0);
        await until(() => runFile().some(f => !before.has(f)),"stored run");
        if (wait === "started") for (const path = join(home,".ccc/server/automation-runs",runFile().find(f => !before.has(f))); !/"started"/.test(readFileSync(path,"utf8")); await new Promise(setImmediate));
        else await delay(wait);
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
    }
    console.log("  last stored fact at each kill: " + seen.join(" "));
    assert(seen.includes("created") && seen.includes("started") && seen.includes("ended"),"kills before, during and after the step");
});

const behaviour = () => sandbox("webhook, limit, answers after a restart, prompt as one argument, preview, hostile code",async ({home,bin,root,serve}) => {
    const cli = join(bin,"claude");
    writeFileSync(cli,"#!" + process.execPath + `\nrequire("node:fs").appendFileSync(process.env.HOME+"/argv",JSON.stringify(process.argv.slice(-3))+"\\n");console.log(JSON.stringify({type:"result",result:"끝"}));`);
    chmodSync(cli,0o755);
    let server = await serve();
    const project = (await server.api("projectList")).projects[0].id;
    const rule = await enable(server,project,"질문",{trigger:{type:"webhook",settings:{}},limit:3,steps:[
        step("ask","ask",{question:"{{issue.key}} 시작?"}),step("go","ccc-automation/session-start",{runtime:"claude",environment:"local",mode:"job",prompt:"/talos:develop {{issue.key}}"}),step("end","ccc-automation/session-wait",{session:"{{steps.go.session}}"}),
        step("text","ccc-automation/session-start",{runtime:"claude",environment:"local",mode:"job",prompt:"정리: {{issue.title}}"})]});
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
    const argv = await until(() => { const l = existsSync(join(home,"argv")) ? readFileSync(join(home,"argv"),"utf8").trim().split("\n") : []; return l.length === 2 && l.map(JSON.parse); },"two jobs");
    assert.deepEqual(argv,[["--output-format","json","/talos:develop K-1"],["--output-format","json","정리: " + title]]);
    assert(!existsSync(join(root,"pwned")) && !existsSync(join(home,"pwned")));

    // Preview: count everything it could have changed.
    const files = () => execFileSync("/usr/bin/find",[home,"-type","f","-newer",join(home,"mark")],{encoding:"utf8"}).split("\n").filter(Boolean);
    await delay(1100); writeFileSync(join(home,"mark"),""); await delay(1100);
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
    const loop = await until(() => execFileSync("/bin/ps",["-A","-o","pid=,ppid=,command="],{encoding:"utf8"}).split("\n").map(l => l.trim().split(/\s+/)).find(p => p[1] === String(server.child.pid) && p.includes("--permission"))?.[0],"code process");
    await server.kill();
    const since = Date.now();
    await until(() => !alive(Number(loop)),"end of the orphaned loop",45000);
    console.log("  orphaned loop ended after " + Math.round((Date.now() - since) / 1000) + " s");
    const stored = readdirSync(join(home,".ccc/server/automation")).map(f => join(home,".ccc/server/automation",f)).concat(join(home,".ccc/server/automation-runs"));
    for (const file of stored) assert.equal(statSync(file).mode & 0o077,0,file);
});

async function main() {
    const wanted = process.argv.slice(2), all = {processes,crashes,behaviour};
    for (const [name,run] of Object.entries(all)) if (!wanted.length || wanted.includes(name)) try { await run(); }
    catch (error) { console.error("FAIL " + name,String(error.stack).replace(/\/[a-f0-9]{48}/g,"/[key]")); process.exitCode = 1; }
}
if (process.argv[2] === "worker") await worker(process.argv[3],Number(process.argv[4]),process.argv[5],process.argv[6]);
else await main();
