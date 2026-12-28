// What automatic tests cannot see on Windows: the installer, the app, a real container, and one short real conversation with Claude and with Codex.
// Run from a built checkout, with the parts that are wanted or none for all but `ai`:
//   node scripts/real-tests/this-pc.mjs [installer] [app] [docker] [ai]
// `installer` and `app` need desktop/out: node desktop/build/build.mjs win32-x64 --built --test-installer
// Everything has a home, a project and a container of its own and is removed at the end. The CCC, the containers and the images of the user stay as
// they are, which is checked. Not separate: the volumes with the tools of all containers, and with `ai` the logins of the user. Those are used where
// they are and never read or copied. `ai` needs CCC_TRUSTED_FOLDER (CCC_AI_TOOLS=codex for one tool), costs one short answer of each tool and leaves that conversation, archived where the tool can do that.
import { strict as assert } from "node:assert";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

assert.equal(process.platform,"win32","this check is for Windows");
const parts = process.argv.slice(2), all = ["installer","app","docker"], wanted = parts.length ? parts : all, cli = join(import.meta.dirname,"../../dist/index.js");
for (const part of wanted) assert([...all,"ai"].includes(part),"unknown part " + part);
const docker = (...args) => execFileSync("docker",args,{encoding:"utf8",windowsHide:true}).trim();
/** What must be the same afterwards. The user may start or stop something meanwhile, so only their containers and images are compared, not the states. */
const theirs = () => ({containers:docker("ps","-a","--no-trunc","--format","{{.ID}} {{.Names}}").split("\n").sort(),image:docker("images","--no-trunc","--format","{{.Repository}}:{{.Tag}} {{.ID}}").split("\n").filter(i => i.startsWith("ccc:")).sort()});
const real = homedir(), results = [];

async function inHome(run, more = {}, place = tmpdir()) {
    const home = realpathSync.native(mkdtempSync(join(place,"ccc-pc-"))), project = join(home,"가게 shop");
    for (const folder of [project,join(home,"AppData","Roaming"),join(home,"AppData","Local")]) mkdirSync(folder,{recursive:true});
    writeFileSync(join(project,"note.txt"),"from the computer");
    // A repository of its own would be a folder that nobody has trusted yet.
    if (place === tmpdir()) execFileSync("git",["init","-q",project],{windowsHide:true});
    // An agent that runs this check must not pass its own identity on.
    const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLAUDE|ANTHROPIC|AI_AGENT|CCC_|CODEX_)/i.test(name)));
    const env = {...own,HOME:home,USERPROFILE:home,APPDATA:join(home,"AppData","Roaming"),LOCALAPPDATA:join(home,"AppData","Local"),CCC_DEVICE_BROKER_AUTO_START:"0",...more};
    try { return await run({home,project,env}); }
    finally {
        // A program that is still ending keeps its folder. What went wrong before is more important.
        try { rmSync(home,{recursive:true,force:true,maxRetries:20,retryDelay:300}); } catch (error) { console.log("  left behind: " + home + " (" + error.code + ")"); }
    }
}
const script = file => () => {
    const {status} = spawnSync(process.execPath,[join(import.meta.dirname,"../../desktop/test",file)],{stdio:"inherit",windowsHide:true});
    assert.equal(status,0,file + " failed");
};

async function container() {
    const before = theirs();
    await inHome(({project,env}) => {
        const ccc = (...args) => { const r = spawnSync(process.execPath,[cli,...args],{cwd:project,env,encoding:"utf8",windowsHide:true,timeout:600_000}); return {code:r.status,text:r.stdout + r.stderr}; };
        let name;
        try {
            const first = ccc("sh","-c","cat note.txt && echo made inside > inside.txt && echo container=$container");
            assert.equal(first.code,0,first.text);
            assert.match(first.text,/from the computer/);
            assert.match(first.text,/container=docker/);
            assert.equal(readFileSync(join(project,"inside.txt"),"utf8").trim(),"made inside");
            const made = theirs().containers.filter(c => !before.containers.includes(c));
            assert.equal(made.length,1,"one container: " + made.join());
            name = made[0].split(" ")[1];
            assert.equal(docker("inspect","-f","{{.State.Running}}",name),"false","it stops with its last session");
            const again = ccc("sh","-c","cat inside.txt; exit 7");
            assert.equal(again.code,7,"the end of the command is the end of ccc: " + again.text);
            assert.match(again.text,/made inside/);
        } finally {
            const removed = ccc("rm");
            if (name) assert.equal(removed.code,0,removed.text);
        }
    });
    assert.deepEqual(theirs(),before,"the containers and the image of the user are as before");
}

