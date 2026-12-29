// A9: on Windows the `ccc` command is installed from the source, anew while Claude works in a session, and removed.
// It writes the PATH of the user, so it runs only on a computer that is thrown away afterwards.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { alive, delay, task, until, windows } from "./kit.mjs";

const root = resolve(import.meta.dirname,"../.."), manifest = join(root,"package.json"), was = readFileSync(manifest,"utf8"), {version} = JSON.parse(was), next = "99.0.1";
await task("A9","ccc 명령을 새 버전으로 바꾸고 지우기 (Windows)",async t => {
    if (!windows || !process.env.GITHUB_ACTIONS) return void t.skip("all","runs only on a Windows machine of GitHub");
    const folder = join(t.env.LOCALAPPDATA,"Programs","ccc"), releases = () => existsSync(join(folder,"releases")) ? readdirSync(join(folder,"releases")).sort() : [];
    const install = (...args) => execFileSync(process.execPath,["scripts/install.js",...args],{cwd:root,env:{...process.env,LOCALAPPDATA:t.env.LOCALAPPDATA},encoding:"utf8",windowsHide:true,timeout:10 * 60_000,maxBuffer:64 * 1024 * 1024});
    const path = Object.keys(t.env).find(n => n.toUpperCase() === "PATH");
    await t.step("the first version is installed",() => { install("--skip-image"); assert.equal(releases().length,1); });
    const [first] = releases();
    t.env[path] = folder + delimiter + t.env[path];

    const project = t.folder("가게 shop",{git:true});
    t.settleClaude(project);
    const server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const {open} = await t.browser(), page = await open(server.url);
    const log = page.getByRole("log",{name:"대화"}), text = words => log.getByText(words,{exact:true}), field = page.locator(".term:visible").getByLabel("세션에 할 말").or(page.getByPlaceholder("안녕에 말하기")).first();
    const say = async words => { await field.click(); await page.keyboard.insertText(words); await page.keyboard.press("Enter"); };
    const answered = async (words, timeout = 10000) => { await text("답: " + words).first().waitFor({timeout}); assert.equal(await text("답: " + words).count(),1); };
    await t.step("a talk begins",async () => { await t.session(page,"가게 shop","claude"); await field.waitFor(); await say("안녕"); await answered("안녕"); });
    const owner = t.owner().identity.pid, user = t.terminal(t.home);

    await t.step("a new version is installed meanwhile",async () => {
        try {
            writeFileSync(manifest,was.replace(`"version": "${version}"`,`"version": "${next}"`));
            install("--skip-image");
        } finally { writeFileSync(manifest,was); }
        assert.equal((await user.run("ccc --version")).text,next);
        assert(releases().includes(first),"the version that runs is still there");
        assert.equal(releases().length,2);
    });
    await t.step("the talk goes on",async () => { await say("설치한 뒤"); await answered("설치한 뒤"); });
    await t.step("the settings offer the new version, and it is applied",async () => {
        const before = t.server().identity.pid;
        await page.locator("#settings").click();
        await page.locator(".sections summary").click();
        await page.locator(".sections").getByText("서버",{exact:false}).first().click();
        await page.getByText(`CCC ${next} 설치됨`).waitFor({timeout:10000});
        await page.getByRole("button",{name:"다시 시작해서 적용"}).click();
        await page.locator("dialog[open]").getByRole("button",{name:"다시 시작",exact:true}).click();
        await until(() => t.server() && t.server().identity.pid !== before,"the next server",20000);
        await page.getByText("서버를 다시 시작했습니다.",{exact:false}).first().waitFor();
        await page.locator(".sys-panel dd").getByText(next).first().waitFor({timeout:20000});
        await t.picture(page,"applied");
    });
    await t.step("the session lives, with the whole talk",async () => {
        assert(alive(owner) && t.owner().identity.pid === owner,"the process that holds the session is the same");
        await page.locator(".tree .project").filter({hasText:"가게 shop"}).first().click();
        await delay(1000);
        await page.locator("body").getByText("안녕",{exact:true}).filter({visible:true}).first().click();
        await answered("설치한 뒤");
        await say("업데이트한 뒤");
        await answered("업데이트한 뒤");
        await t.picture(page,"talk-after");
    });
    await t.step("removing the command leaves what still runs",async () => {
        const said = install("--uninstall");
        assert(said.includes("still"),said);
        assert.equal(existsSync(join(folder,"ccc.cmd")),false);
        assert(releases().includes(first));
        await say("마지막 인사");
        await answered("마지막 인사");
    });
    await t.step("once everything has ended, nothing is left",async () => {
        await server.stop();
        // Closing the terminal of a test ends everything that was started in it.
        if (alive(owner)) process.kill(owner);
        await until(() => !alive(owner),"the session ends",10000);
        await delay(2000);
        const said = install("--uninstall");
        assert.deepEqual(releases(),[],said);
    });
});
