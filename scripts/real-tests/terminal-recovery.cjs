// A real server, terminal owner, shells, `ccc agent open` and Chromium in a temporary HOME. Damages the saved state the way a
// cleanup or a restored backup does, and ends terminals the way a closed window does. The provider CLI is a stand-in.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/terminal-recovery.cjs [screenshot folder]
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { chmodSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { once } = require("node:events");
const { join } = require("node:path");
const { alive, sandbox } = require("./web-support.cjs");
const { trialHome } = require("./trial-home.cjs");

const passed = text => console.log("ok  " + text);
sandbox(async t => {
    const {home,until} = t, state = join(home,".ccc/server/pty"), journal = join(state,"sessions.json");
    t.program("claude","setInterval(() => {},1000);");
    const root = t.folder("app"), client = randomUUID();
    const shell = project => ({project,environment:"local",runtime:"shell",client,cols:80,rows:24,requestId:randomUUID()});
    async function endOwner() {
        const pid = t.ownerPid();
        process.kill(pid,"SIGKILL");
        await until(() => !alive(pid),"owner exit");
    }

    // The server is started like from a tab of Terminal.app inside an agent.
    let server = await t.serve(root,{TERM_PROGRAM:"Apple_Terminal",TERM_SESSION_ID:"SERVER-TAB",CLAUDECODE:"1",SHELL:"/bin/zsh"});
    const project = (await server.api("projectList")).projects[0].id;
    const first = await server.api("sessionStart",shell(project));
    const read = async id => (await server.api("sessionRead",{project,id,client,after:0,wait:200})).data;
    await server.api("sessionInput",{project,id:first.id,client,data:"echo \"[$TERM_PROGRAM|$TERM_SESSION_ID|$CLAUDECODE]\" $HISTFILE.\r"});
    const output = await until(async () => { const text = await read(first.id); return text.includes("[||]") && text; },"clean environment");
    assert(!output.includes("SERVER-TAB."));
    passed("a zsh gets neither the terminal nor the agent of the server");

    for (const name of readdirSync(state).filter(f => f.endsWith(".s"))) rmSync(join(state,name));
    assert.deepEqual((await server.api("sessionList",{project})).sessions.map(s => [s.id,s.state,s.pid]),[[first.id,"running",first.pid]]);
    passed("shells stay reachable after their socket was deleted");

    const {browser} = await t.browser(), context = await browser.newContext({viewport:{width:1280,height:900}}), page = await t.page(context,server.url);
    const shot = async name => { if (process.argv[2]) await page.screenshot({path:join(process.argv[2],name + ".png")}); };
    for (const damage of [() => writeFileSync(journal,"{"),() => chmodSync(journal,0o644)]) {
        await endOwner();
        damage();
        await assert.rejects(server.api("sessionList",{project}),e => e.code === "state-unreadable" && e.message.includes(journal));
        await page.reload();
        await page.locator(".project").filter({hasText:"app"}).waitFor();
        await page.waitForTimeout(800);
        await shot("unreadable");
        await t.start(page,"app");
        await until(async () => (await server.api("sessionList",{project})).sessions.length === 1,"one new session");
        passed("the page opens a shell although the earlier list is damaged");
    }
    assert.equal(readdirSync(state).filter(f => f.endsWith(".unreadable")).length,2);

    // `ccc agent open` in a terminal window that is closed, and one that is killed.
    const external = async () => (await server.api("sessionList",{project})).sessions.filter(s => s.source === "external");
    for (const [name,end] of [["closed window",pid => process.kill(-pid,"SIGHUP")],["SIGTERM",pid => process.kill(pid,"SIGTERM")],["SIGKILL",pid => process.kill(-pid,"SIGKILL")]]) {
        const env = {...trialHome(home),PATH:join(home,"bin") + ":/usr/bin:/bin",CCC_DEVICE_BROKER_AUTO_START:"0",DOCKER_HOST:"unix://" + home + "/none.sock"};
        // The entry of the installed command is replaced, because an agent opened this way runs in a container.
        const entry = join(home,"entry.cjs"), runner = join(home,"open.mjs");
        writeFileSync(entry,"setInterval(() => {},1000);");
        writeFileSync(runner,`const {agentCli} = await import(${JSON.stringify(join(process.cwd(),"dist/agent/presentation/cli.js"))}); await agentCli(["open","claude"],${JSON.stringify(entry)});`);
        const cli = spawn(process.execPath,[runner],{cwd:root,env,detached:true,stdio:"ignore"});
        const [{id}] = await until(async () => { const open = (await external()).filter(s => s.state === "running"); return open.length && open; },"external session");
        await until(async () => { try { await server.api("messageSend",{project,session:id,requestId:randomUUID(),text:"안녕"}); return true; } catch { return false; } },"message");
        await t.delay(700);
        const exited = once(cli,"exit");
        end(cli.pid);
        await exited;
        await until(async () => (await external()).every(s => s.state !== "running"),"end of the external session",12000);
        await assert.rejects(server.api("messageSend",{project,session:id,requestId:randomUUID(),text:"아직 있나요"}),e => e.code === "ended");
        passed("the session of `ccc agent open` ends with its terminal: " + name);
    }

    // A restart while the state of an earlier version is all there is.
    await server.end("SIGTERM");
    const {projects:[known]} = JSON.parse(readFileSync(join(home,".ccc/server/projects.json"),"utf8"));
    rmSync(join(home,".ccc/server/projects.json"));
    const old = join(home,".ccc/run/agents","a".repeat(24) + ".json");
    writeFileSync(old,JSON.stringify({port:1,admin:"0".repeat(64),pid:2 ** 30,project:root}),{mode:0o600});
    server = await t.serve(home);
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push((await server.api("projectList")).projects[0].id);
    assert.equal(new Set(ids).size,1);
    assert.notEqual(ids[0],known.id);
    const again = await server.api("sessionStart",shell(ids[0]));
    assert.equal(again.state,"running");
    await server.end("SIGTERM");
    server = await t.serve(home);
    assert.deepEqual((await server.api("sessionList",{project:ids[0]})).sessions.map(s => s.id),[again.id]);
    assert(existsSync(join(home,".ccc/server/projects.json")));
    passed("projects of an earlier version keep one ID");
    await server.end("SIGTERM");
}).then(() => { if (!process.exitCode) console.log("done"); });