/** The tools ask whether a new folder is trusted, and nobody answers that for the user here. A folder below one that they have trusted is not asked about. */
const trusted = process.env.CCC_TRUSTED_FOLDER;
async function talk() {
    assert(trusted,"`ai` needs CCC_TRUSTED_FOLDER: a folder that the user has already told both tools to trust");
    await inHome(async ({project,env}) => {
        const child = spawn(process.execPath,[cli,"agent","serve"],{cwd:project,env,stdio:["ignore","pipe","pipe"],windowsHide:true});
        let text = "";
        for (const stream of [child.stdout,child.stderr]) stream.on("data",chunk => { text += chunk; });
        async function until(what, look, seconds = 120) {
            for (const end = Date.now() + seconds * 1000; Date.now() < end; await pause(500)) { const found = await look(); if (found) return found; }
            throw new Error("Timed out: " + what);
        }
        const url = await until("server",() => /http:\/\/127\S+/.exec(text)?.[0],60);
        const api = async (action,params = {}) => {
            const response = await fetch(url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:new URL(url).origin},body:JSON.stringify({...params,action})}), value = await response.json();
            if (!response.ok) throw new Error(action + ": " + JSON.stringify(value));
            return value;
        };
        const own = (await api("projectList")).projects[0].id;
        try {
            for (const runtime of (process.env.CCC_AI_TOOLS ?? "claude,codex").split(",")) {
                const client = randomUUID(), {id} = await api("sessionStart",{project:own,environment:"local",runtime,client,cols:100,rows:30,requestId:randomUUID()});
                const read = () => api("talkRead",{project:own,session:id,wait:0});
                const screen = async () => String((await api("sessionRead",{project:own,id,client,after:0,wait:0}).catch(() => ({}))).data ?? "").replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g," ");
                let skipped = false;
                try {
                    await until(runtime + " listens. It may ask something on its terminal first",async () => {
                        // Codex offers a newer version of itself. Escape leaves it as it is.
                        if (!skipped && /1\. Update now/.test(await screen())) {
                            skipped = true;
                            await api("sessionClaim",{project:own,id,client});
                            await api("sessionInput",{project:own,id,client,data:"\x1b"});
                        }
                        return (await read()).listens;
                    },60);
                    await api("talkSay",{project:own,session:id,requestId:randomUUID(),text:"Reply with the single word PEAR. Use no tools."});
                    const entries = await until("the answer of " + runtime,async () => { const t = await read(); return !t.busy && t.entries?.some(e => e.kind === "answer") && t.entries; });
                    assert.equal(entries.filter(e => e.kind === "user").length,1,"the message stands there once");
                    assert.match(entries.findLast(e => e.kind === "answer").text,/PEAR/i);
                    console.log("  " + runtime + " answered");
                } catch (error) {
                    throw new Error(error.message + "\n" + (await screen()).slice(-600),{cause:error});
                } finally {
                    await api("sessionClaim",{project:own,id,client}).catch(() => undefined);
                    await api("sessionStop",{project:own,id,client}).catch(() => undefined);
                    await until("the end of " + runtime,async () => (await api("sessionList",{project:own})).sessions.find(s => s.id === id)?.state !== "running",30);
                    await api("sessionComplete",{project:own,id,completed:true}).catch(error => { console.log("  not archived: " + error.message); });
                }
            }
        } finally {
            await api("systemStop").catch(() => undefined);
            await pause(1500);
            const owner = (() => { try { return JSON.parse(readFileSync(join(env.HOME,".ccc/server/pty/owner.json"),"utf8")).identity.pid; } catch { return undefined; } })();
            for (const pid of [child.pid,owner]) if (pid) try { process.kill(pid); } catch { /* ended */ }
        }
        },{CLAUDE_CONFIG_DIR:join(real,".claude"),CODEX_HOME:join(real,".codex")},trusted);
}

const run = {installer:script("installer.mjs"),app:script("windows.mjs"),docker:container,ai:talk};
for (const part of wanted) {
    console.log("== " + part);
    try { await run[part](); results.push("PASS " + part); }
    catch (error) { results.push("FAIL " + part + ": " + error.message); process.exitCode = 1; }
}
console.log(results.join("\n"));
