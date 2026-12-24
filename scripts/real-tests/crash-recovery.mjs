// What is left after CCC, its terminals or its CLIs were killed (SIGKILL) in the middle of work, with the real CLIs and stand-in models.
//   PW=<playwright-core> BIN=<chromium> CLAUDE=<claude> CODEX=<codex> node scripts/real-tests/crash-recovery.mjs server|cli|owner|all [picture folder]     (after a build)
// `server`: only the server. `cli`: Claude and Codex, as when the memory runs out. `owner`: the process that holds the terminals.
// `all`: everything at once and then the server again, as when the computer went off. Whether the disk had it all is not tested here.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import * as claude from "./fixtures/claude-model.mjs";
import * as codex from "./fixtures/codex-model.mjs";
import { alive, sandbox, until } from "./messages-support.mjs";

const [,,mode,pictures] = process.argv;
assert.ok(["server","cli","owner","all"].includes(mode),"Name what to kill.");
const {chromium} = createRequire(import.meta.url)(process.env.PW);
const models = [await claude.model(),await codex.model()], pass = text => console.log("PASS " + text), uuid = () => crypto.randomUUID();
/** A process of this run and all that it started. */
const tree = pid => {
    const rows = execFileSync("ps",["-axo","pid=,ppid="],{encoding:"utf8"}).trim().split("\n").map(l => l.trim().split(/\s+/).map(Number)), out = [pid];
    for (let i = 0; i < out.length; i++) out.push(...rows.filter(r => r[1] === out[i]).map(r => r[0]));
    return out;
};
const kill = pids => { for (const pid of pids) try { process.kill(pid,"SIGKILL"); } catch { /* it ended with another one */ } };

