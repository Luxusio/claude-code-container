// Real server, owner and shell processes from a built checkout, in temporary HOMEs.
// Provider CLIs are stand-ins on PATH. Nothing contacts an outside service.
//   node scripts/real-tests/session-server.mjs [--docker]
import { strict as assert } from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { trialHome } from "./trial-home.cjs";

const dist = join(process.cwd(),"dist");
const alive = pid => { try { process.kill(pid,0); return true; } catch { return false; } };
async function until(check, what, timeout = 15000) {
    for (const end = Date.now() + timeout; Date.now() < end; await delay(50)) {
        const value = await check();
        if (value) return value;
    }
    throw new Error("Timed out: " + what);
}

async function sandbox(name, run) {
    const home = realpathSync(mkdtempSync("/tmp/ccc-s-"));
    const servers = new Set();
    const bin = join(home,"bin");
    mkdirSync(bin);
    // System programs only: a test must never reach a provider CLI installed on this computer.
    const env = {...trialHome(home),CCC_PROGRAM_FOLDERS:"given",PATH:bin + ":/usr/bin:/bin:/usr/sbin:/sbin",SHELL:"/bin/sh",LANG:"en_US.UTF-8",CCC_AUTOMATION:process.env.CCC_AUTOMATION ?? "1",CCC_DEVICE_BROKER_AUTO_START:"0"};
    const folder = path => { mkdirSync(join(home,path),{recursive:true}); return join(home,path); };
    /** Resolves with the printed address, and whether the process stays as the server. */
    async function serve(cwd,extra = {}) {
        const child = spawn(process.execPath,[join(dist,"index.js"),"agent","serve"],{cwd,env:{...env,...extra},stdio:["ignore","pipe","pipe"]});
        servers.add(child);
        let text = "";
        child.stdout.on("data",chunk => { text += chunk; });
        child.stderr.on("data",chunk => { text += chunk; });
        const url = await until(() => {
            if (child.exitCode) throw new Error("Server failed: " + text);
            return /http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/.exec(text)?.[0];
        },"server address");
        await Promise.race([once(child,"exit"),delay(700)]);
        const post = async (path,action,params = {},headers = {}) => {
            const response = await fetch(url + path,{method:"POST",headers:{"Content-Type":"application/json",Origin:new URL(url).origin,...headers},body:JSON.stringify({action,...params})});
            const body = await response.text();
            return {status:response.status,value:body ? JSON.parse(body) : undefined};
        };
        const need = path => async (action,params) => {
            const {status,value} = await post(path,action,params);
            if (status !== 200) throw Object.assign(new Error(action + ": " + JSON.stringify(value)),{code:value?.code});
            return value;
        };
        return {child,url,text:() => text,stays:child.exitCode === null,post,api:need("/api"),
            async end(signal) { const closed = once(child,"exit"); child.kill(signal); await closed; }};
    }
    const owner = () => { const file = join(home,".ccc/server/pty/owner.json"); return existsSync(file) ? JSON.parse(readFileSync(file,"utf8")).identity.pid : undefined; };
    try {
        await run({home,bin,env,folder,serve,owner});
        console.log("PASS " + name);
    } finally {
        for (const child of servers) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        const pid = owner();
        if (pid && alive(pid)) { process.kill(pid,"SIGTERM"); await until(() => !alive(pid),"owner exit").catch(() => process.kill(pid,"SIGKILL")); }
        rmSync(home,{recursive:true,force:true});
    }
}
async function read(server, target, text, after = 0, limit = 15000) {
    let output = "";
    await until(async () => {
        const part = await server.api("sessionRead",{...target,after,wait:200});
        output += part.data;
        after = part.cursor;
        return output.includes(text);
    },"output " + text,limit);
    return {output,cursor:after};
}

