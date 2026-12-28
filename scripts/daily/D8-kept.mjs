import { strict as assert } from "node:assert";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { task, until } from "./kit.mjs";
import { cleanUp, containers, engine, newImage, run } from "./containers.mjs";
await task("D8","업데이트 뒤에도 쓰던 컨테이너로",async t => {
    t.env.CCC_RUNTIME = engine;
    const project = t.folder("app",{git:true,files:{"mise.toml":"[tools]\n"}}), one = () => containers(t.home)[0], image = run("image","inspect","ccc","--format","{{.Id}}");
    const log = (what, text) => console.log("--- " + what + "\n" + text);
    if (process.env.DAILY_SHOW) { mkdirSync(join(t.home,".gemini")); writeFileSync(join(t.home,".gemini","settings.json"),"{}"); }
    try {
        const terminal = t.terminal(project,{cols:200}), prompt = () => until(() => /^.*\/project\/.*[$#] ?$/.test(terminal.screen().split("\n").at(-1)),"a prompt",120000);
        const leave = async () => { terminal.enter("exit"); await until(() => one().state !== "running","the container stops",20000); };
        await t.step("a container of the version before, with something of its own",async () => {
            terminal.enter("clear; /opt/daily/old/bin/ccc shell"); await prompt();
            terminal.enter("clear; echo mine > ~/note; echo work > work.txt; exit"); await until(() => one().state !== "running","the container stops",20000);
        });
        const old = one().id;
        await t.step("the new version goes on with it",async () => {
            terminal.enter("clear; ccc shell"); await until(() => /\[y\/N\]/.test(terminal.screen()) || /^.*\/project\/.*[$#] ?$/.test(terminal.screen().split("\n").at(-1)),"an answer",120000);
            log("new version, old container",terminal.screen()); assert.equal(one().id,old);
            terminal.enter("clear; cat ~/note work.txt"); await terminal.sees("mine"); await leave();
        });
        newImage();
        await t.step("another image: it still goes on, also with nobody to ask",async () => {
            const {text,code} = await terminal.run("ccc cat /home/ccc/note < /dev/null",60000); log("nobody",text); assert.equal(code,0); assert.match(text,/mine/); assert.equal(one().id,old);
        });
        await t.step("a second terminal joins while the first is open",async () => {
            terminal.enter("clear; ccc shell"); await prompt();
            const second = t.terminal(project), said = await second.run("ccc cat /home/ccc/note",60000); assert.equal(said.code,0); assert.equal(one().id,old); await leave();
        });
        await t.step("ccc rm, then ccc makes a new one with the project",async () => {
            const {text,code} = await terminal.run("ccc rm",60000); log("rm",text); assert.equal(code,0); assert.equal(containers(t.home).length,0);
            terminal.enter("clear; ccc shell"); await prompt(); log("anew",terminal.screen()); assert.notEqual(one().id,old);
            terminal.enter("clear; cat work.txt; ls ~/note"); await terminal.sees("work"); await terminal.sees("No such file"); await leave();
        });
    } finally { run("tag",image,"ccc"); cleanUp(t.home); }
});
