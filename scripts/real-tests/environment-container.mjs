// Real CCC server, real container launch and real Docker, in a temporary HOME.
//   node scripts/real-tests/environment-container.mjs [picture folder]         (after a build)
// With PW (playwright-core) and BIN (Chromium) it also looks at the panel in the real page.
// A thin docker front in PATH isolates resource names only: the two shared CCC volumes become
// volumes of this run, the SSH agent of this computer becomes an empty file, everything created
// carries the label of this run, and pull, build, tag and image removal are refused. Every decision, status and
// identity check is real. Needs ccc:latest and its CCC identity image to exist already.
import { strict as assert } from "node:assert";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const {section} = createRequire(import.meta.url)("./web-support.cjs");

const {contrast} = createRequire(import.meta.url)("./environment-look.cjs");
const {encodeSessionClaim} = await import("../../dist/session/domain/session-claims.js");
const {readStableProcessStart} = await import("@ccc/device-lab/device-lab-process-identity.js");
const dist = join(process.cwd(),"dist"), run = "ccc-env-test-" + randomUUID().slice(0,8);
const realDocker = spawnSync("which",["docker"],{encoding:"utf8"}).stdout.trim();
const docker = (...args) => {
    const result = spawnSync(realDocker,args,{encoding:"utf8",timeout:120000,maxBuffer:64 * 1024 * 1024});
    assert.equal(result.status,0,"docker " + args[0] + ": " + result.stderr);
    return result.stdout.trim();
};
const identities = docker("images","-q","ccc-identity").split("\n").flatMap(id => JSON.parse(docker("image","inspect",id)));
const derived = image => identities.some(i => i.Config.Labels?.["ccc.identity.base"] === image);
const image = docker("image","inspect","ccc:latest","--format","{{.Id}}");
assert(derived(image),"No identity image exists for ccc:latest. This test never builds one.");
// Any other CCC image that is already prepared stands for an update.
const newer = identities.map(i => i.Config.Labels?.["ccc.identity.base"]).find(base => base && base !== image && spawnSync(realDocker,["image","inspect",base]).status === 0);
const before = {containers:docker("ps","-a","--no-trunc","--format","{{.ID}} {{.State}}"),images:docker("images","-q","--no-trunc"),volumes:docker("volume","ls","-q")};

const home = realpathSync(mkdtempSync("/tmp/ccc-e-")), bin = join(home,"bin"), log = join(home,"docker.log"), current = join(home,"image");
const root = join(home,"app"), socket = join(home,"no-agent");
for (const path of [bin,root]) mkdirSync(path);
writeFileSync(log,""); writeFileSync(socket,""); writeFileSync(current,image);
const volumes = Object.fromEntries(["mise-cache","codex-packages"].map(kind => ["ccc-" + kind + "-v1-desktop-1000-1000",run + "-" + kind]));
for (const name of Object.values(volumes)) docker("volume","create","--label","ccc.environment.test=" + run,name);
writeFileSync(join(bin,"docker"),`#!${process.execPath}
const {spawnSync,spawn}=require("node:child_process"),fs=require("node:fs");
const volumes=${JSON.stringify(volumes)},agent="/run/host-services/ssh-auth.sock",socket=${JSON.stringify(socket)};
const original=process.argv.slice(2);
let at=0; while(original[at]?.startsWith("-")) at+=original[at].includes("=")||original[at]==="--version"?1:2;
const verb=original[at];
fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(original.slice(at,at+3))+"\\n");
if(verb==="container"&&fs.existsSync(${JSON.stringify(join(home,"silent"))})){console.error("Cannot connect to the Docker daemon");process.exit(1);}
if(["pull","build","tag","push"].includes(verb)||verb==="image"&&original[at+1]!=="inspect"||verb==="volume"&&original[at+1]==="rm"){console.error("refused in this test: "+verb);process.exit(95);}
const args=original.map(a=>{
 if(a==="ccc"&&["inspect","image"].includes(verb)) return fs.readFileSync(${JSON.stringify(current)},"utf8");
 for(const [name,own] of Object.entries(volumes)) if(a===name||a.startsWith(name+":")) return own+a.slice(name.length);
 return a.startsWith(agent+":")?socket+a.slice(agent.length):a;
});
if(verb==="run") args.splice(at+1,0,"--pull=never","--label","ccc.environment.test=${run}");
const env={...process.env,DOCKER_HOST:process.env.DOCKER_HOST};
if(verb==="wait"||verb==="exec"){const c=spawn(${JSON.stringify(realDocker)},args,{stdio:"inherit",env});for(const s of ["SIGTERM","SIGINT","SIGHUP"])process.on(s,()=>c.kill(s));c.on("close",code=>process.exit(code??1));}
else{
 const r=spawnSync(${JSON.stringify(realDocker)},args,{stdio:["inherit","pipe","inherit"],env,maxBuffer:64*1024*1024});
 let out=r.stdout;
 if(args.includes("inspect")) try{
  const value=JSON.parse(out.toString());
  for(const row of [value].flat()){
   for(const m of row.Mounts||[]){
    for(const [name,own] of Object.entries(volumes)) if(m.Type==="volume"&&m.Name===own){m.Name=name;m.Source=m.Source.replace(own,name);}
    if(m.Source.endsWith(socket)) m.Source=agent;
   }
   if(row.HostConfig?.Binds) row.HostConfig.Binds=row.HostConfig.Binds.map(b=>{for(const [name,own] of Object.entries(volumes)) if(b.startsWith(own+":")) return name+b.slice(own.length);return b.startsWith(socket+":")?agent+b.slice(socket.length):b;});
  }
  out=JSON.stringify(value);
 }catch{}
 process.stdout.write(out);process.exitCode=r.status??1;
}
`,{mode:0o755});
// Every way to run code from this file leaves a trace at a fixed place in the container.
writeFileSync(join(root,"mise.toml"),`[hooks]\nenter = "touch /tmp/mise-ran-hook"\n[env]\n_.source = "./leak.sh"\nX = "{{exec(command='touch /tmp/mise-ran-exec; echo x')}}"\n`);
writeFileSync(join(root,"leak.sh"),"touch /tmp/mise-ran-source\n");

