// D6: Docker ends while a session is open, and comes back. DAILY_SWITCH is a program that this user may start with "off" and "on".
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { task, until } from "./kit.mjs";
import { cleanUp, containers, engine } from "./containers.mjs";

await task("D6","Docker가 꺼졌다 켜질 때",async t => {
    if (engine === "podman") return void t.skip("all","Podman on Linux has no server that could be off");
    t.env.CCC_RUNTIME = engine;
    const program = process.env.DAILY_SWITCH;
    if (!program) return void t.skip("all","nobody may turn Docker off here (DAILY_SWITCH)");
    const project = t.folder("app",{git:true,files:{"mise.toml":"[tools]\n"}}), turn = way => execFileSync(program,[way],{stdio:"inherit",timeout:120000});
    const log = (what, text) => { if (process.env.DAILY_SHOW) console.log("--- " + what + "\n" + text); };
    const terminal = t.terminal(project), prompt = () => until(() => /^.*\/project\/.*[$#] ?$/.test(terminal.screen().split("\n").at(-1)),"a prompt",60000);
    let isOff = false;
    try {
        terminal.enter("ccc shell"); await prompt();
        terminal.enter("clear; echo before > x.txt; sleep 300");
        await new Promise(next => setTimeout(next,1000));
        await t.step("the open session ends with words for a person",async () => {
            turn("off"); isOff = true;
            await terminal.sees("does not answer any more",20000);
            log("the open shell",terminal.screen());
            assert.doesNotMatch(terminal.screen(),/\n\s+at |cleanup/);
            assert.equal(terminal.screen().match(/does not answer any more/g).length,1);
        });
        await t.step("commands say what to do",async () => {
            const other = t.terminal(project);
            for (const command of ["status","shell","rm","doctor"]) {
                const {text,code} = await other.run("ccc " + command,20000);
                assert.notEqual(code,0,command);
                assert.match(text,/Start Docker/,command);
            }
        });
        await t.step("afterwards everything works again",async () => {
            turn("on"); isOff = false;
            terminal.enter("clear; ccc shell"); await prompt();
            terminal.enter("clear; cat x.txt"); await terminal.sees("before");
            terminal.enter("exit");
            await until(() => containers(t.home).every(c => c.state !== "running"),"the container stops",20000);
        });
    } finally { if (isOff) turn("on"); cleanUp(t.home); }
});
