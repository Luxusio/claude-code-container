// D1: the first container of a project, from a terminal. Needs a running Docker whose files are the ones of this computer.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { task, until } from "./kit.mjs";
import { cleanUp, containers, engine } from "./containers.mjs";

await task("D1","첫 컨테이너",async t => {
    t.env.CCC_RUNTIME = engine;
    const project = t.folder("내 앱",{git:true,files:{"package.json":'{"name":"app","version":"1.0.0","scripts":{"test":"node test.js"}}\n',"test.js":'console.log("tests: ok in " + require("os").hostname());\nrequire("fs").writeFileSync("result.txt","42\\n");\n'}});
    const all = () => containers(t.home);
    try {
        const terminal = t.terminal(project), {uid} = statSync(project);
        const log = (what, text) => { if (process.env.DAILY_SHOW) console.log("--- " + what + "\n" + text); };
        await t.step("ccc status before anything",async () => {
            const {text,code} = await terminal.run("ccc status");
            log("status",text);
            assert.equal(code,0);
        });
        await t.step("ccc shell opens a shell in the project",async () => {
            terminal.enter("clear; ccc shell");
            await until(() => /[$#] ?$/.test(terminal.screen().split("\n").at(-1)) && terminal.screen().includes("/project/") || /\(y\/n\)|\[y\/n\]/i.test(terminal.screen()),"a prompt",120000);
            log("shell",terminal.screen());
            if (/\(y\/n\)|\[y\/n\]/i.test(terminal.screen())) {
                terminal.enter("y");
                await until(() => /[$#] ?$/.test(terminal.screen().split("\n").at(-1)) && terminal.screen().includes("/project/"),"a prompt after the answer",120000);
                log("after the answer",terminal.screen());
            }
        });
        await t.step("the files are the same on both sides, and mine",async () => {
            terminal.enter("clear; ls; echo 안녕 > 안에서.txt; id -u");
            await until(() => existsSync(join(project,"안에서.txt")),"the file outside");
            assert.equal(readFileSync(join(project,"안에서.txt"),"utf8"),"안녕\n");
            assert.equal(statSync(join(project,"안에서.txt")).uid,uid);
            writeFileSync(join(project,"밖에서.txt"),"밖\n");
            terminal.enter("clear; cat 밖에서.txt; echo 고침 >> 밖에서.txt; git status --short");
            await terminal.sees("밖");
            await until(() => readFileSync(join(project,"밖에서.txt"),"utf8") === "밖\n고침\n","the change outside");
            log("inside",terminal.screen());
        });
        await t.step("exit leads back, and the container stops",async () => {
            terminal.enter("clear; exit");
            await until(() => all().every(c => c.state !== "running"),"the container stops",20000);
            assert.equal(all().length,1);
            const {text} = await terminal.run("ccc status");
            log("status",text);
            assert.match(text,/stopped|멈/i);
        });
        await t.step("ccc npm test, with the stopped container again",async () => {
            const before = all()[0].id, {text,code} = await terminal.run("ccc npm test",120000);
            log("npm test",text);
            assert.equal(code,0);
            assert.match(text,/tests: ok in/);
            assert.equal(readFileSync(join(project,"result.txt"),"utf8"),"42\n");
            assert.equal(statSync(join(project,"result.txt")).uid,uid);
            assert.equal(all()[0].id,before,"the same container");
        });
        await t.step("a command that fails says so to the terminal",async () => {
            const {code,text} = await terminal.run("ccc sh -c 'exit 7'",120000);
            log("exit 7",text);
            assert.equal(code,7);
        });
        await t.step("two terminals at once: closing one leaves the other alone",async () => {
            const second = t.terminal(project);
            const open = async one => {
                one.enter("clear; ccc shell");
                await until(() => /^.*\/project\/.*[$#] ?$/.test(one.screen().split("\n").at(-1)),"a prompt",120000);
            };
            await Promise.all([open(terminal),open(second)]);
            log("status of two",(await (async () => { const third = t.terminal(project), r = await third.run("ccc status"); third.close(); return r; })()).text);
            second.enter("exit");
            await second.sees("exit");
            await new Promise(next => setTimeout(next,4000));
            assert.equal(all()[0].state,"running");
            terminal.enter("clear; echo still $((40 + 2))");
            await terminal.sees("still 42");
            // The window is closed without a word.
            second.close();
            terminal.enter("exit");
            await until(() => all()[0].state !== "running","it stops after the last one",20000);
        });
        await t.step("a terminal window that is closed ends its session",async () => {
            const window = t.terminal(project);
            window.enter("ccc shell");
            await until(() => /^.*\/project\/.*[$#] ?$/.test(window.screen().split("\n").at(-1)),"a prompt",120000);
            process.kill(window.pid,"SIGHUP");
            await until(() => all()[0].state !== "running","the container stops",30000);
        });
        await t.step("ccc stop",async () => {
            const window = t.terminal(project);
            window.enter("ccc shell");
            await until(() => /^.*\/project\/.*[$#] ?$/.test(window.screen().split("\n").at(-1)),"a prompt",120000);
            const {text,code} = await terminal.run("ccc stop");
            log("stop while a shell is open",text + "\n[" + code + "]");
            assert.notEqual(code,0);
            assert.match(text,/still open[\s\S]*stop --force/);
            window.enter("exit");
            await until(() => all()[0].state !== "running","the container stops",20000);
            window.close();
        });
        // Podman has no server that could be off, only a socket for programs in containers.
        if (engine === "docker") await t.step("Docker is off: says what to do, and works again afterwards",async () => {
            const off = t.terminal(project,{env:{DOCKER_HOST:"unix:///tmp/ccc-no-docker.sock"}});
            const {text,code} = await off.run("ccc shell",20000);
            log("off",text);
            assert.notEqual(code,0);
            assert.doesNotMatch(text,/\n\s+at /);
            for (const command of ["status","stop","rm"]) {
                const r = await off.run("ccc " + command,20000);
                log(command + " when off",r.text + "\n[" + r.code + "]");
                assert.notEqual(r.code,0,command);
                assert.match(r.text,/docker does not answer/);
            }
            off.close();
        });
        else await t.step("the socket of Podman that a container may use is gone: says how to get it, keeps the container, and goes on afterwards",async () => {
            const path = join(t.home,"podman.sock"), one = t.terminal(project,{env:{CCC_RUNTIME_SOCKET:path}}), listen = () => new Promise(done => { const server = createServer().listen(path,() => done(server)); });
            let server = await listen();
            for (const command of ["ccc docker-access on","ccc rm --yes","ccc pwd"]) { const {text,code} = await one.run(command,120000); assert.equal(code,0,text); }
            const {id} = all()[0];
            await new Promise(done => server.close(done));
            const {text,code} = await one.run("ccc pwd",60000);
            log("without the socket",text);
            assert.notEqual(code,0); assert.match(text,/enable --now podman\.socket/); assert.doesNotMatch(text,/anew|\n\s+at /); assert.equal(all()[0].id,id);
            server = await listen();
            const again = await one.run("ccc pwd",60000); assert.equal(again.code,0,again.text); assert.equal(all()[0].id,id);
            await new Promise(done => server.close(done)); await one.run("ccc docker-access off"); one.close();
        });
        await t.step("ccc rm",async () => {
            terminal.enter("clear; ccc rm");
            await terminal.sees("Container removed",20000);
            log("rm",terminal.screen());
            assert.equal(all().length,0);
            assert.equal(readFileSync(join(project,"안에서.txt"),"utf8"),"안녕\n");
        });
        await t.step("nothing of CCC goes on",async () => {
            // The terminal owner keeps ended sessions for reading for half an hour, and the device broker serves all projects.
            const others = () => t.running().map(r => r.command).filter(c => !/owner-process\.js|broker-entry\.js/.test(c));
            await until(() => !others().length,"these programs end",40000).catch(error => { throw new Error(error.message + "\n" + others().join("\n")); });
        });
        assert.equal(execFileSync("git",["status","--short"],{cwd:project,env:t.env,encoding:"utf8"}).includes("D "),false);
    } finally { cleanUp(t.home); }
});
