// G25: containers used day after day, with what happens beside the straight way: Ctrl+C and closed windows during a start, a container
// that is stopped or removed with docker, three projects at once, values with spaces and quotes, a server inside.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { delay, task, until } from "./kit.mjs";
import { cleanUp, containers, engine, run } from "./containers.mjs";

await task("G25","컨테이너를 매일 쓸 때의 곁길",async t => {
    if (process.platform !== "linux" || engine === "none") return void t.skip("all","needs an engine whose files and network are the ones of this computer");
    t.env.CCC_RUNTIME = engine;
    const plain = {"mise.toml":"[tools]\n"}, project = t.folder("shop",{git:true,files:{...plain,"sub/a.txt":"a\n"}}), blog = t.folder("내 블로그",{git:true,files:plain}), api = t.folder("api",{git:true,files:plain});
    const of = name => containers(t.home).find(c => c.name.startsWith("ccc-" + name + "-")), shop = () => of("shop");
    const last = one => one.screen().split("\n").at(-1), prompt = /^.*ccc@\S+:\/project\/\S+\$ ?$/, own = /bash-\S*[$#] ?$/;
    const inside = one => until(() => prompt.test(last(one)),"a prompt in the container",60000), back = (one, ms = 10000) => until(() => own.test(last(one)),"the own shell again",ms);
    const locks = () => { try { return readdirSync(join(t.home,".ccc/run/locks")).filter(f => f.startsWith("shop") && f.endsWith(".lock")); } catch { return []; } };
    const quiet = () => until(() => shop()?.state !== "running" && !locks().length,"no running container and no lock",20000);
    /** Types a command into an emptied window, so nothing earlier is taken for its answer. */
    const start = async (one, command) => { one.enter("clear"); await until(() => !one.screen().trimEnd().includes("\n"),"an empty window",5000); one.enter(command); };
    const open = async one => { one.enter("clear; ccc shell"); await inside(one); one.enter("clear"); await until(() => prompt.test(one.screen()),"an empty window"); };
    const log = (what, text) => console.log("--- " + what + "\n" + text);
    /** Everything that ccc printed itself, without the steps of the start. */
    const said = one => one.screen().split("\n").filter(l => l.startsWith("[ccc]")).join("\n");
    t.after(() => cleanUp(t.home));

    const one = t.terminal(project,{cols:150}), two = t.terminal(project,{cols:150});
    await t.step("three projects start at once, each in a container of its own",async () => {
        const all = [[one,project,"shop"],[t.terminal(blog),blog,"----"],[t.terminal(api),api,"api"]];
        const answers = await Promise.all(all.map(([w]) => w.run("ccc sh -c 'pwd; touch here; sleep 2; hostname'",60000)));
        for (const [i,{text,code}] of answers.entries()) { assert.equal(code,0,text); assert.ok(existsSync(join(all[i][1],"here"))); }
        // Many homes share the ports of a test machine.
        for (const {text} of answers) for (const [warning] of text.matchAll(/^.*WARNING.*$/gm)) t.note(warning);
        assert.equal(new Set(answers.map(a => a.text.split("\n").at(-1))).size,3);
        await until(() => containers(t.home).length === 3 && containers(t.home).every(c => c.state === "exited"),"all three are stopped",20000);
    });
    await t.step("variables arrive as they are, and one with several lines is named",async () => {
        await one.run(`export V1="빈 칸 'q' \\"dq\\"" V2='$HOME \`x\` %s' V3='' V4=$'one\\ntwo'`);
        const {text,code} = await one.run(`ccc --env "V5=값 'x'" --env V3=neu node -p 'JSON.stringify([1,2,3,4,5].map(i=>process.env["V"+i]??null))'`);
        assert.equal(code,0);
        assert.deepEqual(JSON.parse(text.split("\n").at(-1)),["빈 칸 'q' \"dq\"","$HOME `x` %s","neu",null,"값 'x'"]);
        assert.match(text,/several lines: V4\. Put such a value into a file/);
        await one.run("unset V1 V2 V3 V4");
    });
    await t.step("words, input and output go through unchanged",async () => {
        const {text} = await one.run(`ccc printf '<%s>\\n' "a b" "it's" '*' '$HOME' '' '한 글'`);
        assert.equal(text.split("\n").slice(-6).join("\n"),"<a b>\n<it's>\n<*>\n<$HOME>\n<>\n<한 글>");
        writeFileSync(join(project,"in.bin"),Buffer.from(Array.from({length:300000},(_,i) => i * 7 % 256)));
        assert.match((await one.run("ccc cat < in.bin | cmp - in.bin && echo gleich")).text,/gleich$/);
    });
    await t.step("a link to the project is the same container, a folder in it is one of its own",async () => {
        symlinkSync(project,join(t.home,"link"));
        const before = shop().id, {text} = await one.run("cd ~/link; ccc pwd; cd ../link/sub; ccc ls; cd " + project,60000);
        assert.match(text,/\/project\/shop-/); assert.match(text,/a\.txt/);
        assert.equal(shop().id,before); assert.ok(of("sub"));
    });
    await t.step("files are mine on both sides, and each side sees at once what the other one changes",async () => {
        await open(one);
        one.enter(`clear; node -e 'fs.watch(".",(e,f)=>console.log("saw",f)); setTimeout(()=>process.exit(),5000)'`);
        await delay(1500);
        writeFileSync(join(project,"밖.txt"),"1"); appendFileSync(join(project,"밖.txt"),"2");
        await one.sees("saw 밖.txt",3000);
        await inside(one);
        one.enter("clear; mkdir -p d && printf '#!/bin/sh\\necho run\\n' > d/r.sh && chmod +x d/r.sh && git add d && git commit -qm 안에서 && git log -1 --format='%an: %s' | cat");
        await one.sees("김하루: 안에서",5000);
        assert.equal(statSync(join(project,"d/r.sh")).uid,statSync(project).uid);
        assert.equal(spawnSync(join(project,"d/r.sh"),{encoding:"utf8"}).stdout,"run\n");
        assert.equal(t.git(project,"log","-1","--format=%an %s"),"김하루 안에서");
    });
    await t.step("a server inside is reached from this computer",async () => {
        const port = 20000 + process.pid % 20000;
        one.enter(`clear; node -e 'require("http").createServer((q,s)=>s.end("drin")).listen(${port},"127.0.0.1",()=>console.log("up"))'`);
        await one.sees(/^up/m,5000);
        assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(),"drin");
        one.interrupt(); await inside(one);
    });
    for (const [what,...command] of [["stops","stop","-t","2"],["kills","kill"],["removes","rm","-f"]]) await t.step("someone " + what + " the container from outside: the open shell says so, and ccc goes on",async () => {
        if (!prompt.test(last(one))) await open(one);
        run(...command,shop().id);
        await back(one);
        log(what,one.screen());
        assert.match(said(one),/The container of this project was stopped or removed from outside.*files are safe.*run the same command again/);
        await quiet();
        const {text,code} = await one.run("ccc cat sub/a.txt");
        assert.equal(code,0); assert.match(text,/\na$/);
        // An ordinary failure is no loss of the container.
        assert.doesNotMatch((await one.run("ccc sh -c 'exit 3'")).text,/\[ccc\]/);
    });
    /** A tool that the container does not have yet, and that takes a while. The tools of all projects are in one place. */
    const slow = async () => {
        writeFileSync(join(project,"mise.toml"),plain["mise.toml"]);
        await one.run("ccc mise uninstall --all npm:cowsay");
        writeFileSync(join(project,"mise.toml"),'[settings]\nexperimental = true\n[hooks]\npreinstall = "echo slow; sleep 12"\n[tools]\n"npm:cowsay" = "1.5.0"\n');
    };
    await t.step("Ctrl+C while the tools of the project are installed ends the start at once",async () => {
        await slow();
        await start(one,"ccc shell"); await one.sees(/^slow/m,30000);
        one.interrupt(); await back(one,4000);
        assert.equal(said(one),"");
        await quiet();
    });
    await t.step("another terminal that waited for it installs them itself",async () => {
        await slow();
        await start(one,"ccc shell"); await one.sees(/^slow/m,30000);
        await start(two,"ccc shell"); await two.sees("Waiting for another session",10000);
        one.interrupt(); await back(one,4000);
        await inside(two);
        log("the one that waited",two.screen());
        assert.match(two.screen(),/Installing project tools/);
        two.enter("clear; cowsay muh"); await two.sees("< muh >",15000);
        two.enter("exit"); await back(two); await quiet();
    });
    await t.step("the window is closed during the installation: nothing is left",async () => {
        await slow();
        const three = t.terminal(project); three.enter("ccc shell"); await three.sees(/^slow/m,30000);
        three.hangUp(); await delay(500); await quiet();
        writeFileSync(join(project,"mise.toml"),plain["mise.toml"]);
    });
    for (const [what,every,times] of [["a start",170,1],["a start, pressed three times",410,3],["a start with a new container",370,1]]) await t.step("Ctrl+C at any moment of " + what + " leaves nothing, and says nothing wrong",async () => {
        for (let ms = 0, opened = 0; opened < 1 && ms < 8000; ms += every) {
            if (what.endsWith("new container")) run("rm","-f",shop()?.id ?? "none");
            const three = t.terminal(project,{cols:150});
            three.enter("ccc shell"); await three.sees("Checking container",10000);
            await delay(ms);
            const seen = last(three);
            for (let i = 0; i < times; i++) { if (i) await delay(150); three.interrupt(); }
            // Pressed when the shell was just there, it is for that shell, as in any other.
            await until(() => own.test(last(three)) || prompt.test(last(three)),"a prompt",10000);
            await delay(300);
            if (prompt.test(last(three))) { opened++; three.enter("exit"); await back(three); }
            assert.equal(said(three) + (/failed|required|Error/.exec(three.screen())?.[0] ?? ""),"",`${ms} ms, at "${seen}":\n${three.screen()}`);
            await quiet();
            three.close();
        }
    });
    await t.step("a folder that was deleted under the terminal",async () => {
        const gone = join(t.home,"gone"); mkdirSync(gone); await one.run("cd " + gone); rmdirSync(gone);
        const {text,code} = await one.run("ccc shell",10000);
        log("deleted",text);
        assert.notEqual(code,0); assert.match(text,/is no longer there\..*Go to a folder that exists/); assert.doesNotMatch(text,/\n\s+at /);
        await one.run("cd " + project);
    });
    if (engine === "podman") return t.skip("the page and two terminals in one container","the page works with Docker only, see D2");
    const server = await t.serve(project), {open: visit} = await t.browser(), page = await visit(server.url);
    await t.step("the page and two terminals in one container, which somebody stops",async () => {
        await t.session(page,"shop","shell","docker");
        await t.sees(page,/ccc@\S+:\/project\/\S+\$/,undefined,60000);
        await Promise.all([open(one),open(two)]);
        await page.locator(".term:visible").first().click(); await page.keyboard.type("echo 셋 > /tmp/together"); await page.keyboard.press("Enter");
        await delay(500); one.enter("cat /tmp/together"); await one.sees(/^셋$/m,3000);
        await t.picture(page,"together");
        run("stop","-t","2",shop().id);
        await Promise.all([back(one),back(two)]);
        for (const w of [one,two]) assert.match(said(w),/was stopped or removed from outside/);
        await delay(2500); await t.picture(page,"stopped"); log("page",await t.screen(page) + "\n" + await page.evaluate(() => document.body.innerText));
    });
    await t.step("the page opens a shell there again",async () => {
        await t.session(page,"shop","shell","docker");
        await until(() => shop()?.state === "running","the container runs again",60000);
        await t.sees(page,/ccc@\S+:\/project\/\S+\$/,undefined,30000);
        await t.picture(page,"again");
    });
    await server.stop();
    assert.equal(readFileSync(join(project,"sub/a.txt"),"utf8"),"a\n");
});
