// A2: a newer CCC is installed while the server, a shell and Claude run, and applied in the page. Then back to the older one, and removed.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { accessSync, constants, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, join, relative, resolve, sep } from "node:path";
import { rebuildPage } from "../real-tests/system-page-build.mjs";
import { alive, task, until, windows } from "./kit.mjs";

const {show,sessions} = createRequire(import.meta.url)("../real-tests/page-moves.cjs");
const root = resolve(import.meta.dirname,"../.."), old = JSON.parse(readFileSync(join(root,"package.json"),"utf8")).version, next = old.replace(/\d+$/,n => String(Number(n) + 1));

/** The package that npm would download, and one of the next release: other version numbers and other page files. */
function pack(target, version) {
    let folder = root;
    if (version !== old) {
        folder = join(target,"source");
        cpSync(root,folder,{recursive:true,filter:path => !relative(root,path).split(sep).some(part => part === "node_modules" || part === ".git" || part === "results")});
        execFileSync(process.execPath,[join(folder,"scripts/set-release-version.mjs"),version]);
        const file = join(folder,"dist/utils.js"), text = readFileSync(file,"utf8");
        assert(text.includes(`"${old}"`));
        writeFileSync(file,text.replaceAll(`"${old}"`,`"${version}"`));
        rebuildPage(join(folder,"dist/web/assets"),version);
    }
    execFileSync(windows ? "npm.cmd" : "npm",["pack","--ignore-scripts","--pack-destination",windows ? `"${target}"` : target],{cwd:folder,shell:windows,stdio:"pipe"});
    return join(target,`claude-code-container-${version}.tgz`);
}

