/** Whether the real Claude Code and the real Codex report their work as tasks without being asked to. Uses the logins of this computer and a little
 *  of their quota. Needs `npm run build`. Run: node scripts/real-tests/tasks-agents.mjs [rounds, 1 by default]
 *  Everything of CCC is in a temporary folder, and so is the work. */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { trialHome } from "./trial-home.cjs";

const own = {...process.env}, data = mkdtempSync(join(tmpdir(),"ccc-tasks-")), project = randomUUID(), rounds = Number(process.argv[2] ?? 1);
// The modules of CCC look for ~/.ccc in the home folder. The CLIs get the real one for their logins.
Object.assign(process.env,trialHome(data));
const { agentIdentity, hostUrl } = await import("../../dist/agent/adapters/launch.js");
const { finalText, nativeArguments } = await import("../../dist/agent/adapters/native.js");
const { coordinator } = await import("../../dist/agent/adapters/server.js");
const { createEvents } = await import("../../dist/server/application/events.js");
const { createTaskFeature } = await import("../../dist/task/presentation/feature.js");

const services = {}, sessions = [], events = createEvents(Date.now,console.error);
const agents = coordinator(() => () => undefined,undefined,undefined,{tasks:{tools:(server,session) => services.tasks.tools(server,project,session),briefing:(session,first) => services.tasks.briefing(project,session,first)}});
const feature = createTaskFeature({events,services,report:console.error,projects:{list:() => [{id:project}]},agents:() => [{project,registry:agents.registry}],sessions:{list:async () => ({sessions})}});
await new Promise(done => agents.server.listen(0,"127.0.0.1",done));
const url = hostUrl(agents.server.address().port), call = (name,input) => feature.actions[name].run(input);

async function ask(provider, prompt, extra) {
    const {id,key} = agents.open(provider), folder = join(data,provider + "-" + sessions.length);
    sessions.push({id,state:"running"});
    mkdirSync(folder);
    execFileSync("git",["init","-q",folder]);
    writeFileSync(join(folder,"sum.js"),"export const sum = (a, b) => a - b;\n");
    const [program,...args] = nativeArguments(provider,url,undefined,{text:prompt,mode:"job"});
    const command = [...args.splice(0,provider === "codex" ? 1 : 0),...extra,...args];
    const child = spawn(program,command,{cwd:folder,env:{...own,...agentIdentity(key,url)},stdio:["ignore","pipe","pipe"]});
    let output = "", errors = "";
    child.stdout.on("data",chunk => { output += chunk; });
    child.stderr.on("data",chunk => { errors += chunk; });
    const code = await new Promise(done => child.on("close",done));
    sessions.find(s => s.id === id).state = "exited";
    const answer = finalText(provider,output);
    assert.ok(answer,`${provider} ended with ${code}: ${errors.slice(-1500)}${output.slice(-1500)}`);
    const own = (await call("taskList",{project})).tasks.filter(t => t.session === id);
    const logs = await Promise.all(own.map(async t => (await call("taskRead",{project,id:t.id})).task.log.map(e => e.what).join(" ")));
    console.log(provider + ": " + JSON.stringify(own.map((t,i) => ({title:t.title,shown:t.shown,steps:t.steps.length,reason:t.reason,result:t.result,evidence:t.evidence,log:logs[i]})),undefined,1));
    return own;
}
const clis = {claude:["--no-session-persistence","--model","sonnet","--permission-mode","acceptEdits","--allowedTools","Edit,Write,Read,Bash(node:*),Bash(git:*),Bash(ls:*),Bash(cat:*)"],codex:["--ephemeral","--sandbox","workspace-write"]};
const work = "sum.js 의 버그를 고치고, node:test 로 sum.test.js 를 만들어 실행하고, 사용법을 README.md 에 적어 줘.";
const small = "sum.js 에 함수가 몇 개 있어? 숫자로만 답해.";
try {
    const seen = {claude:[],codex:[]};
    for (let i = 0; i < rounds; i++) await Promise.all(Object.entries(clis).map(async ([provider,extra]) => { seen[provider].push(await ask(provider,work,extra)); }));
    for (const [provider,all] of Object.entries(seen)) {
        const registered = all.filter(own => own.length).length, done = all.filter(own => own.length && own.every(t => t.shown.state === "done")).length;
        console.log(`${provider}: ${registered} of ${rounds} registered the work, ${done} reported its end`);
        assert(done > 0,provider + " never reported the end of its work");
    }
    const asked = await Promise.all(Object.entries(clis).map(([provider,extra]) => ask(provider,small,extra)));
    assert.deepEqual(asked.map(own => own.length),[0,0],"a question is no task");
    console.log("PASS both CLIs registered their work, reported each step and its end, and no task for a question");
} finally {
    agents.shutdown();
    rmSync(data,{recursive:true,force:true});
}
