// D3: a stopped container goes on after an update. It has to be made anew once it may do more than the user allows now. The image `ccc` is changed here and put back.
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
            const {code} = await terminal.run("ccc docker-access on",10000); assert.equal(code,0);
            terminal.enter("clear; ccc shell"); await prompt();
            terminal.enter("clear; echo mine > ~/note; echo work > work.txt; exit");
            await until(() => one().state !== "running","the container stops",20000);
        });
        const old = one().id;
        /** The shell in the container has ended, and CCC still stops the container. */
        const leaves = async () => {
            terminal.enter("clear; ccc shell"); await prompt();
            terminal.enter("exit");
            await until(() => /[$#] exit\n+exit/.test(terminal.screen()),"the shell ends",20000);
            // Until its docker client has ended too, the line belongs to that, as without CCC.
            await new Promise(next => setTimeout(next,100));
        };
        await t.step("what is typed while the container stops is for the user's own shell",async () => {
            let meanwhile = 0;
            for (const word of ["first","second","third","fourth"]) {
                await leaves();
                terminal.enter(`echo "${word}"-line`);
                await terminal.sees(word + "-line",40000);
                // Typed before the own shell was back, so without its prompt in front.
                if (terminal.screen().split("\n").includes(`echo "${word}"-line`)) meanwhile++;
                assert.notEqual(one().state,"running");
            }
            assert(meanwhile > 0,"the own shell was back before every line, so this proved nothing");
        });
        await t.step("Ctrl+C meanwhile gives the terminal back, and the container stops all the same",async () => {
            await leaves();
            terminal.interrupt();
            const {text,code} = await terminal.run("echo back",5000); assert.equal(code,0); assert.match(text,/^back$/m);
            await until(() => one().state !== "running","the container stops",40000);
            await until(() => {
                const {sessions} = JSON.parse(readFileSync(join(t.home,".ccc","server","pty","sessions.json"),"utf8"));
                return sessions.length === 6 && sessions.every(s => s.state === "exited" && s.exitCode === 0);
            },"every session is listed as ended by itself",20000);
            assert.equal(one().id,old);
        });
        newImage();
        await t.step("after an update the next start goes on with it, without a question",async () => {
            terminal.enter("clear; ccc shell"); await prompt();
            log("after an update",terminal.screen());
            assert.doesNotMatch(terminal.screen(),/\[y\/N\]/);
            assert.equal(one().id,old);
            terminal.enter("clear; cat ~/note"); await terminal.sees("mine");
            terminal.enter("exit");
            await until(() => one().state !== "running","the container stops",20000);
        });
        await t.step("without its Docker access the next start asks, and says what is lost",async () => {
            const {code} = await terminal.run("ccc docker-access off",10000); assert.equal(code,0);
            terminal.enter("clear; ccc shell");
            await terminal.sees(/\[y\/N\]/,60000);
            log("question",terminal.screen());
            assert.match(terminal.screen(),/it can control Docker on this computer/);
            assert.match(terminal.screen(),/Lost:/);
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
            const {code} = await terminal.run("ccc docker-access on",10000); assert.equal(code,0);
            terminal.enter("clear; ccc shell"); await prompt();
            log("old one",terminal.screen());
            terminal.enter("clear; cat ~/note"); await terminal.sees("mine");
            terminal.enter("exit");
            await until(() => one().state !== "running","the container stops",20000);
            assert.equal(one().id,old);
        });
        await t.step("yes makes it anew, with the project",async () => {
            const {code} = await terminal.run("ccc docker-access off",10000); assert.equal(code,0);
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
