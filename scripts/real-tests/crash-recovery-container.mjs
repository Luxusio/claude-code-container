// What is left after a container was killed in the middle of work: a real CCC server, a container that CCC itself prepares, and the real CLIs in it.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/crash-recovery-container.mjs     (after a build)
// Only the models are stand-ins, so no account is used. Image, volumes, home folder and containers belong to this run and are removed.
// The CLIs are copies of those that CCC keeps on this computer, which are only read. Needs ccc:latest to exist.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { dockerFront } from "./docker-front.mjs";
import * as claude from "./fixtures/claude-model.mjs";
import * as codex from "./fixtures/codex-model.mjs";

const {sandbox} = createRequire(import.meta.url)("./web-support.cjs");
const run = "ccc-talk-test-" + randomUUID().slice(0,8), label = "ccc.talk.test=" + run;
const realDocker = spawnSync("which",["docker"],{encoding:"utf8"}).stdout.trim();
const tryDocker = (...args) => spawnSync(realDocker,args,{encoding:"utf8",timeout:300_000,maxBuffer:64 * 1024 * 1024});
const docker = (...args) => { const r = tryDocker(...args); assert.equal(r.status,0,"docker " + args[0] + ": " + r.stderr); return r.stdout.trim(); };
const lines = (...args) => docker(...args).split("\n").filter(Boolean);
const identities = () => lines("images","--no-trunc","--format","{{.Repository}}:{{.Tag}}").filter(n => /^ccc-identity(-base)?:/.test(n));
const before = identities(), volumes = Object.fromEntries(["mise-cache","codex-packages"].map(kind => ["ccc-" + kind + "-v1-desktop-1000-1000",run + "-" + kind]));
const [tools,packages] = Object.keys(volumes), pass = text => console.log("PASS " + text), stands = {claude:await claude.model(),codex:await codex.model()};

