// E4: the settings, and plugins from a folder and from Git, with the real Claude Code using one.
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { task, until } from "./kit.mjs";

const require = createRequire(import.meta.url), {pickFrom} = require("../real-tests/pick.cjs"), {viewIn} = require("../real-tests/plugin-kit.cjs");
/** A Git server of this computer, as `git upload-pack` describes it. */
async function gitServer(folder) {
    const server = createServer((req,res) => {
        const first = req.method === "GET", child = spawn("git",["upload-pack","--stateless-rpc",...first ? ["--advertise-refs"] : [],folder],{env:{...process.env,GIT_PROTOCOL:req.headers["git-protocol"] ?? ""},windowsHide:true});
        res.writeHead(200,{"content-type":`application/x-git-upload-pack-${first ? "advertisement" : "result"}`});
        if (first) res.write("001e# service=git-upload-pack\n0000");
        req.pipe(child.stdin); child.stdout.pipe(res);
    });
    await new Promise(done => server.listen(0,"127.0.0.1",done));
    return {url:`http://127.0.0.1:${server.address().port}/notes.git`,close:() => server.close()};
}

await task("E4","설정과 플러그인",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}});
    t.settleClaude(project);
    const sample = join(t.home,"내 플러그인"), remote = join(t.home,"plugins","notes");
    cpSync(join(import.meta.dirname,"../../packages/plugin-sdk/example"),sample,{recursive:true});
    const edit = (folder, change) => { const file = join(folder,"plugin.json"), value = JSON.parse(readFileSync(file,"utf8")); change(value); writeFileSync(file,JSON.stringify(value,null,2)); };
    const server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const {open} = await t.browser(), page = await open(server.url), dialog = page.locator("dialog[open]");
    const shot = name => t.picture(page,name), section = id => t.settings(page,id);
    const card = page.locator(".plugin-card").filter({has:page.locator("header h3",{hasText:"메모"})});
    const add = async (tab, name, value) => {
        await page.getByRole("button",{name:"플러그인 추가"}).click();
        await dialog.getByRole("tab",{name:tab}).click();
        await dialog.locator(`[name=${name}]`).fill(value);
        await dialog.getByRole("button",{name:"추가",exact:true}).click();
    };
    const approve = async () => {
        const all = card.getByRole("checkbox",{name:"모든 프로젝트"});
        if (await all.count()) await all.check();
        await card.getByRole("button",{name:/^(확인하고 켜기|업데이트 적용)$/}).click();
        await card.locator(".plugin-states").getByText("사용 중",{exact:true}).waitFor();
    };
    const remove = async () => {
        await card.getByRole("button",{name:"제거"}).click();
        await dialog.getByRole("button",{name:"제거"}).click();
        await card.waitFor({state:"detached"});
    };

    await t.also("every section of the settings opens and says something",async () => {
        await section("general");
        const names = await page.locator(".sections [data-section]").evaluateAll(all => all.map(b => b.dataset.section));
        for (const id of names) {
            await section(id);
            await page.waitForTimeout(600);
            await until(async () => !await page.locator(".section-panel:visible .ui-skeleton:visible").count(),id + " is there",10000);
            await page.waitForTimeout(600);
            await shot("section-" + id);
            const shown = page.locator(".section-panel:visible"), text = await shown.innerText();
            // A short one is complete with its switch or button. A heading alone says nothing.
            assert((text.length > 30 || await shown.locator("button:visible, input:visible").count() > 0) && !/undefined|\[object|TypeError|ENOENT|EACCES/.test(text),id + ": " + text);
        }
    });
    await t.also("theme and default tool are kept, and can be taken back",async () => {
        await section("general");
        const theme = page.locator(".ui-select[name=theme]"), tool = page.getByLabel("새 세션에서 쓸 도구");
        await pickFrom(theme,"dark");
        await shot("dark");
        await pickFrom(tool,"codex");
        await page.getByText("기본 도구: Claude → Codex").waitFor();
        await page.reload();
        assert.deepEqual([await theme.evaluate(e => e.value),await tool.evaluate(e => e.value)],["dark","codex"]);
        await pickFrom(tool,"claude");
        await page.getByRole("button",{name:"되돌리기"}).click();
        await page.getByText("되돌렸습니다. 기본 도구: Codex").waitFor();
        await pickFrom(tool,"claude");
        await pickFrom(theme,"light");
    });

    await t.also("a folder that is no plugin is refused with a reason, and the words stay",async () => {
        await section("plugins");
        for (const [name,path] of [["missing",join(t.home,"없는 폴더")],["none",project]]) {
            await add("폴더","path",path);
            await dialog.locator(".ui-problem, .ui-notice").first().waitFor();
            await shot("plugin-" + name);
            assert.equal(await dialog.locator("[name=path]").inputValue(),path);
            await dialog.getByRole("button",{name:"취소"}).click();
        }
    });
    await t.step("a plugin from a folder is reviewed and turned on",async () => {
        await add("폴더","path",sample);
        await card.getByText("켜기 전에 확인하세요").waitFor();
        await shot("plugin-review");
        await approve();
        await shot("plugin-on");
    });
    const field = page.locator(".term").getByLabel("세션에 할 말"), log = page.getByRole("log",{name:"대화"});
    await t.step("Claude uses the tool of the plugin, and its view shows the note",async () => {
        await t.session(page,"가게 shop","claude");
        await field.click();
        await page.keyboard.insertText("메모 하나 남겨 줘");
        await page.keyboard.press("Enter");
        await log.getByRole("button",{name:"허락",exact:true}).click();
        await log.getByText("결과를 받았습니다").waitFor();
        await page.locator(".tools > button").last().click();
        await shot("session-menu");
        await page.locator('#more [data-plugin="plugin:notes/board"], #more [data-tool="plugin:notes/board"]').click();
        await viewIn(page,'[data-panel="plugin:notes/board"]').getByText("모델이 남긴 말").waitFor();
        await shot("plugin-view");
    });
    await t.step("a broken file keeps the running version, and the repaired one comes by itself",async () => {
        await section("plugins");
        const file = join(sample,"main.mjs"), good = readFileSync(file,"utf8");
        writeFileSync(file,"broken(");
        await card.getByText("새 버전을 불러오지 못해 이전 버전을 계속 사용합니다").waitFor();
        await shot("plugin-broken");
        writeFileSync(file,good);
        edit(sample,v => { v.version = "1.1.0"; });
        await card.locator("header").getByText("1.1.0").waitFor();
        await card.getByText("새 버전을 불러오지 못해").waitFor({state:"detached"});
    });
    await t.step("off, on and removal leave the folder of the user alone",async () => {
        await card.getByRole("button",{name:"끄기",exact:true}).click();
        await card.getByText("꺼짐",{exact:true}).waitFor();
        await card.getByRole("button",{name:"켜기",exact:true}).click();
        await card.locator(".plugin-states").getByText("사용 중",{exact:true}).waitFor();
        await remove();
        assert(existsSync(join(sample,"plugin.json")));
    });
    await t.step("a plugin from a local Git repository, with an update",async () => {
        cpSync(sample,remote,{recursive:true});
        t.git(remote,"init","-q","-b","main"); t.git(remote,"add","-A"); t.git(remote,"commit","-q","-m","처음");
        // A path is what people try first. The answer says where it belongs.
        await add("Git 저장소","url",remote);
        await dialog.getByText("'폴더'에서 추가하세요").waitFor();
        await shot("plugin-git-path");
        const git = await gitServer(remote);
        await dialog.locator("[name=url]").fill(git.url);
        await dialog.getByRole("button",{name:"추가",exact:true}).click();
        await dialog.waitFor({state:"detached"});
        await approve();
        await card.getByRole("button",{name:"업데이트 확인"}).click();
        await page.getByText("새 버전이 없습니다.").waitFor();
        edit(remote,v => { v.version = "2.0.0"; });
        t.git(remote,"commit","-qam","둘째");
        await card.getByRole("button",{name:"업데이트 확인"}).click();
        await card.getByText("업데이트가 있습니다").waitFor();
        await shot("plugin-git-update");
        await approve();
        await card.locator("header").getByText("2.0.0").waitFor();
        await remove();
        git.close();
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