await task("A2","쓰는 중에 업데이트",async t => {
    // npm installs into the folder of the user, not into the one that the other tasks share.
    const prefix = windows ? join(t.env.APPDATA,"npm") : join(t.home,".npm-global"), downloads = join(t.home,"Downloads"), project = t.folder("가게 shop",{git:true,files:{"count.mjs":"let i = 0;\nsetInterval(() => console.log(\"n\" + ++i),500);\n"}});
    for (const folder of [prefix,downloads]) mkdirSync(folder,{recursive:true});
    const path = Object.keys(t.env).find(n => n.toUpperCase() === "PATH"), [,...others] = t.env[path].split(delimiter);
    t.env[path] = [windows ? prefix : join(prefix,"bin"),...others].join(delimiter);
    t.settleClaude(project);
    // How this computer reaches the registry of npm is its own business, and not that of CCC.
    const network = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(npm_config_|HTTPS?_PROXY$|NO_PROXY$|NODE_EXTRA|SSL_CERT)/i.test(name)));
    const packages = {[old]:pack(downloads,old),[next]:pack(downloads,next)};
    const terminal = t.terminal(t.home,{env:{...network,npm_config_prefix:prefix,npm_config_update_notifier:"false"}});
    const install = async version => {
        const {text,code} = await terminal.run(`npm install -g --allow-scripts=node-pty "${packages[version]}"`,300000);
        assert.equal(code,0,text);
        assert.doesNotMatch(text,/npm error/i);
        assert.equal((await terminal.run("ccc --version")).text,version);
    };

    if (!windows) {
        const writable = (() => { try { accessSync("/usr/local/bin",constants.W_OK); return true; } catch { return false; } })();
        if (writable) t.skip("installing from source without the right to write","this user may write to /usr/local/bin");
        else await t.also("installing from source says what to type without the right to write",async () => {
            const source = t.terminal(root,{rows:20}), {text,code} = await source.run("npm run install:global -- --skip-image");
            assert.notEqual(code,0);
            assert.match(text,/\/usr\/local\/bin/);
            assert.match(text,/sudo .*npm run install:global -- --skip-image/);
            source.close();
        });
    }
    await t.step("npm installs " + old,() => install(old));
    const server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const {open} = await t.browser(), page = await open(server.url);
    const log = page.getByRole("log",{name:"대화"}), field = page.locator(".term").getByLabel("세션에 할 말"), panel = page.locator(".sys-panel");
    const say = async text => { await field.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); await log.getByText("답: " + text).waitFor(); };
    const settings = async () => {
        await page.locator("#settings").click();
        const entry = page.locator('.sections [data-section="system"]');
        await entry.waitFor({state:"attached"});
        if (await entry.evaluate(e => Boolean(e.closest("details:not([open])")))) await page.locator(".sections summary").click();
        await entry.click();
        await panel.getByText("실행 시간").waitFor();
    };
    const versionShown = () => panel.locator("dt",{hasText:/^버전$/}).locator("+ dd").textContent();

    const shell = await t.step("a shell counts",async () => {
        await t.session(page,"가게 shop","shell");
        await until(async () => (await t.screen(page)).trim(),"the prompt of the shell");
        await page.keyboard.type("node count.mjs\n");
        await t.sees(page,"n3");
        return (await sessions(page)).find(s => s.refs.runtime === "shell").id;
    });
    const talk = await t.step("Claude answers",async () => {
        await t.session(page,"가게 shop","claude");
        await say("안녕");
        return (await sessions(page)).find(s => s.refs.runtime === "claude").id;
    });
    const pids = async () => (await sessions(page)).map(s => [s.id,s.pid]).sort(), before = await pids();
    assert(before.length === 2 && before.every(([,pid]) => alive(pid)));

    /** Both sessions are the same processes, and both views show them. Ends at the talk. */
    const goOn = async () => {
        assert.deepEqual(before.filter(([,pid]) => !alive(pid)),[],"the programs of the sessions run");
        assert.deepEqual(await pids(),before);
        await show(page,shell);
        const count = async () => Number(/n(\d+)\s*$/.exec(await t.screen(page))?.[1] ?? 0), from = await until(count,"the shell on the page",10000);
        await until(async () => await count() > from + 1,"the shell counts on",10000);
        await show(page,talk);
        await log.getByText("답: 안녕",{exact:true}).waitFor();
    };
    const update = async (version, name) => {
        const words = [`${version}에 보낼 글`,"둘째 줄 " + version], typed = words.join("\n");
        await t.step(`npm installs ${version} while words are typed but not sent`,async () => {
            await show(page,talk);
            await field.click();
            await page.keyboard.insertText(typed);
            await install(version);
            await goOn();
            assert.equal(await field.inputValue(),typed);
        });
        await t.step("the page offers " + version,async () => {
            await settings();
            await panel.getByText(`CCC ${version} 설치됨`).waitFor({timeout:10000});
            await t.picture(page,name + "-offered");
        });
        await t.step("a cancelled question changes nothing",async () => {
            const {pid} = t.server().identity;
            await panel.getByRole("button",{name:"다시 시작해서 적용"}).click();
            await page.locator("dialog[open]").getByRole("button",{name:"취소"}).click();
            await page.locator("dialog[open]").waitFor({state:"detached"});
            assert.equal(t.server().identity.pid,pid);
        });
        await t.step(`"다시 시작해서 적용" brings ${version}`,async () => {
            await panel.getByRole("button",{name:"다시 시작해서 적용"}).click();
            // Many people press everything twice.
            await page.locator("dialog[open]").getByRole("button",{name:"다시 시작",exact:true}).dblclick();
            await panel.getByText("다시 시작하는 중입니다").waitFor({timeout:1000});
            await panel.getByText("서버를 다시 시작했습니다").waitFor({timeout:10000});
            await t.picture(page,name + "-applied");
            assert.equal(await versionShown(),version);
            assert.equal(await panel.getByText("설치됨").isVisible(),false);
        });
        await t.step("the sessions go on and the words are there, with " + version,async () => {
            await goOn();
            assert.equal(await field.inputValue(),typed);
        });
        const reload = page.getByRole("button",{name:"새 버전으로 새로고침"});
        await t.step("the page loads itself again without a question, and the words are still there",async () => {
            let asked = "";
            const answer = dialog => { asked = dialog.type(); void dialog.accept(); };
            page.on("dialog",answer);
            await Promise.all([page.waitForEvent("load"),reload.click()]);
            page.off("dialog",answer);
            assert.equal(asked,"");
            await goOn();
            await until(async () => await field.inputValue() === typed,"the words come back",10000);
            assert.equal(await reload.isVisible(),false);
            await t.picture(page,name + "-reloaded");
        });
        await t.step("the words are sent once, and stay after one more reload",async () => {
            await field.click();
            await page.keyboard.press("Enter");
            await log.getByText("답: " + words[1]).waitFor();
            assert.equal(t.said.claude.filter(m => m.text.includes(words[0])).length,1);
            await page.reload();
            await goOn();
            await log.getByText("답: " + words[1]).waitFor();
            assert.equal(await field.inputValue(),"");
        });
    };
    await update(next,"newer");
    await update(old,"older");
    await t.step("the server ends with Ctrl+C",() => server.stop());
    await t.step("removed with npm, ~/.ccc stays",async () => {
        const {text,code} = await terminal.run("npm uninstall -g claude-code-container",120000);
        assert.equal(code,0,text);
        assert.equal(existsSync(join(prefix,windows ? "ccc.cmd" : "bin/ccc")),false);
        assert.notEqual((await terminal.run("ccc --version")).code,0);
        assert(existsSync(join(t.home,".ccc/server/projects.json")));
    });
    await t.step("installed once more, the project and the sessions are there",async () => {
        await install(old);
        const again = await t.serve(project);
        await page.goto(again.url);
        await goOn();
        await again.stop();
    });
});