try {
    await sandbox(async t => {
        const bin = join(t.home,"bin"), current = join(t.home,"image"), socket = join(t.home,"no-agent"), root = t.folder("shop"), build = t.folder("image-files");
        writeFileSync(join(build,"Dockerfile"),"FROM ccc:latest\nENV CCC_TALK_TEST=1\n");
        docker("build","-q","--label",label,"-t",run,build);
        writeFileSync(current,run); writeFileSync(socket,""); writeFileSync(join(root,"mise.toml"),"[tools]\n");
        for (const name of Object.values(volumes)) docker("volume","create","--label",label,name);
        docker("run","--rm","--user","0","--entrypoint","/bin/sh","--label",label,"-v",tools + ":/from:ro","-v",packages + ":/packages:ro","-v",volumes[tools] + ":/to","-v",volumes[packages] + ":/to-packages",run,"-c",
            `mkdir -p /to/installs /to/.claude-data/versions && cp -a /from/installs/node /to/installs/ && cp -a /from/shims /to/ && cp -a /packages/. /to-packages/ && cd /from/.claude-data/versions && cp -a "$(ls | sort -V | tail -1)" /to/.claude-data/versions/ && chown 1000:1000 /to /to/installs /to/.claude-data /to/.claude-data/versions /to-packages`);
        dockerFront(bin,{docker:realDocker,image:current,volumes,socket,label,log:join(t.home,"docker.log"),builds:true});
        const server = await t.serve(root,{DOCKER_HOST:"unix://" + realpathSync("/var/run/docker.sock"),CCC_RUNTIME:"docker"});
        const project = (await server.api("projectList")).projects[0].id;
        await server.api("environmentPrepare",{project,requestId:randomUUID()});
        const done = await t.until(async () => { const {operation} = await server.api("environmentOperation",{project}); return operation.state !== "running" && operation; },"environment",600_000);
        assert.equal(done.state,"done",JSON.stringify(done));
        const container = (await server.api("environmentState",{project})).container.id, inside = (...args) => docker("exec",container,...args);
        const folder = JSON.parse(docker("inspect",container))[0].Mounts.find(m => m.Destination.startsWith("/project/")).Destination;
        // The accounts of this run lead to the models that stand in.
        const profile = join(t.home,".ccc/profiles/default"), host = "host.docker.internal";
        const json = path => { try { return JSON.parse(readFileSync(path,"utf8")); } catch { return {}; } };
        // Written from inside: Docker Desktop shows a change of the computer late, sometimes after minutes.
        const write = (path,text) => { const r = spawnSync(realDocker,["exec","-i",container,"sh","-c",'cat > "$1"',"sh",path],{input:text,encoding:"utf8"}); assert.equal(r.status,0,r.stderr); };
        write("/home/ccc/.claude.json",JSON.stringify({...json(join(profile,"claude.json")),...claude.settled(folder),oauthAccount:{accountUuid:"stand-in",organizationUuid:"stand-in"}}));
        // CCC only looks whether it is there. Without it nobody is signed in, and CCC could not tell whose conversation this is.
        write("/home/ccc/.claude/.credentials.json","{}");
        write("/home/ccc/.claude/settings.json",JSON.stringify({skipDangerousModePermissionPrompt:true,env:{...claude.environment(stands.claude.port),ANTHROPIC_BASE_URL:"http://" + host + ":" + stands.claude.port}}));
        write("/home/ccc/.codex/config.toml",codex.settings(stands.codex.port,folder).replace("127.0.0.1",host));
        try {
            const talk = (action,id,more = {}) => server.api(action,{project,session:id,...more}), read = id => talk("talkRead",id,{wait:0});
            const say = (id,text) => talk("talkSay",id,{requestId:randomUUID(),text}), has = (r,text) => JSON.stringify(r.entries).includes(text);
            const start = (runtime,more = {}) => server.api("sessionStart",{project,environment:"docker",runtime,client:randomUUID(),requestId:randomUUID(),cols:100,rows:30,...more});
            const listens = s => t.until(async () => (await read(s.id)).listens,s.id + " listens",60_000).catch(async error => {
                const {data} = await server.api("sessionRead",{project,id:s.id,client:randomUUID(),after:0,wait:200});
                throw new Error("The terminal says:\n" + data.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g,"").slice(-2000),{cause:error});
            });
            const answered = (s,text) => t.until(async () => { const r = await read(s.id); return !r.busy && has(r,"답: " + text); },"answer to " + text,60_000);
            const list = async () => (await server.api("sessionList",{project})).sessions, waits = async s => (await read(s.id)).said.filter(x => x.text === "다음 일").map(x => x.reach);
            const first = {claude:await start("claude"),codex:await start("codex")}, all = Object.entries(first);
            for (const [,s] of all) { await listens(s); await say(s.id,"안녕"); await answered(s,"안녕"); }
            for (const [,s] of all) await say(s.id,"오래 걸리는 일");
            await t.until(() => claude.seen.some(s => s.text.includes("오래")) && codex.seen.some(s => s.includes("오래")),"long work");
            for (const [,s] of all) await say(s.id,"다음 일");
            docker("kill","-s","KILL",container);
            for (const [name,{id}] of all) assert.equal((await t.until(async () => (await list()).find(s => s.id === id && s.state !== "running"),"the end of " + name)).state,"exited");
            assert.equal((await t.until(async () => { const {container:c} = await server.api("environmentState",{project}); return c?.state === "stopped" && c; },"the state of the container")).id,container);
            for (const [name,s] of all) { assert.ok(has(await read(s.id),"답: 안녕"),name); assert.deepEqual(await waits(s),["kept"]); }
            await assert.rejects(start("codex",{resumeOf:first.codex.id}),/environment-not-ready/);
            pass("after docker kill the sessions have ended, and their conversations and what waited are there");
            await server.api("environmentPrepare",{project,requestId:randomUUID()});
            const again = await t.until(async () => { const {operation} = await server.api("environmentOperation",{project}); return operation.state !== "running" && operation; },"environment again",120_000);
            assert.equal(again.state,"done",JSON.stringify(again)); assert.equal((await server.api("environmentState",{project})).container.id,container);
            const next = {claude:await start("claude",{resumeOf:first.claude.id}),codex:await start("codex",{resumeOf:first.codex.id})};
            for (const [name,s] of Object.entries(next)) { await listens(s); assert.deepEqual(await waits(s),["kept"],name); assert.ok(has(await read(s.id),"답: 안녕")); await say(s.id,"다시 안녕"); await answered(s,"다시 안녕"); }
            pass("both go on in the same container after it was prepared again");
            // Codex writes down with each turn what it may do.
            const turns = inside("sh","-c","cat $(find /home/ccc/.codex/sessions -name '*.jsonl')").split("\n").filter(Boolean).map(l => JSON.parse(l)).filter(l => l.type === "turn_context")
                .sort((x,y) => x.timestamp.localeCompare(y.timestamp)).map(({payload:c}) => ({approval:c.approval_policy,sandbox:c.sandbox_policy}));
            assert.ok(turns.length >= 3); assert.equal(turns[0].approval,"never"); assert.deepEqual(turns.at(-1),turns[0]);
            pass("Codex may do the same as before");
        } catch (error) { console.error(error); throw error; } finally {
            // While it runs, a program of CCC watches it and keeps files in the home folder of this run.
            await server.api("environmentStop",{project,container,accepted:(await server.api("environmentReview",{project,purpose:"stop"})).sessions.map(s => s.key),requestId:randomUUID()});
            await t.until(() => docker("inspect",container,"--format","{{.State.Running}}") === "false","the end of the container",180_000);
            await t.delay(3000);
        }
    });
} finally {
    for (const stand of Object.values(stands)) stand.close();
    for (const id of lines("ps","-aq","--filter","label=" + label)) tryDocker("rm","-f",id);
    for (const name of Object.values(volumes)) tryDocker("volume","rm",name);
    const mine = tryDocker("image","inspect",run,"--format","{{.Id}}").stdout.trim();
    // Only what CCC made out of the image of this run.
    if (mine) for (const name of identities()) if (!before.includes(name)
        && (name.startsWith("ccc-identity-base:") ? docker("image","inspect",name,"--format","{{.Id}}") : tryDocker("image","inspect",name,"--format",'{{index .Config.Labels "ccc.identity.base"}}').stdout.trim()) === mine) tryDocker("rmi",name);
    tryDocker("rmi",run);
}