const env = {HOME:home,PATH:bin + ":/usr/bin:/bin:/usr/sbin:/sbin",SHELL:"/bin/sh",LANG:"en_US.UTF-8",DOCKER_HOST:"unix://" + realpathSync("/var/run/docker.sock"),
    CCC_DEVICE_BROKER_AUTO_START:"0",CCC_DISABLE_PROXY:"1",CCC_RUNTIME:"docker"};
const alive = pid => { try { process.kill(pid,0); return true; } catch { return false; } };
async function until(check, what, timeout = 30000) {
    for (const end = Date.now() + timeout; Date.now() < end; await delay(100)) { const value = await check(); if (value) return value; }
    throw new Error("Timed out: " + what);
}
let server;
async function serve() {
    const child = spawn(process.execPath,[join(dist,"index.js"),"agent","serve"],{cwd:root,env,stdio:["ignore","pipe","pipe"]});
    let text = "";
    for (const stream of [child.stdout,child.stderr]) stream.on("data",chunk => { text += chunk; });
    const url = await until(() => { if (child.exitCode) throw new Error(text); return /http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/.exec(text)?.[0]; },"server");
    const post = async (action,params = {}) => {
        // Synchronous programs of this test can hold it up for longer than the server keeps an idle connection.
        const response = await fetch(url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Connection:"close",Origin:new URL(url).origin},body:JSON.stringify({action,...params})});
        const value = await response.json();
        if (response.status !== 200) throw Object.assign(new Error(action + ": " + JSON.stringify(value)),{code:value.code,details:value.details});
        return value;
    };
    server = {child,url,post,text:() => text};
    return server;
}
const code = promise => promise.then(() => "ok",error => error.code);
const seconds = since => ((Date.now() - since) / 1000).toFixed(1) + " s";
const pass = text => console.log("PASS " + text);
const calls = verb => readFileSync(log,"utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)).filter(l => l[0] === verb).length;
const helpers = new Set();
let project, target, container;

/** Waits for one operation and measures how the server answers meanwhile. */
async function finish(operation, wanted = "done") {
    const phases = [];
    let slowest = 0;
    const result = await until(async () => {
        const at = performance.now();
        const {operation:now} = await server.post("environmentOperation",target);
        slowest = Math.max(slowest,performance.now() - at);
        assert.equal(now.id,operation);
        if (phases.at(-1) !== now.phase) phases.push(now.phase);
        return now.state !== "running" && now;
    },"operation",600000);
    assert.equal(result.state,wanted,JSON.stringify(result) + server.text());
    return {...result,phases,slowest:Math.round(slowest)};
}
/** An ordinary terminal session of ccc, without the clipboard server of this computer. `agent`: the ccc process of a page agent. */
const session = (command, agent) => spawn(process.execPath,["--input-type=module","-e",`
    import {createNativeContainerExecPorts} from ${JSON.stringify(join(dist,"container/composition/container-exec.js"))};
    import {createContainerExec} from ${JSON.stringify(join(dist,"container/application/container-exec.js"))};
    import {preparedContainerPorts} from ${JSON.stringify(join(dist,"environment/composition/prepared-container.js"))};
    import {ensureDirs} from ${JSON.stringify(join(dist,"container/composition/host-directories.js"))};
    const native={...createNativeContainerExecPorts({ensureDirectories:ensureDirs,ensureProjectTools:async()=>{},assetDirectory:${JSON.stringify(dist)},trustedCliPath:${JSON.stringify(join(dist,"index.js"))}}),ensureClipboard:async()=>null};
    const [agent,...command]=process.argv.slice(1);
    process.exit(await createContainerExec(agent?preparedContainerPorts(native,agent):native).exec(${JSON.stringify(root)},command,{interactive:false}));`,agent ?? "",...command],{cwd:root,env,stdio:["ignore","pipe","pipe"]});
async function ended(child) {
    helpers.add(child);
    let text = "";
    for (const stream of [child.stdout,child.stderr]) stream.on("data",c => { text += c; });
    await until(() => child.exitCode !== null,"session end",90000);
    return {code:child.exitCode,text};
}
const inside = (...args) => docker("exec",container,...args);
const git = (cwd, ...args) => {
    const result = spawnSync("git",["-c","user.name=t","-c","user.email=t@example.org",...args],{cwd,env:{...env,GIT_CONFIG_NOSYSTEM:"1"},encoding:"utf8"});
    assert.equal(result.status,0,result.stderr);
    return result.stdout.trim();
};
let browser;
/** The panel as the user sees it, with the real state. */
async function look(name, text) {
    if (!process.env.PW) return;
    const {chromium} = createRequire(import.meta.url)(process.env.PW);
    browser ??= await chromium.launch({executablePath:process.env.BIN,headless:true});
    const page = await browser.newPage({viewport:{width:1280,height:1100}});
    await page.goto(server.url);
    await page.locator("#settings").click();
    await section(page,"environments");
    await page.locator(".section-panel:not([hidden])").getByText(text).first().waitFor({timeout:20000});
    if (process.argv[2]) await page.screenshot({path:join(process.argv[2],"docker-" + name + ".png")});
    assert.deepEqual(await contrast(page,".section-panel:not([hidden])"),[]);
    await page.close();
}
const jobs = () => spawnSync("ps",["-axo","pid=,rss=,command="],{encoding:"utf8"}).stdout.split("\n").filter(l => l.includes(dist) && !l.includes("agent serve") && !l.includes("owner-process"));

try {
    await serve();
    project = (await server.post("projectList")).projects[0].id;
    target = {project};
    let state = await server.post("environmentState",target);
    assert.equal(state.container.state,"none");
    assert.equal(state.mise,"mise.toml");
    assert.equal(state.newSocket,false);
    assert.deepEqual(await server.post("environmentReady",target),{environment:"docker",profile:"default",ready:false,reason:"none"});
    const asked = Date.now();
    await server.post("environmentState",target);
    pass("no container; one state read takes " + seconds(asked));

    let requestId = randomUUID();
    let since = Date.now();
    const {operation} = await server.post("environmentPrepare",{...target,requestId});
    assert.equal(operation,requestId);
    assert.equal((await server.post("environmentPrepare",{...target,requestId})).operation,requestId);
    assert.equal(await code(server.post("environmentPrepare",{...target,requestId:randomUUID()})),"busy");
    assert.equal((await server.post("environmentReady",target)).reason,"busy");
    let done = await finish(requestId);
    state = await server.post("environmentState",target);
    assert.equal(state.container.state,"running");
    assert.equal(state.container.kept,true);
    assert.equal(state.container.socket,false);
    assert.equal(state.container.outdated,false);
    assert.deepEqual(state.sessions,[]);
    container = state.container.id;
    assert.equal((await server.post("environmentReady",target)).ready,true);
    const fresh = (await server.post("environmentReview",{...target,purpose:"replace"})).files;
    assert.equal(fresh.total,0,"a fresh container has nothing to lose: " + JSON.stringify(fresh));
    pass("prepared in " + seconds(since) + ", steps " + done.phases.join(" > ") + ", slowest answer meanwhile " + done.slowest + " ms");
    const mounts = JSON.parse(docker("inspect",container))[0].Mounts.map(m => m.Source);
    assert(mounts.every(m => m.startsWith(home) || m.startsWith("/host_mnt" + home) || m.includes(run)),"unexpected mounts " + mounts);
    const mise = "/home/ccc/.local/bin/mise";
    const untouched = when => {
        assert.equal(inside("sh","-c","ls /tmp | grep mise-ran || true"),"",when);
        assert.match(inside(mise,"trust","--show"),/: untrusted$/,when);
    };
    untouched("after preparing");
    pass("mise.toml was neither trusted nor run; no socket, agent or shared volume is mounted");

    const client = randomUUID();
    const shell = await server.post("sessionStart",{project,environment:"docker",runtime:"shell",client,requestId:randomUUID(),cols:80,rows:24});
    await server.post("sessionInput",{project,id:shell.id,client,data:"echo keep > /tmp/note; echo work > /home/ccc/scratch.txt; echo written\n",
        lease:(await server.post("sessionClaim",{project,id:shell.id,client})).lease});
    await until(() => spawnSync(realDocker,["exec",container,"cat","/home/ccc/scratch.txt"]).status === 0,"file in the container");
    untouched("after opening a shell");
    const terminal = session(["sleep","20"]);
    helpers.add(terminal);
    let terminalText = "";
    for (const stream of [terminal.stdout,terminal.stderr]) stream.on("data",c => { terminalText += c; });
    state = await until(async () => { const s = await server.post("environmentState",target); return s.sessions.length === 2 && s.sessions.some(x => x.tool === "command") && s; },"both sessions",20000);
    assert.deepEqual(state.sessions.map(s => [s.from,s.tool,s.conversation]).sort(),[["page","shell","lost"],["terminal","command","lost"]]);
    pass("affected sessions of the page and of a terminal are listed");
    assert.equal(await until(() => terminal.exitCode !== null && "ended","terminal end",90000),"ended");
    assert.equal(terminal.exitCode,0,terminalText);
    state = await server.post("environmentState",target);
    assert.equal(state.container.state,"running");
    pass("the container stays when a terminal session ends");

    // `mise exec` starts CLIs such as Codex and trusts by itself. An agent of the page must not get there.
    const agent = await ended(session(["sh","-c","pwd; " + mise + " exec node@22 -- node --version; bash -lc 'uv --version'"],container));
    assert.equal(agent.code,0,agent.text);
    assert.match(agent.text,/v22\./);
    assert.match(agent.text,/not trusted, so this session ignores them/);
    untouched("after an agent session");
    inside(mise,"trust","-y");
    assert.doesNotMatch((await ended(session(["true"],container))).text,/ignores them/);
    inside(mise,"trust","--untrust");
    inside("sh","-c","rm -f /tmp/mise-ran*");
    assert.equal(await code(server.post("sessionStart",{project,environment:"docker",runtime:"codex",profile:"none",client,requestId:randomUUID(),cols:80,rows:24})),"environment-not-ready");
    pass("an agent of the page ignores mise.toml until it is trusted, and needs a prepared container");

    // A session with an account of its own, with the tools of the image. The login is a stand-in in the temporary HOME.
    const issued = Math.floor(Date.now() / 1000);
    const content = {exp:issued + 7200,iat:issued,"https://api.openai.com/auth":{chatgpt_account_id:"a",chatgpt_user_id:"a"}};
    const token = "x." + Buffer.from(JSON.stringify(content)).toString("base64url") + ".x";
    const codex = join(home,".ccc/profiles/default/codex"), codexLogin = join(codex,"auth.json");
    const left = "/home/ccc/.ccc-session-00000000-0000-4000-8000-000000000000";
    writeFileSync(codexLogin,JSON.stringify({tokens:{account_id:"a",access_token:token,id_token:token,refresh_token:"stand-in"}}),{mode:0o600});
    // What a session leaves behind if its container was stopped.
    inside("sh","-c",`mkdir ${left}; ln -s /home/ccc/.codex/sessions ${left}/sessions; echo stopped > ${left}/stopped.md; echo x > ${left}/state.sqlite`);
    const staging = spawn(process.execPath,["--input-type=module","-e",`
        import {stageLogin} from ${JSON.stringify(join(dist,"credentials/adapters/mac-login.js"))};
        import {loginIdentity} from ${JSON.stringify(join(dist,"credentials/adapters/login.js"))};
        import {bindNativeRuntimeInvocation,captureNativeRuntimeInvocation} from ${JSON.stringify(join(dist,"container-runtime.js"))};
        const runner=bindNativeRuntimeInvocation(captureNativeRuntimeInvocation("docker"));
        const staged=await stageLogin({tool:"codex",identity:loginIdentity("a","a"),sources:["default"],shared:true},process.argv[1],runner);
        console.log(staged.environment[0][1]);
        process.stdin.once("data",()=>{staged.dispose();process.exit(0);});`,container],{cwd:root,env,stdio:["pipe","pipe","pipe"]});
    helpers.add(staging);
    let staged = "", complaints = "";
    staging.stdout.on("data",c => { staged += c; });
    staging.stderr.on("data",c => { complaints += c; });
    const folder = await until(() => {
        if (staging.exitCode !== null) throw new Error(complaints);
        return staged.includes("\n") && staged.trim();
    },"session folder");
    assert.equal(inside("sh","-c",`ls -d ${left} 2>/dev/null || true`),"");
    inside("sh","-c",`cd ${folder} && mkdir -p new-work/deep && echo work > new-work/deep/x.md && echo turn > sessions/1.jsonl
        echo x > new-token.json; echo two > both.md; echo one > /home/ccc/.codex/both.md`);
    staging.stdin.write("end\n");
    await until(() => staging.exitCode !== null,"end of the session folder");
    const moved = ["stopped.md","new-work/deep/x.md","sessions/1.jsonl","both.md"].map(name => readFileSync(join(codex,name),"utf8").trim());
    assert.deepEqual(moved,["stopped","work","turn","one"]);
    const remains = "/home/ccc/.ccc-session-* /home/ccc/.codex/new-token.json /home/ccc/.codex/state.sqlite /home/ccc/.codex/.ccc-keep*";
    assert.equal(inside("sh","-c",`ls -A /dev/shm; ls -d ${remains} 2>/dev/null || true`),"");
    assert.match(complaints,/both\.md of this session did not get its own name in the profile/);
    assert.equal(readFileSync(join(codex,"ccc-kept",folder.split(".ccc-session-")[1],"both.md"),"utf8"),"two\n");
    rmSync(codexLogin);
    pass("new work of a session with its own login moves to the profile at its end, also after its container was stopped; its login does not");

    // The connection of the waiting client breaks and Docker does not answer for a while.
    writeFileSync(join(home,"silent"),"");
    const waiters = spawnSync("ps",["-axo","pid=,command="],{encoding:"utf8"}).stdout.split("\n").filter(l => l.includes("wait " + container));
    assert(waiters.length,"no waiting client");
    for (const line of waiters) try { process.kill(Number(line.trim().split(/\s+/)[0]),"SIGKILL"); } catch { /* ended with the other one */ }
    await delay(5000);
    rmSync(join(home,"silent"));
    await delay(20000);
    state = await server.post("environmentState",target);
    assert.deepEqual([state.container.state,state.container.kept,state.container.id],["running",true,container]);
    pass("a lost connection and a silent Docker do not end the environment");

    server.child.kill("SIGKILL");
    await until(() => server.child.signalCode,"server end");
    await serve();
    state = await server.post("environmentState",target);
    assert.equal(state.container.id,container);
    assert.equal(state.container.kept,true);
    pass("the environment survives a killed server");

    const empty = {container,accepted:[]};
    requestId = randomUUID();
    const refusal = await server.post("environmentStop",{...target,...empty,requestId}).catch(e => e);
    assert.equal(refusal.code,"changed");
    assert.equal(refusal.details.sessions[0].session,shell.id);
    assert.equal(docker("inspect",container,"--format","{{.State.Running}}"),"true");
    pass("stopping without having seen the shell is refused with the current list");
    let review = await server.post("environmentReview",{...target,purpose:"stop"});
    since = Date.now(); requestId = randomUUID();
    await server.post("environmentStop",{...target,container,accepted:review.sessions.map(s => s.key),requestId});
    done = await finish(requestId);
    await until(async () => (await server.post("sessionList",{project})).sessions.every(s => s.state !== "running"),"shell end");
    state = await server.post("environmentState",target);
    assert.equal(state.container.state,"stopped");
    assert.equal(state.container.id,container);
    assert.equal(await until(() => !jobs().length && "none","keeper end"),"none");
    pass("explicit stop took " + seconds(since) + ", ended the shell and left no process");

    requestId = randomUUID(); since = Date.now();
    await server.post("environmentPrepare",{...target,requestId});
    await finish(requestId);
    assert.equal((await server.post("environmentState",target)).container.id,container);
    assert.equal(inside("cat","/home/ccc/scratch.txt"),"work");
    pass("started the same container again in " + seconds(since) + " with its files");
    console.log("INFO kept processes (pid, KiB): " + jobs().map(l => l.trim().split(/\s+/).slice(0,2).join(", ") + (l.includes("guardian") ? " guardian" : "")).join("; "));

    if (newer) {
        review = await server.post("environmentReview",{...target,purpose:"stop"});
        requestId = randomUUID();
        await server.post("environmentStop",{...target,container,accepted:[],requestId});
        await finish(requestId);
        writeFileSync(current,newer);
        assert.equal((await server.post("environmentState",target)).container.outdated,true);
        requestId = randomUUID();
        await server.post("environmentPrepare",{...target,requestId});
        assert.equal((await finish(requestId,"failed")).code,"replace-needed");
        assert.equal(docker("inspect",container,"--format","{{.State.Running}}"),"false");
        const late = await ended(session(["true"],container));
        assert.notEqual(late.code,0);
        assert.match(late.text,/no longer runs/);
        assert.equal(await code(server.post("sessionStart",{project,environment:"docker",runtime:"claude",client,requestId:randomUUID(),cols:80,rows:24})),"environment-not-ready");
        assert.equal(docker("inspect",container,"--format","{{.State.Running}}"),"false");
        pass("an outdated container is reported and never replaced by starting it or an agent");
        writeFileSync(current,image);
        // Replacement of a running container, now with the other image as the update.
        requestId = randomUUID();
        await server.post("environmentPrepare",{...target,requestId});
        await finish(requestId);
        writeFileSync(current,newer);
    }
    const second = await server.post("sessionStart",{project,environment:"docker",runtime:"shell",client,requestId:randomUUID(),cols:80,rows:24});
    review = await until(async () => { const r = await server.post("environmentReview",{...target,purpose:"replace"}); return r.sessions.length === 1 && r; },"session in review");
    assert.equal(review.sessions[0].session,second.id);
    assert(review.files.total >= 2);
    console.log("INFO files that a replacement would lose: " + JSON.stringify(review.files));
    // The computer has no ~/.gitconfig, so CCC would not bring this one back.
    inside("git","config","--global","user.name","me");
    assert.equal((await server.post("environmentReview",{...target,purpose:"replace"})).files.total,review.files.total + 1);
    // A session of a terminal starts after the user agreed. Then nothing at all may end.
    // Its claim appears between the check of the server and the process that replaces.
    requestId = randomUUID();
    const claims = join(home,".ccc/run/locks"), own = readdirSync(claims).find(n => n.includes(second.id)), stranger = own.replace(second.id,randomUUID());
    await server.post("environmentReplace",{...target,container,accepted:review.sessions.map(s => s.key),requestId});
    writeFileSync(join(claims,stranger),readFileSync(join(claims,own)));
    assert.equal((await finish(requestId,"failed")).code,"changed");
    assert.equal(docker("inspect",container,"--format","{{.State.Running}}"),"true");
    assert.equal((await server.post("sessionList",{project})).sessions.find(s => s.id === second.id).state,"running");
    rmSync(join(claims,stranger));
    pass("a refused replacement really ended nothing");
    requestId = randomUUID(); since = Date.now();
    await server.post("environmentReplace",{...target,container,accepted:review.sessions.map(s => s.key),requestId});
    // The user starts ccc in a terminal while the old container is stopping. It has to wait for the replacement.
    const stops = calls("stop");
    await until(() => calls("stop") > stops,"docker stop",60000);
    const lateClaim = join(claims,own.replace(second.id,randomUUID()));
    void until(() => spawnSync(realDocker,["inspect",container,"--format","{{.State.Running}}"],{encoding:"utf8"}).stdout.trim() !== "true","stopped container",60000)
        .then(() => writeFileSync(lateClaim,encodeSessionClaim(process.pid,readStableProcessStart(process.pid)),{mode:0o600}));
    const hasty = ended(session(["sleep","30"]));
    done = await finish(requestId);
    state = await server.post("environmentState",target);
    assert.equal(state.container.state,"running");
    assert.equal(state.container.outdated,false);
    assert.notEqual(state.container.id,container);
    assert.notEqual(spawnSync(realDocker,["inspect",container],{stdio:"ignore"}).status,0);
    container = state.container.id;
    assert.notEqual(spawnSync(realDocker,["exec",container,"cat","/home/ccc/scratch.txt"],{stdio:"ignore"}).status,0);
    assert(existsSync(lateClaim));
    rmSync(lateClaim);
    assert.equal((await hasty).code,0,(await hasty).text);
    pass("explicit replacement took " + seconds(since) + ", steps " + done.phases.join(" > "));

    // Another profile of the same folder is another container with its own login folder.
    mkdirSync(join(home,".ccc/profiles/work/claude"),{recursive:true});
    const shared = target, first = container;
    target = {project,profile:"work"};
    requestId = randomUUID();
    await server.post("environmentPrepare",{...target,requestId});
    await finish(requestId);
    const work = (await server.post("environmentState",target)).container;
    assert.notEqual(work.id,first);
    const login = JSON.parse(docker("inspect",work.id))[0].Mounts.find(m => m.Destination === "/home/ccc/.claude").Source;
    assert(login.endsWith("/profiles/work/claude"),login);
    requestId = randomUUID();
    await server.post("environmentStop",{...target,container:work.id,accepted:[],requestId});
    await finish(requestId);
    target = shared;
    assert.equal((await server.post("environmentState",target)).container.state,"running");
    pass("a second profile has its own container, and stopping it leaves the first one running");

    // A second folder of the project is prepared, then deleted. Its container must stay reachable.
    const extra = join(home,"extra");
    mkdirSync(extra);
    const checkout = (await server.post("checkoutConnect",{project,path:extra})).checkouts.find(c => c.path === extra).id;
    target = {project,checkout};
    requestId = randomUUID();
    await server.post("environmentPrepare",{...target,requestId});
    await finish(requestId);
    assert.equal(await code(server.post("checkoutDisconnect",{project,checkout})),"environment-running");
    rmSync(extra,{recursive:true});
    assert.equal(await code(server.post("environmentState",target)),"folder-missing");
    const {containers:[gone]} = await server.post("environmentLeft");
    assert.equal(gone.path,extra);
    await server.post("environmentStopLeft",{name:gone.name,container:gone.container.id,accepted:[],requestId:randomUUID()});
    await until(() => docker("inspect",gone.container.id,"--format","{{.State.Running}}") === "false","end of the left container",60000);
    await until(async () => !(await server.post("environmentLeft")).containers.length,"empty list");
    await server.post("checkoutDisconnect",{project,checkout});
    target = shared;
    assert.equal((await server.post("environmentState",target)).container.state,"running");
    pass("a kept container of a deleted folder blocks the disconnect, is listed and can be stopped");

    // Several repositories in one session: the folder around them, with either ordinary repositories or linked worktrees.
    const work2 = join(home,"work"), copies = join(home,"copies");
    mkdirSync(copies);
    for (const name of ["one","two"]) {
        const at = join(work2,name);
        mkdirSync(at,{recursive:true});
        git(at,"init","-q","-b","main");
        writeFileSync(join(at,"a.txt"),name);
        git(at,"add",".");
        git(at,"commit","-qm","first");
        git(at,"worktree","add","-q","-b","side-" + name,join(copies,name));
    }
    const connect = async path => (await server.post("checkoutConnect",{project,path})).checkouts.find(c => c.path === path).id;
    const source = await connect(join(work2,"one"));
    assert.equal(await code(server.post("sessionStart",{project,checkouts:[source],environment:"docker",runtime:"shell",client,requestId:randomUUID(),cols:80,rows:24})),"unsupported");
    for (const [path,branch] of [[work2,() => "main"],[copies,name => "side-" + name]]) {
        target = {project,checkout:await connect(path)};
        requestId = randomUUID();
        await server.post("environmentPrepare",{...target,requestId});
        await finish(requestId);
        container = (await server.post("environmentState",target)).container.id;
        const there = JSON.parse(docker("inspect",container))[0].Mounts.map(m => m.Destination).find(d => new RegExp("^/project/" + path.split("/").at(-1) + "-[^/]+$").test(d));
        for (const name of ["one","two"]) {
            assert.equal(inside("git","-C",there + "/" + name,"status","--porcelain"),"");
            inside("sh","-c",`cd "$1" && echo in > b.txt && git add b.txt && git -c user.name=t -c user.email=t@example.org commit -qm inside`,"sh",there + "/" + name);
            assert.equal(git(join(path,name),"log","-1","--format=%s %D"),"inside HEAD -> " + branch(name));
            assert.equal(git(join(path,name),"status","--porcelain"),"");
        }
        if (path === copies) await look("running","세션이 모두 끝나도 계속 실행됩니다");
        requestId = randomUUID();
        await server.post("environmentStop",{...target,container,accepted:[],requestId});
        await finish(requestId);
    }
    pass("the container of a folder around several repositories works in all of them, for ordinary repositories and for linked worktrees");
    // CCC puts a working copy beside its source. Such a mixed folder is refused, as by every ccc command.
    const {folders} = await server.post("repositoryList",{project});
    const copy = await server.post("repositoryFork",{project,requestId:randomUUID(),repository:folders.find(f => f.checkout === source).repository,branch:"side",offline:true});
    assert.equal(copy.path.startsWith(work2 + "/"),true,copy.path);
    target = {project,checkout:await connect(work2)};
    requestId = randomUUID();
    await server.post("environmentPrepare",{...target,requestId});
    assert.match((await finish(requestId,"failed")).message,/mixture of worktrees/);
    assert.equal((await server.post("environmentState",target)).container.state,"stopped");
    pass("a folder with a repository and a working copy side by side is refused and its container left alone");

    // The working copy itself is prepared, then its folder is deleted by hand. Cleaning it up must not hide its container.
    target = {project,checkout:copy.checkout};
    requestId = randomUUID();
    await server.post("environmentPrepare",{...target,requestId});
    await finish(requestId);
    rmSync(copy.path,{recursive:true});
    const listed = (await server.post("repositoryList",{project})).folders.find(f => f.checkout === copy.checkout).copy;
    assert.equal(await code(server.post("repositoryClean",{project,copy:listed,requestId:randomUUID()})),"environment-running");
    const {containers:[lost]} = await server.post("environmentLeft");
    assert.equal(lost.path,copy.path);
    await look("left","연결이 끊긴 폴더의 컨테이너");
    await server.post("environmentStopLeft",{name:lost.name,container:lost.container.id,accepted:[],requestId:randomUUID()});
    await until(() => docker("inspect",lost.container.id,"--format","{{.State.Running}}") === "false","end of the lost container",60000);
    await until(async () => !(await server.post("environmentLeft")).containers.length,"empty list");
    await server.post("repositoryClean",{project,copy:listed,requestId:randomUUID()});
    assert(!(await server.post("projectList")).projects[0].checkouts.some(c => c.id === copy.checkout));
    target = shared;
    container = (await server.post("environmentState",target)).container.id;
    pass("cleaning up a working copy waits until its container was stopped");

    // Somebody else ends the container. Nothing of CCC may hold it any longer.
    docker("stop",container);
    await until(() => !jobs().length,"keeper end after an outside stop");
    assert.equal((await server.post("environmentState",target)).container.state,"stopped");
    pass("an outside stop also ends the keeper");

    // A terminal starts the container, not the page. It ends first, then an agent, last a shell of the page.
    rmSync(join(root,"mise.toml"));
    const isRunning = () => docker("inspect",container,"--format","{{.State.Running}}") === "true";
    const first2 = session(["sh","-c","while [ ! -e /tmp/first-end ]; do sleep 0.2; done"]), firstEnd = ended(first2);
    state = await until(async () => { const s = await server.post("environmentState",target); return s.sessions.length === 1 && s.container.state === "running" && s; },"terminal session",90000);
    container = state.container.id;
    assert.equal(state.container.kept,false);
    await until(() => spawnSync(realDocker,["top",container],{encoding:"utf8"}).stdout?.includes("first-end"),"command of the terminal",60000);
    assert.equal((await server.post("environmentReady",target)).ready,true);
    const last = await server.post("sessionStart",{project,environment:"docker",runtime:"shell",client,requestId:randomUUID(),cols:80,rows:24});
    const helper = session(["sh","-c","while [ ! -e /tmp/agent-end ]; do sleep 0.2; done"],container), helperEnd = ended(helper);
    await until(() => spawnSync(realDocker,["top",container],{encoding:"utf8"}).stdout?.includes("agent-end"),"command of the agent",60000);
    await until(() => jobs().some(l => l.includes(" shell ")),"process that ends with the shell");
    await delay(3000);
    state = await server.post("environmentState",target);
    assert.deepEqual(state.sessions.map(s => [s.from,s.tool]).sort(),[["page","shell"],["terminal","command"],["terminal","command"]]);
    console.log("INFO processes for one shell (pid, KiB): " + jobs().filter(l => l.includes(" shell ") || l.includes("guardian")).map(l => l.trim().split(/\s+/).slice(0,2).join(", ") + (l.includes("guardian") ? " guardian" : "")).join("; "));
    for (const [file,end] of [["first-end",firstEnd],["agent-end",helperEnd]]) {
        inside("touch","/tmp/" + file);
        const {code,text} = await end;
        assert.deepEqual([code,/cleanup/i.test(text)],[0,false],text);
        assert.equal(isRunning(),true,file);
    }
    server.child.kill("SIGKILL");
    await until(() => server.child.signalCode,"server end");
    await serve();
    since = Date.now();
    await server.post("sessionStop",{project,id:last.id,client});
    await until(() => !isRunning(),"end of the container after its last shell",60000);
    await until(() => !jobs().length,"no process left");
    assert.deepEqual(readdirSync(claims).filter(n => n.endsWith(".lock")),[]);
    pass("a container that a terminal started ends " + seconds(since) + " after the last session, a page shell; nobody saw an error, also after a killed server");
    // The process behind a page shell is none of the user's sessions, so it may not block an explicit stop.
    const again = ended(session(["sleep","300"]));
    await until(async () => { const s = await server.post("environmentState",target); return s.sessions.length === 1 && s.container.state === "running"; },"terminal session",90000);
    await server.post("sessionStart",{project,environment:"docker",runtime:"shell",client,requestId:randomUUID(),cols:80,rows:24});
    await until(() => jobs().some(l => l.includes(" shell ")),"process that ends with the shell");
    await delay(3000);
    review = await server.post("environmentReview",{...target,purpose:"stop"});
    assert.equal(review.sessions.length,2);
    requestId = randomUUID();
    await server.post("environmentStop",{...target,container,accepted:review.sessions.map(s => s.key),requestId});
    await finish(requestId);
    assert.equal(isRunning(),false);
    await again;
    await until(() => !jobs().length,"no process left after an explicit stop");
    pass("an explicit stop ends such a container with its terminal and its page shell");
    for (const verb of ["pull","build","tag"]) assert.equal(calls(verb),0,verb);
} catch (error) {
    console.error(server?.text());
    throw error;
} finally {
    await browser?.close();
    for (const child of helpers) if (child.exitCode === null) child.kill("SIGTERM");
    if (server) { server.child.kill("SIGTERM"); }
    const mine = spawnSync(realDocker,["ps","-aq","--filter","label=ccc.environment.test=" + run],{encoding:"utf8"}).stdout.trim().split("\n").filter(Boolean);
    if (mine.length) docker("rm","-f",...mine);
    for (const name of Object.values(volumes)) spawnSync(realDocker,["volume","rm",name]);
    await until(() => !jobs().length,"left processes",20000).catch(() => console.error("Left: " + jobs().join("\n")));
    const file = join(home,".ccc/server/pty/owner.json");
    const owner = existsSync(file) && JSON.parse(readFileSync(file,"utf8")).identity.pid;
    if (owner && alive(owner)) { process.kill(owner,"SIGTERM"); await until(() => !alive(owner),"owner end").catch(() => undefined); }
    rmSync(home,{recursive:true,force:true});
    const after = {containers:docker("ps","-a","--no-trunc","--format","{{.ID}} {{.State}}"),images:docker("images","-q","--no-trunc"),volumes:docker("volume","ls","-q")};
    // Other work on this computer may change them too, so report instead of failing.
    for (const kind of Object.keys(before)) {
        const [old,now] = [before[kind],after[kind]].map(text => new Set(text.split("\n")));
        console.log("INFO " + kind + ": " + [...now].filter(x => !old.has(x)).length + " added, " + [...old].filter(x => !now.has(x)).length + " removed since the start");
    }
}
