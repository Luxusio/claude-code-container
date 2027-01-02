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
    // What an open page of before asks for has another name by then, as after a real change.
    const renamed = file => { const text = readFileSync(file,"utf8"); if (text.includes("threadSay")) writeFileSync(file,text.replaceAll("threadSay","threadTell")); return text.includes("threadSay"); };
    assert(renamed(join(content,"dist/thread/presentation/feature.js")));
    assert(readdirSync(join(content,"dist/web/assets")).filter(f => f.endsWith(".js")).filter(f => renamed(join(content,"dist/web/assets",f))).length);
    rebuildPage(join(content,"dist/web/assets"),next);
    tar("-czf","new.tgz","package");
    const path = Object.keys(t.env).find(n => n.toUpperCase() === "PATH");
    t.env[path] = (windows ? own : join(own,"bin")) + delimiter + t.env[path];
    for (const name of ["HTTPS_PROXY","HTTP_PROXY","NO_PROXY","NODE_EXTRA_CA_CERTS","npm_config_cache"]) if (process.env[name]) t.env[name] = process.env[name];

    const project = t.folder("가게 shop",{git:true});
    t.settleClaude(project);
    const server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const {open} = await t.browser(), page = await open(server.url);
    const files = []; page.on("response",r => files.push(new URL(r.url()).pathname));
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
    // Nothing was refused yet. Later the server has them under another name.
    await t.step("the texts for refusals are there already",() => assert(files.some(name => /\/messages-[A-Z0-9]+\.js$/.test(name))));
    await t.step("one click and a yes apply it",async () => {
        const before = t.server().identity.pid;
        await page.getByRole("button",{name:"다시 시작해서 적용"}).click();
        await page.locator("dialog[open]").getByRole("button",{name:"다시 시작",exact:true}).click();
        await until(() => t.server() && t.server().identity.pid !== before,"the next server",10000);
        await page.getByText("서버를 다시 시작했습니다.",{exact:false}).first().waitFor({timeout:10000});
        await t.picture(page,"applied");
    });
    /** `place` says that the page is of another version, and offers to load it again. */
    const says = async (place, name) => {
        await place.getByText("이 페이지와 실행 중인 CCC의 버전이 서로 다릅니다.",{exact:false}).filter({visible:true}).first().waitFor({timeout:10000});
        await t.picture(page,name);
        return place.getByRole("button",{name:"페이지 새로고침"}).filter({visible:true}).first();
    };
    const shop = page.locator(".tree .project").filter({hasText:"가게 shop"}).first();
    await t.step("the page of before says so at every part that it opens for the first time",async () => {
        const known = t.problems.length;
        await page.locator(".sections").getByText("플러그인",{exact:true}).first().click();
        await (await says(page.locator(".panel-failed"),"settings-of-before")).waitFor();
        await shop.click();
        await page.getByRole("button",{name:"파일",exact:true}).first().click();
        await (await says(page.locator(".dock-panel .panel-failed"),"files-of-before")).waitFor();
        // The browser writes down that the file is gone.
        for (const text of t.problems.splice(known)) assert.match(text,/status of 404/);
    });
    await t.step("and at words that it cannot send any more, where one click loads the new page",async () => {
        await page.locator("[data-action=threads]:visible").first().click();
        await page.locator("body").getByText("안녕",{exact:true}).filter({visible:true}).first().click();
        await field.fill("옛 화면에서 한 말"); await page.keyboard.press("Enter");
        const reload = await says(log,"words-of-before");
        await field.fill("쓰다 만 글");
        // Words that were not sent come back in the new page, so nothing is asked.
        let asked = "";
        page.once("dialog",d => { asked = d.type(); void d.accept(); });
        await Promise.all([page.waitForEvent("load"),reload.click()]);
        await page.locator("#settings").click();
        await page.locator(".sections summary").click();
        await page.locator(".sections").getByText("서버",{exact:false}).first().click();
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
        await page.locator("[data-action=threads]:visible").first().click();
        await page.locator("body").getByText("안녕",{exact:true}).filter({visible:true}).first().click();
        await answered("오래 걸리는 일");
        assert.equal(await field.inputValue(),"쓰다 만 글");
        await page.getByText("페이지를 새로고침하기 전에 보내지 못했습니다.").waitFor();
        await page.getByRole("button",{name:"다시 보내기"}).click();
        await answered("옛 화면에서 한 말");
        await field.fill("");
        await say("업데이트한 뒤");
        await answered("업데이트한 뒤");
        await t.picture(page,"talk-after");
    });
    await t.step("Ctrl+C in the first terminal ends the new server too",async () => {
        assert.doesNotMatch(server.terminal.screen(),/Incident/);
        await server.stop();
    });
});