const replacement = () => sandbox("two same-named projects, three shells, server stop, crash and replacement",async ({home,folder,serve,owner}) => {
    const roots = [folder("one/app"),folder("two/app")];
    // Both start at the same moment. One becomes the server, the other joins it.
    // Different locales and time zones must not hide them from each other.
    const pair = await Promise.all([serve(roots[0],{LC_ALL:"en_US.UTF-8",TZ:"UTC"}),serve(roots[1],{LC_ALL:"ko_KR.UTF-8",TZ:"Asia/Seoul"})]);
    assert.equal(pair.filter(s => s.stays).length,1);
    assert.equal(pair[0].url,pair[1].url);
    let server = pair.find(s => s.stays);
    assert.equal(pair.find(s => !s.stays).child.exitCode,0);
    const {projects} = await server.api("projectList");
    assert.deepEqual(projects.map(p => p.checkouts[0].path).sort(),roots);
    assert.equal(new Set(projects.map(p => p.id)).size,2);
    assert.equal(owner(),undefined,"no owner before the first shell");
    // run/ holds disposable files. Deleting it must not allow a second server.
    for (const [n,damage] of [
        () => rmSync(join(home,".ccc/run"),{recursive:true,force:true}),
        () => rmSync(join(home,".ccc/server/state"),{recursive:true,force:true}),
        () => writeFileSync(join(home,".ccc/server/state/server.json"),"{",{mode:0o600}),
    ].entries()) {
        damage();
        const joined = await serve(roots[1],{TZ:"America/New_York"});
        assert.deepEqual([joined.stays,joined.url],[false,server.url],"damage " + n);
    }
    const project = root => projects.find(p => p.checkouts[0].path === root).id;

    const client = randomUUID();
    const shells = [];
    for (const [n,root] of [[0,roots[0]],[1,roots[0]],[2,roots[1]]]) {
        const request = {project:project(root),environment:"local",runtime:"shell",client,cols:90 + n,rows:30,requestId:randomUUID()};
        const [session,repeated] = await Promise.all([server.api("sessionStart",request),server.api("sessionStart",request)]);
        assert.equal(repeated.id,session.id,"a repeated request opens one shell");
        const target = {project:request.project,id:session.id,client};
        await server.api("sessionInput",{...target,data:`stty -echo; pwd; printf '한글 %s\\n' ${n}\r`});
        const seen = await read(server,target,"한글 " + n);
        assert(seen.output.includes(root),"opened in its own folder");
        await server.api("sessionInput",{...target,data:`i=0; while :; do i=$((i+1)); echo "s${n}-$i;"; sleep 0.1; done\r`});
        shells.push({n,request,target,pid:session.pid,...await read(server,target,`s${n}-3;`,seen.cursor)});
    }
    const [a,,c] = shells, numbersOf = s => [...s.output.matchAll(/-(\d+);/g)].map(m => Number(m[1]));
    const wrong = {...a.target,project:c.target.project};
    for (const action of ["sessionRead","sessionInput","sessionStop"]) {
        const extra = action === "sessionRead" ? {after:0} : action === "sessionInput" ? {data:"x"} : {};
        assert.equal((await server.post("/api",action,{...wrong,...extra})).value.code,"not-found",action);
    }
    const guard = async (path,headers) => (await server.post(path,"projectList",{},headers)).status;
    assert.equal(await guard("/api",{Origin:"https://example.com"}),403);
    const base = new URL(server.url).origin;
    const control = headers => fetch(base + "/control",{method:"POST",headers:{"Content-Type":"application/json",...headers},body:'{"action":"hello"}'}).then(r => r.status);
    assert.equal(await control({}),403);
    assert.equal(await control({Authorization:"Bearer " + "0".repeat(64),Origin:base}),403);

    const pid = owner();
    for (const [signal,root] of [["SIGTERM",roots[1]],["SIGKILL",roots[0]]]) {
        const before = server.child.pid;
        await server.end(signal);
        for (const s of shells) assert(alive(s.pid),"shell survives " + signal);
        await delay(400);
        server = await serve(root);
        assert(server.stays && server.child.pid !== before);
        assert.equal(owner(),pid,"same owner");
        for (const s of shells) {
            const {sessions} = await server.api("sessionList",{project:s.target.project});
            const found = sessions.find(item => item.id === s.target.id);
            assert.deepEqual([found.pid,found.state,found.cols,found.rows],[s.pid,"running",90 + s.n,30]);
            // On a slow computer the last read may have brought more than it waited for.
            const seen = await read(server,s.target,`s${s.n}-${numbersOf(s).at(-1) + 8};`,s.cursor);
            s.cursor = seen.cursor;
            s.output += seen.output;
        }
    }
    for (const s of shells) {
        const numbers = numbersOf(s);
        assert(numbers.length > 15);
        assert.deepEqual(numbers,numbers.map((_,i) => numbers[0] + i),"no output lost or repeated");
    }
    console.log("  shells",shells.map(s => s.pid).join(" "),"kept across SIGTERM and SIGKILL of the server");

    // Another page of the new server works on the same terminals.
    const page = await server.api("sessionList",{project:project(roots[0])});
    assert.deepEqual(page.sessions.map(s => s.pid).sort(),shells.filter(s => s.request.project === project(roots[0])).map(s => s.pid).sort());
    const other = randomUUID();
    const claimed = {...a.target,client:other};
    await server.api("sessionClaim",claimed);
    assert.equal((await server.post("/api","sessionInput",{...a.target,data:"x"})).value.code,"not-owner");
    await server.api("sessionResize",{...claimed,cols:120,rows:40});
    // sh itself ignores a Ctrl+C that arrives while it starts a program. The answer to the command shows that the loop has ended.
    let answer = "", {cursor} = a;
    await until(async () => {
        await server.api("sessionInput",{...claimed,data:"\x03"});
        await server.api("sessionInput",{...claimed,data:"echo pid=$$ $(stty size); pwd\r"});
        for (const end = Date.now() + 2000; Date.now() < end;) {
            const part = await server.api("sessionRead",{...a.target,after:cursor,wait:200});
            answer += part.data;
            cursor = part.cursor;
            if (/pid=\d+ \d+ \d+\r\n.+\r\n/.test(answer)) return true;
        }
    },"the shell after Ctrl+C",30000);
    assert(answer.includes(`pid=${a.pid} 40 120\r\n${roots[0]}\r\n`),answer.slice(-300));

    // Ending one session, archiving a project and stopping the server are separate things.
    await server.api("sessionStop",{...claimed});
    await until(() => !alive(a.pid),"explicit stop");
    await server.api("projectArchive",{project:c.target.project,archived:true});
    assert.equal((await server.post("/api","sessionStart",{...c.request,requestId:randomUUID()})).value.code,"archived");
    assert(alive(c.pid) && existsSync(roots[1]));
    assert.equal((await server.api("projectList")).projects.length,1);
    await read(server,c.target,"s2-",c.cursor);

    // The owner dies: say so, start nothing by itself.
    process.kill(pid,"SIGKILL");
    await until(() => !alive(c.pid),"shell ends with its owner");
    const {sessions} = await server.api("sessionList",{project:c.target.project});
    assert.deepEqual(sessions.map(s => [s.id,s.state]),[[c.target.id,"lost"]]);
    assert.equal((await server.post("/api","sessionInput",{...c.target,data:"x"})).value.code,"owner-absent");
    await delay(300);
    assert(!alive(owner()),"no owner was started by looking");
    const state = readFileSync(join(home,".ccc/server/pty/sessions.json"),"utf8");
    assert(!state.includes("한글") && !state.includes("LANG"),"neither output nor environment is stored");
});

