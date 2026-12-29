// D3: after an update the container of a project has to be made anew. DAILY_IMAGE names the image, which is changed here and put back.
import { strict as assert } from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { task, until } from "./kit.mjs";
import { cleanUp, containers, engine, newImage, run } from "./containers.mjs";

await task("D3","컨테이너 다시 만들기",async t => {
    t.env.CCC_RUNTIME = engine;
    const project = t.folder("app",{git:true,files:{"mise.toml":"[tools]\n"}}), one = () => containers(t.home)[0];
    const image = run("image","inspect","ccc","--format","{{.Id}}"), log = (what, text) => { if (process.env.DAILY_SHOW) console.log("--- " + what + "\n" + text); };
    try {
        const terminal = t.terminal(project), prompt = () => until(() => /^.*\/project\/.*[$#] ?$/.test(terminal.screen().split("\n").at(-1)),"a prompt",120000);
        await t.step("a file and a program that only the container has",async () => {
            terminal.enter("clear; ccc shell"); await prompt();
            terminal.enter("clear; echo mine > ~/note; echo work > work.txt; exit");
            await until(() => one().state !== "running","the container stops",20000);
        });
        const old = one().id;
        newImage();
        await t.step("the next start asks, and says what is lost",async () => {
            terminal.enter("clear; ccc shell");
            await terminal.sees(/\[y\/N\]/,180000);
            log("question",terminal.screen());
            assert.equal(one().id,old);
        });
        await t.step("no leaves everything as it was",async () => {
            terminal.enter("n");
            await terminal.sees("left as it is");
            log("no",terminal.screen());
            assert.equal(one().id,old);
            assert.equal(run("cp",one().id + ":/home/ccc/note",join(t.home,"note")),"");
            assert.equal(readFileSync(join(t.home,"note"),"utf8"),"mine\n");
        });
        await t.step("without anybody to ask nothing is removed",async () => {
            const {text,code} = await terminal.run("ccc echo hi < /dev/null",60000);
            log("nobody",text);
            assert.notEqual(code,0);
            assert.equal(one().id,old);
        });
        await t.step("the way to go on with the old one works",async () => {
            run("start",old);
            terminal.enter("clear; ccc shell"); await prompt();
            log("old one",terminal.screen());
            terminal.enter("clear; cat ~/note"); await terminal.sees("mine");
            terminal.enter("exit");
            await until(() => one().state !== "running","the container stops",20000);
            assert.equal(one().id,old);
        });
        await t.step("yes makes it anew, with the project",async () => {
            terminal.enter("clear; ccc shell");
            await terminal.sees(/\[y\/N\]/,60000);
            terminal.enter("y"); await prompt();
            log("yes",terminal.screen());
            assert.notEqual(one().id,old);
            assert.equal(containers(t.home).length,1);
            terminal.enter("clear; cat work.txt; ls ~/note; git log --oneline | cat");
            await terminal.sees("work"); await terminal.sees("처음");
        });
        await t.step("an update while a session is open does not disturb it",async () => {
            newImage();
            const second = t.terminal(project), id = one().id;
            second.enter("ccc shell");
            await until(() => /\[y\/N\]/.test(second.screen()) || /^.*\/project\/.*[$#] ?$/.test(second.screen().split("\n").at(-1)) || /\n.*[$#] ?$/.test(second.screen().slice(-40)) && second.screen().includes("▸"),"an answer",240000);
            await new Promise(next => setTimeout(next,3000));
            log("second terminal",second.screen());
            assert.equal(one().id,id);
            terminal.enter("clear; echo still $((40 + 2))"); await terminal.sees("still 42");
            second.enter("exit");
            terminal.enter("exit");
        });
        assert(existsSync(join(project,"work.txt")));
    } finally { run("tag",image,"ccc"); cleanUp(t.home); }
});
