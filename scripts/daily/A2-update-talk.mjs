// A2: a new version is installed over the running one, while Claude works in a session.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { rebuildPage } from "../real-tests/system-page-build.mjs";
import { alive, delay, task, until, windows } from "./kit.mjs";

const next = "99.0.1", {version} = JSON.parse(readFileSync(new URL("../../package.json",import.meta.url),"utf8"));
await task("A2","세션이 도는 동안 업데이트",async t => {
    // Other tasks use the same installation, so this one gets a copy.
    const shared = process.env.DAILY_CCC, own = join(t.home,"npm"), packs = join(t.home,"packs"), packed = readdirSync(shared).find(f => f.endsWith(".tgz"));
    cpSync(shared,own,{recursive:true,verbatimSymlinks:true});
    mkdirSync(packs);
    cpSync(join(shared,packed),join(packs,"old.tgz"));
    const tar = (...args) => execFileSync("tar",args,{cwd:packs,windowsHide:true}), content = join(packs,"package");
    tar("-xzf","old.tgz");
    for (const [file,from,to] of [["dist/utils.js",`"${version}"`,`"${next}"`],["package.json",`"version": "${version}"`,`"version": "${next}"`]]) {
        const text = readFileSync(join(content,file),"utf8");
        assert(text.includes(from),file);
        writeFileSync(join(content,file),text.replaceAll(from,to));
    }
    rebuildPage(join(content,"dist/web/assets"),next);
    tar("-czf","new.tgz","package");
    const path = Object.keys(t.env).find(n => n.toUpperCase() === "PATH");
    t.env[path] = (windows ? own : join(own,"bin")) + delimiter + t.env[path];
    for (const name of ["HTTPS_PROXY","HTTP_PROXY","NO_PROXY","NODE_EXTRA_CA_CERTS","npm_config_cache"]) if (process.env[name]) t.env[name] = process.env[name];

    const project = t.folder("가게 shop",{git:true});
    t.settleClaude(project);
    const server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const {open} = await t.browser(), page = await open(server.url);
    const log = page.getByRole("log",{name:"대화"}), text = words => log.getByText(words,{exact:true}), field = page.locator(".term:visible").getByLabel("세션에 할 말").or(page.getByPlaceholder("안녕에 말하기")).first();
    const say = async words => { await field.click(); await page.keyboard.insertText(words); await page.keyboard.press("Enter"); };
    const answered = async (words, timeout = 10000) => { await text("답: " + words).first().waitFor({timeout}); assert.equal(await text("답: " + words).count(),1); };
    await t.step("a talk begins",async () => { await t.session(page,"가게 shop","claude"); await field.waitFor(); await say("안녕"); await answered("안녕"); });
    const owner = t.owner().identity.pid;

    await say("오래 걸리는 일");
    const user = t.terminal(t.home);
    await t.step("npm installs the new version while Claude works",async () => {
        const {text: printed,code} = await user.run(`npm install --global --prefix "${own}" --allow-scripts=node-pty "${join(packs,"new.tgz")}"`,180000);
        assert.equal(code,0,printed);
        assert.equal((await user.run("ccc --version")).text,next);
    });
    await t.step("the talk went on meanwhile",async () => { await answered("오래 걸리는 일",20000); await say("설치한 뒤"); await answered("설치한 뒤"); });
    await field.fill("쓰다 만 글");
    await t.step("the home page tells about it",async () => {
        await page.getByText("홈",{exact:true}).first().click();
        await delay(1500);
        await t.picture(page,"home");
        await page.getByText(`CCC ${next}이(가) 설치되었습니다`).waitFor({timeout:15000});
    });
    await t.step("the settings offer the new version",async () => {
        await page.locator("#settings").click();
        await page.locator(".sections summary").click();
        await t.picture(page,"settings");
        await page.locator(".sections").getByText("서버",{exact:false}).first().click();
        await page.getByText(`CCC ${next} 설치됨`).waitFor({timeout:10000});
        await t.picture(page,"offer");
    });
    await t.step("one click and a yes apply it",async () => {
        const before = t.server().identity.pid;
        await page.getByRole("button",{name:"다시 시작해서 적용"}).click();
        await page.locator("dialog[open]").getByRole("button",{name:"다시 시작",exact:true}).click();
        await until(() => t.server() && t.server().identity.pid !== before,"the next server",10000);
        await page.getByText("서버를 다시 시작했습니다.",{exact:false}).first().waitFor({timeout:10000});
        await t.picture(page,"applied");
        // Words that were not sent come back in the new page, so nothing is asked.
        let asked = "";
        page.once("dialog",d => { asked = d.type(); void d.accept(); });
        await page.getByRole("button",{name:"새 버전으로 새로고침"}).click();
        await page.locator(".sys-panel dd").getByText(next).first().waitFor({timeout:10000});
        await t.picture(page,"reloaded");
        assert.equal(asked,"","nothing is asked");
        assert.equal(await page.getByRole("button",{name:"다시 시작해서 적용"}).isVisible(),false);
    });
    await t.step("the session lives, with the whole talk",async () => {
        assert(alive(owner) && t.owner().identity.pid === owner,"the process that holds the session is the same");
        await page.locator(".tree .project").filter({hasText:"가게 shop"}).first().click();
        await delay(1000);
        await t.picture(page,"project-after");
        await page.locator("body").getByText("안녕",{exact:true}).filter({visible:true}).first().click();
        await answered("오래 걸리는 일");
        assert.equal(await field.inputValue(),"쓰다 만 글");
        await field.fill("");
        await say("업데이트한 뒤");
        await answered("업데이트한 뒤");
        await t.picture(page,"talk-after");
    });
    await t.step("Ctrl+C in the first terminal ends the new server too",() => server.stop());
});
