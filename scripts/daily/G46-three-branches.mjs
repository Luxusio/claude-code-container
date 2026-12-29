// G46: three branches of one project at once, each in a container of its own: two from terminals and one from the page. In each Claude works and has a dev server.
// Nothing may reach the container of another branch, and no commit may get lost.
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import * as claude from "../real-tests/fixtures/claude-model.mjs";
import { gitIn, gitOf } from "./git-page.mjs";
import { delay, task, until } from "./kit.mjs";
import { cleanUp, containers, engine, newImage, run } from "./containers.mjs";

/** The user tells it a command. A server stays behind while the talk goes on. */
const model = ({text,results,use}) => {
    const [,kind,command] = /(시켜|켜 둬): (.+)/.exec(text) ?? [];
    return command && !results.length ? [use("Bash",{command,description:"맡은 일",...kind === "켜 둬" ? {run_in_background:true} : {}})] : undefined;
};
/** As dev servers do, it takes the next port when its own is taken. It says of which branch it is. */
const dev = `import { createServer } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
const server = createServer((q, r) => r.end(readFileSync("branch.txt", "utf8"))), listen = port => server.once("error", () => listen(port + 1)).listen(port, "127.0.0.1", () => writeFileSync("address.log", "http://127.0.0.1:" + server.address().port));
listen(Number(process.argv[2]));
`;