await sandbox(async ({serve,home,root,env}) => {
    for (const [name,path] of [["claude",process.env.CLAUDE],["codex",process.env.CODEX]]) { rmSync(join(home,"bin",name)); symlinkSync(path,join(home,"bin",name)); }
    Object.assign(env,claude.environment(models[0].port));
    env.PATH += ":" + dirname(process.execPath);
    writeFileSync(join(home,".claude.json"),JSON.stringify(claude.settled(root)));
    for (const folder of [".claude",".codex"]) mkdirSync(join(home,folder));
    writeFileSync(join(home,".claude/settings.json"),JSON.stringify({permissions:{defaultMode:"default"}}));
    writeFileSync(join(home,".codex/config.toml"),codex.settings(models[1].port,root));
    execFileSync("git",["init","-q",root]);
    let server = await serve();
    const project = (await server.api("projectList")).projects[0].id;
    const start = runtime => server.api("sessionStart",{project,environment:"local",runtime,client:uuid(),cols:100,rows:30,requestId:uuid()});
    const read = id => server.api("talkRead",{project,session:id,wait:0}), has = (talk,text) => JSON.stringify(talk.entries).includes(text);
    const say = (id,text) => server.api("talkSay",{project,session:id,requestId:uuid(),text}), waits = async id => (await read(id)).said.filter(s => s.text.startsWith("다음 일")).map(s => s.reach);
    const before = {shell:await start("shell"),ask:await start("claude"),busy:await start("claude"),codex:await start("codex")}, agents = ["ask","busy","codex"];
    for (const name of agents) await until(async () => (await read(before[name].id)).listens,name + " listens",60_000);
    for (const name of agents) { await say(before[name].id,"안녕 " + name); await until(async () => { const t = await read(before[name].id); return !t.busy && has(t,"답: 안녕 " + name); },"answer to " + name,30_000); }
    await say(before.ask.id,"명령 하나 실행해 줘"); await until(async () => (await read(before.ask.id)).asks.length,"question",20_000);
    await say(before.busy.id,"오래 걸리는 일"); await until(() => claude.seen.some(s => s.text.includes("오래")),"long work");
    for (const name of ["ask","busy"]) { await say(before[name].id,"다음 일 " + name); assert.deepEqual(await waits(before[name].id),["waiting"]); }

    const own = server.child.pid, owner = JSON.parse(readFileSync(join(home,".ccc/server/pty/owner.json"),"utf8")).identity.pid, all = [...tree(own),...tree(owner)];
    if (mode === "server") kill([own]);
    if (mode === "cli") kill(agents.flatMap(name => tree(before[name].pid)));
    if (mode === "owner") kill([owner]);
    if (mode === "all") { kill(all); await until(() => all.every(pid => !alive(pid)),"the end of all"); }
    if (mode === "server" || mode === "all") server = await serve();

    // A list that was asked for while the owner died has no answer. The page asks again too.
    const list = async () => (await server.api("sessionList",{project}).catch(error => { if (error.code !== "unconfirmed") throw error; return {sessions:[]}; })).sessions, now = {};
    const state = {server:"running",all:"running",cli:"exited",owner:"lost"}[mode];
    for (const [name,{id}] of Object.entries(before)) now[name] = await until(async () => (await list()).find(s => (s.restored ?? s.id) === id && s.state === (mode === "cli" && name === "shell" ? "running" : state)),name + " is " + state,30_000);
    for (const name of agents) assert.ok(has(await read(now[name].id),"답: 안녕 " + name),"conversation of " + name);
    pass("sessions are " + state + " and their conversations are there");
    if (mode === "server") {
        assert.ok(Object.entries(before).every(([name,{id}]) => now[name].id === id));
        await until(async () => (await read(before.ask.id)).asks.length === 1,"the open question",30_000); assert.deepEqual(await waits(before.ask.id),["waiting"]);
        await until(async () => has(await read(before.busy.id),"답: 다음 일 busy"),"the waiting message",60_000);
        assert.equal(claude.seen.filter(s => s.text.includes("다음 일 busy")).length,1);
        pass("the question is still open, and what waited arrives once");
    } else {
        // The server first learns that their processes ended.
        for (const name of ["ask","busy"]) await until(async () => (await waits(now[name].id)).join() === "kept","what waited for " + name + " is kept");
        if (mode !== "all") now.busy = await server.api("sessionStart",{project,environment:"local",runtime:"claude",client:uuid(),cols:100,rows:30,requestId:uuid(),resumeOf:before.busy.id});
        await until(async () => (await read(now.busy.id)).listens,"the continued session listens",60_000);
        assert.deepEqual(await waits(now.busy.id),["kept"]);
        assert.ok(!claude.seen.some(s => s.text.includes("다음 일")),"sent by itself");
        pass("what waited is still there in the continued session, and nobody sent it");
        const browser = await chromium.launch({executablePath:process.env.BIN,headless:true});
        try {
            const page = await browser.newPage({viewport:{width:1360,height:860}}), picture = async name => { if (pictures) await page.screenshot({path:join(pictures,"crash-" + mode + "-" + name + ".png")}); };
            const note = page.locator(".talk-note"), send = note.getByRole("button",{name:"보내기",exact:true});
            const show = async id => {
                await page.goto(server.url + "#p/" + project + "/" + id); await page.reload();
                const talk = page.getByRole("button",{name:"대화로 보기"});
                await note.or(talk).filter({visible:true}).first().waitFor();
                if (!await note.isVisible()) await talk.click();
                await note.getByText("앞의 일이 끊겨 보내지 않았습니다.").waitFor();
            };
            if (mode === "cli") { await show(now.ask.id); assert.equal(await send.count(),0); await picture("ended"); }
            await show(now.busy.id); await picture("kept");
            // Claude asks something of its own when it starts in a new home folder.
            if ((await list()).find(s => s.id === now.busy.id).activity?.state === "waiting") { const typed = {project,id:now.busy.id,client:uuid()}; await server.api("sessionClaim",typed); await server.api("sessionInput",{...typed,data:"\x1b"}); }
            await send.click();
            await until(async () => has(await read(now.busy.id),"답: 다음 일 busy"),"the answer to it",30_000);
            assert.equal(claude.seen.filter(s => s.text.includes("다음 일 busy")).length,1); await picture("sent");
        } finally { await browser.close(); }
        pass("the user sends it with one click, and it arrives once");
    }
    if (mode === "all") assert.deepEqual(all.filter(alive),[]);
}).catch(error => { console.error(error); process.exitCode = 1; }).finally(() => { for (const model of models) model.close(); });
