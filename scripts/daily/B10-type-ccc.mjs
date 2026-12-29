// B10: `ccc` typed in a project folder, the same session in the page, and every way to leave. Needs Docker with Linux containers
// and the image of this CCC. The first start after a new image builds for a minute or two.
import { strict as assert } from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { join } from "node:path";
import * as claude from "../real-tests/fixtures/claude-model.mjs";
import * as codex from "../real-tests/fixtures/codex-model.mjs";
import { cleanUp, engine } from "./containers.mjs";
import { delay, task, until } from "./kit.mjs";

const run = (...args) => spawnSync(engine,args,{encoding:"utf8",windowsHide:true}), ask = (...args) => execFileSync(engine,args,{encoding:"utf8",windowsHide:true}).trim();

await task("B10","터미널에서 ccc",async t => {
    if (engine === "none") return t.skip("ccc in a container","DAILY_ENGINE is none");
    const info = run("info","--format",engine === "podman" ? "{{.Host.OS}}" : "{{.OSType}} {{.OperatingSystem}}");
    if (info.status !== 0 || !info.stdout.startsWith("linux")) return t.skip("ccc in a container","no " + engine + " with Linux containers on this computer");
    t.env.CCC_RUNTIME = engine;
    // Only an engine of a Linux computer shares its network with the container.
    const guest = process.platform === "linux" && !info.stdout.includes("Desktop") ? "127.0.0.1" : "host.docker.internal";
    // `ccc codex` begins with the picture that the clipboard of this computer holds. Another task can have copied one.
    delete t.env.DISPLAY; delete t.env.WAYLAND_DISPLAY;
    const name = "day" + Math.random().toString(36).slice(2,8), project = t.folder(name,{git:true,files:{"package.json":`{"name":"${name}"}\n`}});
    const container = () => ask("ps","-a","--no-trunc","--filter","name=ccc-" + name,"--format","{{.ID}} {{.State}}").split(" ");
    t.after(() => cleanUp(t.home));
    // Every sign-in of this home leads to the models that stand in. The folder has its name in the container after the first start.
    const account = join(t.home,".ccc/profiles/default");
    const signIn = folder => {
        for (const tool of ["claude","codex"]) mkdirSync(join(account,tool),{recursive:true,mode:0o700});
        const file = join(account,"claude.json"), earlier = existsSync(file) ? JSON.parse(readFileSync(file,"utf8") || "{}") : {};
        writeFileSync(file,JSON.stringify({...earlier,...claude.settled(folder),bypassPermissionsModeAccepted:true}),{mode:0o600});
        writeFileSync(join(account,"claude/settings.json"),JSON.stringify({skipDangerousModePermissionPrompt:true,env:{...claude.environment(t.models.claude.port),ANTHROPIC_BASE_URL:`http://${guest}:${t.models.claude.port}`}}),{mode:0o600});
        writeFileSync(join(account,"codex/config.toml"),codex.settings(t.models.codex.port,folder).replace("127.0.0.1",guest),{mode:0o600});
    };

    const window = (size = {cols:110,rows:32}) => t.terminal(project,size);
    /** A computer that has more to do than it can gets as much longer. */
    const load = () => Math.max(1,loadavg()[0] / cpus().length);
    /** Waits for what a start ends with. A person who sees nothing new for 10 s thinks that it hangs. */
    async function starts(terminal, wanted, limit = 10_000) {
        let last = "", at = Date.now(), longest = 0, after = "";
        for (;; await delay(100)) {
            const now = terminal.screen(), quiet = Date.now() - at;
            if (quiet > longest) { longest = quiet; after = last.split("\n").at(-1); }
            if (wanted.test(now)) break;
            if (now !== last) { last = now; at = Date.now(); }
            if (quiet > limit * load()) throw new Error(quiet / 1000 + " s without anything new on the screen");
        }
        console.log(`     longest pause ${(longest / 1000).toFixed(1)} s after "${after}", load ${load().toFixed(1)} per core`);
        assert.doesNotMatch(terminal.screen(),/^ +at .+:\d+:\d+\)?$|WARNING|[a-f0-9]{64}/m,"no warning, stack or ID on the way");
    }
    // A Ctrl+C more, while ccc ends, stands before the prompt.
    const prompt = /ccc@\S+:\S+\$ *$/, back = /(?:^|\n)(?:\^C)*(?:bash-\S+[$#]|\S*%|PS .*>) *$/;
    const left = terminal => terminal.sees(back,10_000 * load());
    /** Nothing may be left of the sessions: no running container, no lock, no program and no file of CCC in the project. */
    async function gone(patience = 20_000) {
        await until(() => container()[1] === "exited","the container is stopped",patience * load());
        const locks = join(t.home,".ccc/run/locks");
        await until(() => !(existsSync(locks) ? readdirSync(locks) : []).some(f => f.startsWith(name) && f.endsWith(".lock")),"no lock of a session",5000);
        await until(() => !t.running().some(p => p.command.includes(container()[0]) || p.command.includes(`ccc-${name}`)),"no docker client",5000);
        await until(() => !readdirSync(project).some(f => f.startsWith(".ccc")),"no file of CCC in the project",5000);
    }
    const talk = async (terminal, text) => { terminal.type(text); await delay(400); terminal.enter(); };

    const server = await t.step("ccc agent serve",() => t.serve(project));
    const {open} = await t.browser(), page = await open(server.url), stage = page.locator(".term-screen:not([hidden])");
    /** The person clicks the project and then the session, as the list of the project shows it: an agent goes by the first words. */
    const look = async title => {
        await page.locator(".tree .project").filter({hasText:name}).first().click();
        const list = page.getByRole("button",{name:"스레드 목록"});
        if (await list.isVisible()) await list.click();
        await page.getByText(title,{exact:true}).last().click();
    };
    const answer = text => page.getByText("답: " + text,{exact:true}), say = async (title, text) => {
        await page.getByPlaceholder(title + "에 말하기",{exact:true}).click();
        await page.keyboard.insertText(text);
        await page.keyboard.press("Enter");
    };

    await t.step("the image is ready for this user: a new one takes longer, and ccc says so",async () => {
        const other = t.terminal(t.folder("first",{files:{"mise.toml":"[tools]\n"}})), from = Date.now(), {text,code} = await other.run("ccc pwd",600_000);
        assert.equal(code,0,text); if (Date.now() - from > 30_000 * load()) assert.match(text,/only once.*this can take/);
        other.close();
    });
    let one = window();
    await t.step("ccc shell starts in the folder of the project",async () => {
        one.enter("ccc shell");
        await one.sees("Create mise.toml?",10000);
        one.enter();
        await starts(one,prompt);
        one.enter("echo from-shell > made-here && pwd");
        const [,folder] = await one.sees(/\n(\/project\/\S+)\n/);
        assert.equal(readFileSync(join(project,"made-here"),"utf8"),"from-shell\n");
        signIn(folder);
    });
    await t.step("the page shows the same shell, and both can type",async () => {
        await look("터미널 1");
        await t.sees(page,"echo from-shell");
        await t.picture(page,"shell");
        // The terminal has the input. The page says so and takes it with one press.
        await page.getByRole("button",{name:"여기서 입력하기"}).click();
        await stage.click();
        await page.keyboard.type("echo from-page-$((40+2))");
        await page.keyboard.press("Enter");
        await one.sees("from-page-42",5000);
        one.enter("echo back-$((40+3))");
        await t.sees(page,"back-43",undefined,5000);
    });
    await t.step("the shell follows the size of the window that types",async () => {
        one.resize(77,21);
        one.enter("stty size");
        await one.sees(/\n21 77\n/,5000);
        await t.picture(page,"shell-small");
    });
    await t.step("Ctrl+D ends the shell, and nothing is left",async () => { one.type("\x04"); await left(one); await gone(); });
    await t.picture(page,"shell-ended");

    await t.step("ccc claude talks in the terminal and in the page",async () => {
        one.resize(110,32);
        one.enter("clear; ccc claude");
        await starts(one,/❯/);
        await delay(1000);
        await talk(one,"안녕 터미널");
        await one.sees("답: 안녕 터미널");
        await look("안녕 터미널");
        await answer("안녕 터미널").waitFor();
        await say("안녕 터미널","안녕 화면");
        await answer("안녕 화면").waitFor();
        await one.sees("답: 안녕 화면");
        assert.equal(await answer("안녕 화면").count(),1);
        await t.picture(page,"claude");
    });
    await t.step("/exit ends Claude, and nothing is left",async () => { await talk(one,"/exit"); await left(one); await gone(); });
    await t.picture(page,"claude-ended");
    await t.step("ccc --continue brings the talk back, and Ctrl+C twice ends it",async () => {
        one.enter("clear; ccc --continue");
        await starts(one,/답: 안녕 화면/);
        await look("Claude 3");
        await answer("안녕 화면").waitFor();
        await t.picture(page,"continued");
        one.interrupt();
        await delay(400);
        one.interrupt();
        await left(one);
        await gone();
    });
    await t.step("ccc codex answers, and Ctrl+C ends it",async () => {
        one.enter("clear; ccc codex");
        await starts(one,/›/,30_000);
        await delay(1500);
        await talk(one,"안녕 코덱스");
        await one.sees("답: 안녕 코덱스");
        await look("안녕 코덱스");
        await answer("안녕 코덱스").waitFor();
        await say("안녕 코덱스","화면에서 코덱스");
        await answer("화면에서 코덱스").waitFor();
        await one.sees("답: 화면에서 코덱스");
        await t.picture(page,"codex");
        for (let i = 0; i < 3 && !back.test(one.screen()); i++) { one.interrupt(); await delay(700); }
        await left(one);
        await gone();
    });
    await t.step("a closed window leaves the session in the page, which ends it",async () => {
        one.enter("clear; ccc");
        await starts(one,/❯/);
        one.hangUp();
        await delay(3000);
        assert.equal(container()[1],"running");
        await look("Claude 5");
        await say("Claude 5","아직 있니");
        await answer("아직 있니").waitFor();
        await t.picture(page,"window-closed");
        await page.getByRole("button",{name:"스레드 더보기"}).click();
        // The state beside it changes to this meanwhile, and the menu stays.
        await page.getByText("실행 중",{exact:true}).last().waitFor({timeout:10_000});
        await page.getByRole("menuitem",{name:"닫기"}).click();
        await page.getByRole("dialog").getByRole("button",{name:"닫기"}).click();
        // The page can take it back for half a minute.
        await gone(60_000);
    });
    const two = window(), three = window();
    await t.step("two terminals share the container until the last one leaves",async () => {
        two.enter("ccc shell");
        three.enter("ccc shell");
        await Promise.all([starts(two,prompt),starts(three,prompt)]);
        two.enter("touch /tmp/shared");
        await delay(500);
        three.enter("ls /tmp/shared");
        await three.sees(/\n\/tmp\/shared\n/,5000);
        two.enter("exit");
        await left(two);
        assert.equal(container()[1],"running");
        three.enter("echo still-$((1+1))");
        await three.sees("still-2",5000);
        three.enter("exit");
        await left(three);
        await gone();
    });
    await t.step("without a server a closed window ends everything",async () => {
        await server.stop();
        two.enter("clear; ccc shell");
        await starts(two,prompt);
        two.hangUp();
        await gone(30_000);
    });
    await t.step("a window closed during the start leaves nothing",async () => {
        const four = window();
        four.enter("ccc shell");
        await four.sees("Starting the stopped container...");
        four.hangUp();
        await gone(60_000);
    });
});