const delegation = () => sandbox("agent sessions: parent and server end, the child finishes and keeps its parent",async ({home,bin,folder,serve}) => {
    const program = (name,source) => { writeFileSync(join(bin,name),"#!" + process.execPath + "\n" + source); chmodSync(join(bin,name),0o755); };
    program("claude",`
const call=async(name,args)=>{const r=await fetch(process.env.CCC_AGENT_URL+"/mcp",{method:"POST",headers:{Authorization:"Bearer "+process.env.CCC_AGENT_KEY,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},
 body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}})});return (await r.json()).result.content[0].text};
process.stdout.write("ready\\n");let text="";
process.stdin.on("data",async d=>{text+=d;if(!/[\\r\\n]/.test(text))return;const line=text.trim();text="";
 try{console.log("reply:"+(line==="spawn"?await call("spawn_agent",{provider:"codex",task:"work"}):await call("list_child_agents",{}))+":end")}catch(e){console.log("reply:failed "+e.message+":end")}});`);
    program("codex",`
require("node:fs").appendFileSync(process.env.HOME+"/runs",process.pid+" "+process.cwd()+"\\n");
setTimeout(()=>console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"작업 끝"}})),4000);`);
    const root = folder("work/app");
    let server = await serve(root);
    const project = (await server.api("projectList")).projects[0].id;
    const client = randomUUID();
    const base = {project,environment:"local",client,cols:100,rows:30};
    const shell = await server.api("sessionStart",{...base,runtime:"shell",requestId:randomUUID()});
    const agent = await server.api("sessionStart",{...base,runtime:"claude",parent:shell.id,requestId:randomUUID()});
    const target = {project,id:agent.id,client};
    await read(server,target,"ready");

    // A running agent keeps its identity and address when the server is replaced.
    await server.end("SIGTERM");
    server = await serve(root);
    await server.api("sessionInput",{...target,data:"spawn\r"});
    const child = JSON.parse(/reply:(\{.*?\}):end/.exec((await read(server,target,":end")).output)[1]).id;
    const run = await until(() => existsSync(join(home,"runs")) && readFileSync(join(home,"runs"),"utf8").trim(),"child process");
    const [pid,cwd] = [Number(run.split(" ")[0]),run.split(" ")[1]];
    assert.equal(cwd,root);
    const tree = async () => Object.fromEntries((await server.api("sessionList",{project})).sessions.map(s => [s.id,s]));
    assert.equal((await tree())[child].parent,agent.id);

    await server.api("sessionStop",target);
    await server.api("sessionStop",{...target,id:shell.id});
    await server.end("SIGKILL");
    assert(alive(pid),"child outlives its parents and the server");
    server = await serve(root);
    const list = await until(async () => { const t = await tree(); return t[child]?.agent.phase === "completed" && t; },"child completion");
    assert.equal(list[child].parent,agent.id);
    assert.equal(readFileSync(join(home,"runs"),"utf8").trim().split("\n").length,1,"the work ran once");
    const notice = await until(async () => (await server.api("inboxList")).notices.find(n => n.session === child),"notice of the finished job");
    assert.equal(notice.kind,"completed");
    assert.equal((await server.api("inboxResult",{id:notice.id})).result,"작업 끝");
    assert(!readFileSync(join(home,".ccc/server/state/coordinator-" + project + ".json"),"utf8").includes("작업"));
});

