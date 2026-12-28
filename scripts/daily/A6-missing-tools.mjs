// A6: computers on which Git, Docker, Claude or Codex is missing, switched off, signed out, old or broken: `ccc` and the page say what is
// missing and what to do, the rest works, and a tool that is installed meanwhile is found without starting CCC again.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, delimiter, dirname, join } from "node:path";
import { task, until, windows } from "./kit.mjs";

process.env.PW ||= join(process.env.DAILY_TOOLS,"node_modules/playwright-core");
const require = createRequire(import.meta.url), {newSession} = require("../real-tests/page-moves.cjs"), {choose} = require("../real-tests/web-support.cjs");
const name = "가게 shop", endings = windows ? [".exe",".cmd",".com",".bat"] : [""];
const holds = (folder, tool) => endings.some(e => existsSync(join(folder,tool + e)));

await task("A6","도구가 없을 때",async t => {
    const project = t.folder(name,{git:true,files:{"읽어보기.md":"# 가게\n"}});
    t.settleClaude(project);
    t.settleCodex(project);
    // Windows adds the folders of the registry to PATH again, and this computer has everything there.
    if (windows) t.env.CCC_PROGRAM_FOLDERS = "given";
    const path = Object.keys(t.env).find(n => n.toUpperCase() === "PATH"), real = t.env[path].split(delimiter).filter(Boolean);
    let count = 0;
    /** From now on this computer has every program but these. */
    function without(...tools) {
        const base = join(dirname(t.home),"programs" + ++count);
        mkdirSync(base);
        if (windows) {
            // A program there finds its own files beside it, so its folder comes back as a whole, through a link that PATH names already.
            const gone = real.filter(f => tools.some(tool => holds(f,tool))), link = f => join(base,String(gone.indexOf(f)));
            t.env[path] = real.map(f => gone.includes(f) ? join(link(f),basename(f)) : f).join(delimiter);
            return {install(tool) { for (const f of gone) if (holds(f,tool) && !existsSync(link(f))) symlinkSync(dirname(f),link(f),"junction"); }};
        }
        const from = [...real,"/usr/sbin","/sbin"].filter(existsSync);
        for (const folder of from) for (const file of readdirSync(folder))
            if (!tools.includes(file) && !existsSync(join(base,file))) try { symlinkSync(join(folder,file),join(base,file)); } catch { /* a broken link of the same name */ }
        t.env[path] = base;
        return {
            install(tool) { rmSync(join(base,tool),{force:true}); symlinkSync(join(from.find(f => holds(f,tool)),tool),join(base,tool)); },
            /** A tool that is there, but not as it should be. */
            damaged(tool, script) { rmSync(join(base,tool),{force:true}); writeFileSync(join(base,tool),"#!/bin/sh\n" + script + "\n"); chmodSync(join(base,tool),0o755); },
        };
    }
    /** What `ccc` says when it cannot do something: words, no stack and nothing of the system. */
    async function refused(command, expected, env) {
        const terminal = t.terminal(project,{env}), {text,code} = await terminal.run(command);
        terminal.close();
        assert.notEqual(code,0,command);
        assert.match(text,expected);
        assert.doesNotMatch(text,/^\s+at |ENOENT|node:internal|\[object/m,command);
        return text;
    }
    const works = async command => { const terminal = t.terminal(project), {code,text} = await terminal.run(command); terminal.close(); assert.equal(code,0,text); };
    /** A server and a browser that remembers nothing from the last computer. */
    async function day(run) {
        const server = await t.serve(project), {context,open} = await t.browser(), page = await open(server.url), dialog = page.locator("dialog[open]");
        try {
            await page.locator(".tree .project").filter({hasText:name}).waitFor();
            await run(page,dialog);
        } catch (error) { await t.picture(page,"stuck-" + count); throw error; }
        finally { await context.close(); await server.stop(); }
    }
    const start = dialog => dialog.locator("button[type=submit]");
    const shell = async page => { await t.session(page,name,"shell"); await page.locator('[data-panel="session"] .stage[data-owner=true]').waitFor(); };

    // Git
    let computer = without("git","docker","podman");
    await t.also("ccc without Git: what is missing, and the rest works",async () => {
        await refused('ccc "@새가지"',/Workspaces need Git, which was not found.*git-scm\.com.*same command again/s);
        await refused('ccc "@새가지" rm',/Workspaces need Git/);
        await works("ccc --version");
        await works("ccc profile list");
        computer.install("git");
        await refused('ccc "@새가지"',/Workspace created.*No container runtime found/s);
        if (!windows) {
            computer.damaged("git","echo 'Library not loaded: libpcre' >&2; exit 1");
            await refused('ccc "@다른가지"',/Git, which is installed but does not run \(Library not loaded: libpcre\).*git --version/s);
        }
    });
    computer = without("git");
    await t.also("page without Git: says so, the rest works, and Git is found once it is there",() => day(async page => {
        await shell(page);
        await page.locator('[data-tool="git"]').click();
        const panel = page.locator('[data-panel="git"]');
        await panel.getByText("이 컴퓨터에 Git이 없습니다. git-scm.com에서 Git을 설치한 뒤 다시 시도하세요.").waitFor();
        await t.picture(page,"no-git");
        await page.locator('[data-tool="files"]').click();
        await page.getByText("읽어보기.md").first().waitFor();
        computer.install("git");
        await page.locator('[data-tool="git"]').click();
        // The panel also looks by itself, and then there is nothing left to press.
        await panel.getByRole("button",{name:"다시 시도"}).click({timeout:3000}).catch(() => undefined);
        await panel.getByText("작업 중인 변경 없음").waitFor();
    }));

    // Docker
    computer = without("docker","podman");
    const commands = ["ccc","ccc shell","ccc status","ccc stop","ccc doctor","ccc clean"];
    await t.also("ccc without Docker: every command says what to install",async () => { for (const command of commands) await refused(command,/No container runtime found\. Install podman or docker/); });
    // Fixed on claude/cause-containers-cli.
    await t.also("ccc without Docker, but chosen by CCC_RUNTIME",async () => { for (const command of commands) await refused(command,/docker was not found on PATH.*Install it/s,{CCC_RUNTIME:"docker"}); });
    const nowhere = "DOCKER_HOST=unix:///tmp/ccc-no-engine.sock", docker = real.map(f => join(f,"docker")).find(existsSync);
    if (!windows) await t.also("ccc with a Docker that does not run at all",async () => {
        computer.damaged("docker","echo 'Segmentation fault' >&2; exit 139");
        await refused("ccc shell",/docker is installed but failed \(Segmentation fault\).*docker --version/s);
        rmSync(join(t.env[path],"docker"));
    });
    if (docker && !windows) await t.also("ccc with Docker switched off",async () => {
        computer.damaged("docker",`export ${nowhere}; exec '${docker}' "$@"`);
        for (const command of commands.slice(0,4)) await refused(command,process.platform === "linux" ? /systemctl start docker/ : /Docker Desktop/);
        rmSync(join(t.env[path],"docker"));
    });
    await t.also("page without Docker: this computer instead, and Docker is found once it is there",() => day(async (page, dialog) => {
        const check = dialog.locator('[data-action="check"]');
        await newSession(page,name);
        await dialog.getByText("Docker가 설치되어 있지 않아 이 컴퓨터를 골랐습니다.").waitFor();
        await choose(page,{environment:"docker"});
        await dialog.getByText("Docker가 설치되어 있지 않습니다. Docker를 설치하고 실행한 뒤 다시 확인하세요.").waitFor();
        await t.picture(page,"no-docker");
        assert.equal(await start(dialog).isDisabled(),true);
        if (docker && !windows) {
            for (const script of ["exit 139",`export ${nowhere}; exec '${docker}' "$@"`]) {
                computer.damaged("docker",script);
                await check.click();
                await dialog.getByText("Docker가 꺼져 있거나 응답하지 않습니다. Docker를 실행한 뒤 다시 확인하세요.").waitFor();
                rmSync(join(t.env[path],"docker"));
                await check.click();
                await dialog.getByText("Docker가 설치되어 있지 않습니다.").waitFor();
            }
        }
        if (process.platform === "linux" && docker && spawnSync(docker,["info"],{timeout:10000}).status !== 0) t.skip("Docker is found once it is there","Docker does not run on this computer");
        else if (process.platform === "linux" && docker) {
            computer.install("docker");
            await check.click();
            await until(() => start(dialog).isEnabled(),"Docker can be used");
        }
        await page.keyboard.press("Escape");
        await shell(page);
    }));

    // Claude and Codex
    const missing = "CCC가 Claude Code를 쓰려면 이 컴퓨터에 claude 명령이 있어야 하는데", log = page => page.getByRole("log",{name:"대화"});
    const talk = async (page, text) => { await page.locator(".term").getByLabel("세션에 할 말").click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
    const local = async (page, dialog) => { await newSession(page,name); await start(dialog).waitFor(); await choose(page,{environment:"local"}); };
    for (const tools of [["claude"],["codex"],["claude","codex"]].slice(windows ? 2 : 0)) {
        computer = without(...tools);
        await t.also("page without " + tools.join(" and ") + ": offers to install it and finds it afterwards",() => day(async (page, dialog) => {
            const [tool] = tools, title = tool === "claude" ? "Claude Code" : "Codex";
            await local(page,dialog);
            await dialog.locator(`label:has(input[value=${tool}])`).click();
            await dialog.getByText(`이 컴퓨터에 ${tool} 명령이 있어야 하는데`).waitFor();
            await t.picture(page,"no-" + tools.join("-"));
            await dialog.getByRole("button",{name:title + " 설치"}).click();
            await dialog.getByText("CCC가 터미널을 열어 아래 명령을 실행합니다.").waitFor();
            await t.picture(page,"install-" + tool);
            await page.keyboard.press("Escape");
            await local(page,dialog);
            for (const one of tools) computer.install(one);
            // The user comes back from the window in which it was installed.
            await page.evaluate(() => window.dispatchEvent(new Event("focus")));
            await dialog.getByText("명령이 있어야 하는데").waitFor({state:"hidden"});
            await choose(page,{runtime:tool});
            await start(dialog).click();
            await dialog.waitFor({state:"detached"});
            await page.locator(".term").getByLabel("세션에 할 말").waitFor();
            if (tool === "claude") { await talk(page,"안녕"); await log(page).getByText("답: 안녕").waitFor(); }
        }));
    }
    if (!windows) {
        computer = without();
        await t.also("page with a Claude that crashes, and with one that is too old",() => day(async (page, dialog) => {
            computer.damaged("claude","echo 'libatomic.so.1: cannot open' >&2; exit 127");
            await local(page,dialog);
            await dialog.getByText(missing).waitFor();
            await page.keyboard.press("Escape");
            computer.damaged("claude",`case "$1" in --version) echo '1.0.2 (Claude Code)';; *) echo "error: unknown option '--settings'" >&2; exit 1;; esac`);
            await local(page,dialog);
            await choose(page,{runtime:"claude"});
            await start(dialog).click();
            await page.getByText("AI 도구에서 버전을 확인하고, 그 도구를 업데이트하거나 다시 설치하세요.").waitFor();
            await t.picture(page,"old-claude");
            await shell(page);
        }));
    }
    computer = without();
    for (const key of Object.keys(t.env)) if (/^ANTHROPIC_(API_KEY|AUTH_TOKEN)$/.test(key)) delete t.env[key];
    await t.also("page with a Claude that is not signed in: says it, and the rest works",() => day(async (page, dialog) => {
        await local(page,dialog);
        await choose(page,{runtime:"claude"});
        await start(dialog).click();
        await dialog.waitFor({state:"detached"});
        await page.locator(".term").getByLabel("세션에 할 말").waitFor();
        await talk(page,"안녕");
        await log(page).getByText("/login").waitFor();
        await t.picture(page,"signed-out");
        if (!/로그인/.test(await log(page).innerText())) t.note("a Claude that is not signed in says so in the conversation in English only: Not logged in · Please run /login");
        await talk(page,"/login");
        await page.getByText("Claude의 명령은 터미널에서만 실행됩니다.").waitFor();
        await page.getByRole("button",{name:"터미널 열기"}).click();
        await until(async () => (await t.screen(page)).includes("/login"),"the terminal of Claude");
        await t.picture(page,"signed-out-terminal");
        await shell(page);
    }));
});