await task("G46","세 브랜치를 세 컨테이너에서 한꺼번에",async t => {
    if (process.platform !== "linux" || engine !== "docker") return void t.skip("all","needs Docker whose files and network are the ones of this computer");
    t.env.CCC_RUNTIME = engine;
    const project = t.folder("shop",{git:true,files:{"mise.toml":"[tools]\n","dev.mjs":dev,"branch.txt":"main\n",".gitignore":"address.log\nlong.log\n","menu.md":"# 메뉴\n"}}), at = branch => branch === "main" ? project : join(t.home,"shop--" + branch);
    const all = ["feature-a","feature-b","feature-c"], port = 21000 + process.pid % 20000;
    // Where the engine allows it, CCC attaches the project folder after the start, and then the engine does not name it among the mounts.
    const of = branch => containers(t.home).find(c => c.labels["ccc.project.path"] === at(branch));
    const log = (what, text) => console.log("--- " + what + "\n" + text.split("\n").filter(l => !/^mise (?:WARN|ERROR)/.test(l)).join("\n"));
    t.after(() => cleanUp(t.home));
    // Docker that nobody can reach: every command says what the real one says then. Which engine is chosen, it knows all the same.
    const bin = join(t.home,"bin"), gone = join(t.home,"docker-is-gone"), real = execFileSync("sh",["-c","command -v docker"],{env:t.env,encoding:"utf8"}).trim();
    mkdirSync(bin);
    writeFileSync(join(bin,"docker"),`#!/bin/sh\ncase " $* " in *' context '*|*' --version '*) ;; *) [ ! -e '${gone}' ] || { echo 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?' >&2; exit 1; }; esac\nexec '${real}' "$@"\n`,{mode:0o755});
    t.env.PATH = bin + ":" + t.env.PATH;

    const main = t.terminal(project,{cols:170}), last = one => one.screen().split("\n").at(-1), prompt = /^.*ccc@\S+:\/project\/\S+\$ ?$/, own = /bash-\S*[$#] ?$/;
    const inside = one => until(() => prompt.test(last(one)),"a prompt in the container",60000), back = (one, ms = 10000) => until(() => own.test(last(one)),"the own shell again",ms);
    const ccc = async (words, ms = 60000) => { await main.run("clear"); const said = await main.run("ccc " + words,ms); log("ccc " + words + " -> " + said.code,said.text); assert.doesNotMatch(said.text,/^\s+at .*:\d+/m); return said; };
    /** Claude offers its auto mode once in a new home. */
    const offer = "Make auto mode your default", ready = async one => { await one.sees(/bypass permissions on|for shortcuts|Make auto mode your default/,60000); await delay(2000); if (one.screen().includes(offer)) { one.type("\x1b"); await until(() => !one.screen().includes(offer),"the offer goes",10000); await delay(500); } };
    const say = async (one, text) => { one.type(text); await delay(400); one.enter(); };
    const ids = () => Object.fromEntries(all.map(b => [b,of(b)]).map(([b,c]) => [b,c && c.id + " " + c.state]));
    const served = async branch => { const address = await until(() => { try { return readFileSync(join(at(branch),"address.log"),"utf8"); } catch { return ""; } },"the server of " + branch); return (await (await fetch(address)).text()).trim(); };
    const windows = {};

    await t.step("two branches at the same moment, then Claude is ready in both",async () => {
        const [a,b] = await Promise.all(["feature-a","feature-b"].map(b => t.terminal(project,{cols:170}).run(`ccc @${b} pwd`,90000)));
        log("a",a.text); log("b",b.text); assert.equal(a.code,0); assert.equal(b.code,0);
        const profile = join(t.home,".ccc/profiles/default"), file = join(profile,"claude.json"), known = existsSync(file) ? JSON.parse(readFileSync(file,"utf8")) : {};
        // The user has worked with Claude there before.
        const folders = [a,b].map(x => x.text.split("\n").at(-1));
        writeFileSync(file,JSON.stringify({...known,...claude.settled(folders[0]),projects:Object.assign({},...folders.map(f => claude.settled(f).projects))}));
        writeFileSync(join(profile,"claude/settings.json"),JSON.stringify({skipDangerousModePermissionPrompt:true}));
        for (const b of ["feature-a","feature-b"]) { windows[b] = t.terminal(project,{cols:170}); windows[b].enter("ccc @" + b); }
        await Promise.all(Object.values(windows).map(ready));
        log("window a",windows["feature-a"].screen());
    });
    const server = await t.serve(project), {open} = await t.browser(), page = await open(server.url), field = page.locator(".term:visible").getByLabel("세션에 할 말"), talk = page.getByRole("log",{name:"대화"}), dialog = page.locator("dialog[open]");
    const tell = async text => { await field.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
    await t.step("the third is made on the page, with Claude in its container",async () => {
        const git = await gitOf(page,"shop");
        await git.menu("shop","새 작업 사본"); await git.sheet.locator("input").first().fill("feature-c"); await git.press("만들기").click(); await git.done(); await git.row("shop--feature-c").waitFor();
        await t.picture(page,"01-copies");
        await t.session(page,"shop","claude","docker",at("feature-c"));
        await delay(1500); await t.picture(page,"02-starting");
        await t.sees(page,"Trust this repository",undefined,60000);
        await delay(1000); await page.locator(".term:visible .xterm-helper-textarea").focus(); await page.keyboard.press("ArrowDown"); await t.sees(page,"❯ Yes, I trust",undefined,5000); await t.picture(page,"02-trust"); await page.keyboard.press("Enter");
        await field.waitFor({timeout:30000}); await tell("안녕"); await talk.getByText("답: 안녕").waitFor({timeout:30000}); await t.picture(page,"03-c");
        assert.equal(new Set(all.map(b => of(b)?.id)).size,3); assert.ok(all.every(b => of(b)));
    });
    const order = async (branch, text) => { if (branch === "feature-c") await tell(text); else await say(windows[branch],text); };
    await t.step("Claude commits in each, and starts a server on the same port",async () => {
        for (const b of all) await order(b,`시켜: echo ${b} > branch.txt && echo ${b} > ${b}.md && git add -A && git commit -qm "일 ${b}" && hostname > /tmp/who`);
        for (const b of all) await until(() => t.git(project,"log","-1","--format=%s",b) === "일 " + b,"the commit of " + b,20000);
        await delay(2500);
        for (const b of all) await order(b,`켜 둬: node dev.mjs ${port}`);
        for (const b of all) assert.equal(await served(b),b);
        log("addresses",all.map(b => readFileSync(join(at(b),"address.log"),"utf8")).join(" "));
        await t.picture(page,"04-server");
    });
    const second = t.terminal(project,{cols:170});
    await t.also("a second terminal installs a tool in one of them, and only there",async () => {
        second.enter("clear; ccc @feature-a shell"); await inside(second);
        second.enter("clear; printf '#!/bin/sh\\necho mine\\n' > ~/.local/bin/mytool; chmod +x ~/.local/bin/mytool; mytool"); await second.sees(/^mine$/m,5000);
        for (const b of all) {
            assert.equal(run("exec",of(b).id,"sh","-c","ls /home/ccc/.local/bin").split("\n").includes("mytool"),b === "feature-a",b);
            assert.match(run("exec",of(b).id,"cat","/tmp/who"),new RegExp("^ccc-shop--" + b + "-"));
        }
    });
    await t.also("status tells the three apart",async () => { const {text} = await ccc("status"); for (const b of all) assert.match(text,new RegExp("shop--" + b)); await ccc("@"); });
    await t.also("stop of one says that it is open, and with force ends only that one",async () => {
        const before = ids(), refused = await ccc("@feature-b stop"); assert.notEqual(refused.code,0); assert.deepEqual(ids(),before);
        const {code} = await ccc("@feature-b stop --force"); assert.equal(code,0);
        await back(windows["feature-b"]); log("window b",windows["feature-b"].screen());
        const after = ids(); assert.match(after["feature-b"],/exited/); assert.equal(after["feature-a"],before["feature-a"]); assert.equal(after["feature-c"],before["feature-c"]);
        assert.equal(await served("feature-a"),"feature-a"); assert.equal(await served("feature-c"),"feature-c");
    });
    await t.also("another image comes meanwhile: all go on in their own containers",async () => {
        const image = run("image","inspect","ccc","--format","{{.Id}}"), before = ids(); let built;
        try {
            newImage(); built = run("image","inspect","ccc","--format","{{.Id}}");
            const b = windows["feature-b"]; b.enter("clear; ccc @feature-b --continue"); await ready(b); log("b again",b.screen());
            await b.sees("일 feature-b",5000);
            const third = t.terminal(project,{cols:170}), said = await third.run("ccc @feature-a cat /tmp/who",60000); log("a joined",said.text);
            assert.equal(ids()["feature-a"],before["feature-a"]); assert.equal(ids()["feature-c"],before["feature-c"]); assert.equal(of("feature-b").id,before["feature-b"].split(" ")[0]);
            await say(b,`시켜: echo 둘 >> feature-b.md && git commit -qam "둘째 b"`); await until(() => t.git(project,"log","-1","--format=%s","feature-b") === "둘째 b","the commit",15000);
        } finally { run("tag",image,"ccc"); if (built) t.after(() => run("rmi",built)); }
    });
    await t.also("Docker is said to be gone: every command says what to do, and nothing changes",async () => {
        const before = ids(), a = windows["feature-a"];
        writeFileSync(gone,"");
        try {
            for (const words of ["status","@feature-a shell","@feature-b stop --force","@feature-a rm","@"]) { const {code,text} = await ccc(words,20000); if (words !== "@") { assert.notEqual(code,0,words); assert.match(text,words.endsWith("rm") ? /still open in another terminal or on the CCC page/ : /Start Docker/); } }
            assert.ok(existsSync(join(at("feature-a"),"feature-a.md")));
            const other = t.terminal(project); other.enter("ccc @feature-b"); await delay(5000); log("start without",other.screen());
            await say(a,"시켜: echo ohne >> long.log"); await until(() => existsSync(join(at("feature-a"),"long.log")),"Claude goes on",10000);
            second.enter("exit"); await back(second,20000); log("exit of the second terminal without Docker",second.screen());
            await t.moves.newSession(page,"shop"); await dialog.getByText("Docker가 꺼져 있거나 응답하지 않아 이 컴퓨터를 골랐습니다.").waitFor({timeout:10000}); await t.picture(page,"05-gone");
        } finally { rmSync(gone); if (await dialog.count()) await dialog.getByRole("button",{name:"취소"}).click(); }
        assert.deepEqual(ids(),before);
        await t.moves.newSession(page,"shop"); await dialog.getByText(/^Docker에서 실행/).filter({visible:true}).first().waitFor({timeout:10000}); await t.picture(page,"06-back");
        await dialog.getByRole("button",{name:"취소"}).click(); await dialog.waitFor({state:"detached"});
    });
    /** The page has the sessions of closed windows. Those from before the server started have no talk there. */
    const inPage = async branch => { const row = (await t.moves.sessions(page)).filter(s => s.state === "running" && s.refs?.runtime === "claude" && JSON.stringify(s).includes(at(branch))).at(-1); assert.ok(row,branch); await t.moves.show(page,row.id); await page.getByText(/bypass permissions on|둘째 b/).filter({visible:true}).first().waitFor(); await delay(500); };
    const end = async () => {
        await page.getByRole("button",{name:"더보기"}).last().click(); await page.locator("[popover]:popover-open").getByText("닫기",{exact:true}).click();
        await dialog.waitFor({timeout:1500}).catch(() => undefined); if (await dialog.count()) await dialog.getByRole("button",{name:"닫기",exact:true}).last().click();
    };
    await t.also("a window is closed by its cross while Claude works: Claude finishes, and the page and the second terminal go on",async () => {
        const a = windows["feature-a"];
        if (!prompt.test(last(second))) { second.enter("clear; ccc @feature-a shell"); await inside(second); }
        await say(a,'시켜: for i in $(seq 12); do echo $i >> long.log; sleep 1; done; echo late >> feature-a.md; git commit -qam "늦은 일"'); await delay(4000);
        a.hangUp(); await delay(1000);
        second.enter("clear; tail -1 long.log; cat /tmp/who"); await second.sees(/^ccc-shop--feature-a-/m,3000);
        await until(() => t.git(project,"log","-1","--format=%s","feature-a") === "늦은 일","the commit of the closed window",15000);
        second.enter("exit"); await back(second); assert.match(of("feature-a").state,/running/);
        await inPage("feature-a"); await t.picture(page,"07-a-on-the-page");
        await page.getByRole("button",{name:"여기서 입력하기"}).click(); await delay(500); await page.keyboard.insertText('시켜: echo drei >> feature-a.md && git commit -qam "둘째 a"'); await delay(400); await page.keyboard.press("Enter"); await until(() => t.git(project,"log","-1","--format=%s","feature-a") === "둘째 a","the commit",15000);
    });
    await t.also("the page ends the session of a closed window: only its container stops",async () => {
        const before = ids(); windows["feature-b"].hangUp(); await delay(2000); assert.deepEqual(ids(),before);
        const refused = await ccc("@feature-b rm"); assert.notEqual(refused.code,0); assert.match(refused.text,/A session of this workspace is still open in another terminal or on the CCC page/); assert.ok(existsSync(at("feature-b")));
        await inPage("feature-b"); await end(); await t.picture(page,"08-b-ended");
        // The page can take it back for half a minute.
        await until(() => /exited/.test(of("feature-b").state),"the container of b stops",60000);
        const after = ids(); assert.equal(after["feature-a"],before["feature-a"]); assert.equal(after["feature-c"],before["feature-c"]);
    });
    await t.also("the branches come back into main",async () => {
        for (const b of all) { const {text,code} = await main.run(`git merge --no-edit -X theirs ${b}`); log("merge " + b,text); assert.equal(code,0); }
        const subjects = t.git(project,"log","--format=%s"); for (const s of ["일 feature-a","일 feature-b","일 feature-c","늦은 일","둘째 a","둘째 b"]) assert.ok(subjects.includes(s),s);
    });
    await t.also("removing the copies takes their containers, and only those",async () => {
        const open = await ccc("@feature-a rm"); assert.notEqual(open.code,0); assert.ok(existsSync(at("feature-a")));
        // What Git ignores exists only there, so it is named first.
        const kept = await ccc("@feature-b rm"); assert.notEqual(kept.code,0); assert.match(kept.text,/address\.log/); for (const b of ["feature-a","feature-b"]) for (const f of ["address.log","long.log"]) rmSync(join(at(b),f),{force:true});
        const before = ids(), {code} = await ccc("@feature-b rm"); assert.equal(code,0); assert.equal(existsSync(at("feature-b")),false);
        assert.deepEqual(ids(),{...before,"feature-b":undefined});
        await inPage("feature-a"); await end(); await until(() => /exited/.test(of("feature-a").state),"a stops",60000);
        assert.equal((await ccc("@feature-a rm")).code,0); assert.equal(of("feature-a"),undefined); assert.equal(ids()["feature-c"],before["feature-c"]);
    });
    await t.also("the copy of the page goes on the page",async () => {
        const git = gitIn(page); await page.locator(".tree .project").filter({hasText:"shop"}).click(); await delay(1000); await t.picture(page,"09-git");
        await git.panel.getByText("브랜치",{exact:true}).last().click(); await delay(1000); await t.picture(page,"10-branches"); await git.menu("shop--feature-c","제거"); await git.sheet.getByText(/컨테이너가 계속 실행 중입니다/).first().waitFor({timeout:10000}); await t.picture(page,"11-remove");
        await git.press("실행 환경 열기").click(); await delay(1500); await t.picture(page,"12-environments");
        await page.locator("[data-key=stop]").click(); await delay(800); await t.picture(page,"13-stop"); await dialog.getByRole("button",{name:/중지/}).last().click();
        await until(() => /exited/.test(of("feature-c").state),"the container of c stops",30000); await delay(1500); await t.picture(page,"14-stopped");
        await page.locator(".tree .project").filter({hasText:"shop"}).click(); await git.menu("shop--feature-c","제거"); await git.sheet.getByText(/address\.log/).first().waitFor({timeout:10000}); await t.picture(page,"15-remove-again"); assert.match(await git.sheet.innerText(),/address\.log[^]*멈춘 컨테이너도 함께 지웁니다[^]*ccc-shop--feature-c-/);
        await git.sheet.getByRole("checkbox").click(); await git.press("제거").click(); await git.done(); await until(() => !existsSync(at("feature-c")),"the folder goes",10000); await delay(1500); await t.picture(page,"16-removed");
        assert.deepEqual(containers(t.home),[]); assert.equal(t.git(project,"log","-1","--format=%s","feature-c"),"일 feature-c");
    });
    await server.stop();
},{claude:model});