const terminal = () => sandbox("ccc agent open keeps its identity across a server change; an earlier server is left alone",async ({home,env,folder,serve}) => {
    const root = folder("open/app"), old = folder("old/app");
    let server = await serve(root);
    // Stands in for the ccc entry point, which would create a container.
    const entry = join(home,"entry.mjs");
    writeFileSync(entry,`import {existsSync} from "node:fs";
const ask=()=>fetch(process.env.CCC_AGENT_URL.replace("host.docker.internal","127.0.0.1")+"/inbox",{method:"POST",headers:{Authorization:"Bearer "+process.env.CCC_AGENT_KEY},body:"{}"});
console.log("cli started");
const timer=setInterval(async()=>{try{const r=await ask();const m=await r.json();if(m.length){console.log("got:"+m[0].text);clearInterval(timer)}}catch{}},100);`);
    const runner = join(home,"runner.mjs");
    writeFileSync(runner,`import {agentCli} from ${JSON.stringify(pathToFileURL(join(dist,"agent/presentation/cli.js")).href)};await agentCli(process.argv.slice(2),${JSON.stringify(entry)});`);
    const cli = args => spawn(process.execPath,[runner,...args],{cwd:root,env,stdio:["ignore","pipe","pipe"]});
    const open = cli(["open","claude"]);
    const closed = once(open,"close");
    let text = "";
    open.stdout.on("data",c => { text += c; }); open.stderr.on("data",c => { text += c; });
    const id = await until(() => /CCC session ([a-f0-9-]{36})/.exec(text)?.[1],"agent terminal");
    // The ID is shown first. Without a server in the moment before the CLI starts, the command ends with an error.
    await until(() => text.includes("cli started"),"agent CLI");
    await server.end("SIGKILL");
    server = await serve(root);
    await delay(1300);
    const sent = cli(["send",id,"다시 연결됨"]);
    let answer = "";
    sent.stdout.on("data",c => { answer += c; }); sent.stderr.on("data",c => { answer += c; });
    assert.equal((await once(sent,"close"))[0],0,answer);
    await until(() => text.includes("got:다시 연결됨"),"message after the server change");
    await until(() => text.includes("\x07"),"bell after the server change");
    assert.equal((await closed)[0],0);
    const {projects} = await server.api("projectList");
    await until(async () => (await server.api("sessionList",{project:projects[0].id})).sessions[0].state === "exited","closed session");

    const {coordinator} = await import(pathToFileURL(join(dist,"agent/adapters/server.js")).href);
    const {createHash} = await import("node:crypto");
    const earlier = coordinator(() => () => {});
    earlier.server.listen(0,"127.0.0.1"); await once(earlier.server,"listening");
    try {
        const file = join(home,".ccc/run/agents",createHash("sha256").update(old).digest("hex").slice(0,24) + ".json");
        const descriptor = JSON.stringify({port:earlier.server.address().port,admin:earlier.admin,pid:process.pid,project:old});
        writeFileSync(file,descriptor,{mode:0o600});
        const {id:project} = await server.api("projectOpen",{path:old});
        assert.equal(readFileSync(file,"utf8"),descriptor);
        const start = runtime => server.post("/api","sessionStart",{project,environment:"local",runtime,client:randomUUID(),cols:80,rows:24,requestId:randomUUID()});
        assert.equal((await start("codex")).value.code,"older-server");
        assert.equal((await start("shell")).status,200);
        await server.end("SIGTERM");
        assert.equal(readFileSync(file,"utf8"),descriptor);
    } finally { earlier.shutdown(); }
});

const folders = () => sandbox("folders: links, moves, replacement, escape and older state",async ({home,folder,serve}) => {
    const root = folder("repo/app"), extra = folder("other/lib"), elsewhere = folder("elsewhere/app");
    execFileSync("git",["init","-q",root]); execFileSync("git",["init","-q",extra]);
    writeFileSync(join(extra,"only-in-lib.txt"),"x");
    symlinkSync(elsewhere,join(root,"escape"));
    symlinkSync(root,join(home,"alias"));
    // State of an earlier version whose server is gone. Its PID now belongs to this test.
    mkdirSync(join(home,".ccc/run/agents"),{recursive:true,mode:0o700}); chmodSync(join(home,".ccc/run"),0o700);
    writeFileSync(join(home,".ccc/run/agents/" + "a".repeat(24) + ".json"),JSON.stringify({port:1,admin:"0".repeat(64),pid:process.pid,project:elsewhere}),{mode:0o600});
    const server = await serve(join(home,"alias"));
    const projects = async archived => (await server.api("projectList",{archived})).projects;
    assert.deepEqual((await projects()).map(p => p.checkouts[0].path).sort(),[elsewhere,root]);
    const {id:project,checkouts:[main]} = (await projects()).find(p => p.checkouts[0].path === root);
    const code = async (action,params) => (await server.post("/api",action,params)).value.code;
    const connected = await server.api("checkoutConnect",{project,path:extra});
    const second = connected.checkouts.find(c => c.path === extra);
    assert.equal(await code("checkoutConnect",{project,path:elsewhere}),"folder-taken");
    assert.deepEqual((await server.api("gitStatus",{project,checkout:second.id})).changes.map(c => c.path),["only-in-lib.txt"]);
    const start = {project,environment:"local",runtime:"shell",client:randomUUID(),cols:80,rows:24};
    const fail = params => code("sessionStart",{...start,requestId:randomUUID(),...params});
    assert.equal(await fail({folder:"escape"}),"folder-outside");
    assert.equal(await fail({folder:"../../elsewhere"}),"folder-outside");
    assert.equal(await fail({cwd:"/"}),"bad-request");
    assert.equal(await fail({checkout:randomUUID()}),"unknown-checkout");
    assert.equal(await fail({runtime:"claude"}),"runtime-missing");
    execFileSync("mv",[root,join(home,"repo/moved")]);
    assert.equal(await fail({}),"folder-missing");
    mkdirSync(root);
    assert.equal(await fail({}),"folder-replaced");
    const back = await server.api("projectOpen",{path:join(home,"repo/moved")});
    assert.equal(back.id,project,"a moved folder keeps its project");
    assert.deepEqual([back.checkouts[0].id,back.checkouts[0].state],[main.id,"ready"]);
    const opened = await server.api("sessionStart",{...start,requestId:randomUUID(),checkout:second.id});
    assert.equal(opened.cwd,extra);
    assert.equal(await code("checkoutDisconnect",{project,checkout:second.id}),"in-use");
    await server.api("sessionStop",{project,id:opened.id,client:start.client});
    assert.equal((await server.api("checkoutDisconnect",{project,checkout:second.id})).checkouts.length,1);
    assert(existsSync(join(extra,"only-in-lib.txt")));
});

/** A labelled container made only for this run. Never an existing one. */
const docker = () => sandbox("shell in a prepared container",async ({home,env,folder,serve}) => {
    Object.assign(process.env,trialHome(home));
    const load = name => import(pathToFileURL(join(dist,name)).href);
    const {getContainerName} = await load("docker.js"), {getProjectId} = await load("utils.js");
    const mounts = await load("container/adapters/container-mount-observations.js");
    const root = folder("box/app");
    writeFileSync(join(root,"marker"),"체크");
    // The sandbox HOME has no docker context. Name the socket of the real one.
    symlinkSync(execFileSync("/usr/bin/which",["docker"],{encoding:"utf8"}).trim(),join(home,"bin/docker"));
    env.DOCKER_HOST = "unix://" + ["/var/run/docker.sock",join(process.env.CCC_REAL_HOME,".docker/run/docker.sock")].find(existsSync);
    const run = (...args) => execFileSync("docker",args,{encoding:"utf8",timeout:30000,env:{...process.env,DOCKER_HOST:env.DOCKER_HOST}}).trim();
    let server = await serve(root);
    const project = (await server.api("projectList")).projects[0].id;
    const client = randomUUID(), start = () => ({project,environment:"docker",runtime:"shell",client,cols:80,rows:24,requestId:randomUUID()});
    assert.equal((await server.post("/api","sessionStart",start())).value.code,"environment-not-ready");
    const name = getContainerName(root), guest = "/project/" + getProjectId(root);
    const label = mounts.bindMountSourceIdentityDigest(mounts.captureBindMountSourceIdentity(root));
    const id = run("run","-d","--rm","--pull=never","--network","none","--name",name,"--label","ccc.managed=true","--label","ccc.project.path=" + root,
        "--label",mounts.PROJECT_MOUNT_IDENTITY_LABEL + "=" + label,"--mount","type=bind,source=" + root + ",target=" + guest,"--entrypoint","sleep","ccc:latest","120");
    try {
        const session = await server.api("sessionStart",start());
        const target = {project,id:session.id,client};
        await server.api("sessionInput",{...target,data:"cat marker; pwd; ls /var/run/docker.sock; (trap '' HUP; sleep 97) & echo up-$((1+1))\r"});
        const {output,cursor} = await read(server,target,"up-2");
        assert(output.includes("체크") && output.includes(guest) && /No such file/.test(output),output);
        assert(run("top",id).includes("sleep 97"));
        await server.end("SIGTERM");
        server = await serve(root);
        await server.api("sessionInput",{...target,data:"echo again-$((2+2))\r"});
        await read(server,target,"again-4",cursor);
        await server.api("sessionStop",target);
        await until(() => !run("top",id).includes("sleep 97"),"processes in the container end");
        assert.equal(run("inspect","-f","{{.State.Running}}",id),"true");
    } finally { run("rm","-f",id); }
});

const chosen = process.argv.includes("--docker") ? [docker] : [replacement,delegation,terminal,folders];
process.env.CCC_REAL_HOME ??= process.env.HOME;
const results = await Promise.allSettled(chosen.map(run => run()));
for (const result of results) if (result.status === "rejected") {
    console.error("FAIL",String(result.reason.stack).replace(/\/[a-f0-9]{48}/g,"/[key]"));
    process.exitCode = 1;
}
