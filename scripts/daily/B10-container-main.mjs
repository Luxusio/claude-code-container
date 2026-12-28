// B10: the main conversation works in the container of the project, one thread there as well and one on this computer. Needs a running Docker with the image of CCC.
import { strict as assert } from "node:assert";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as claude from "../real-tests/fixtures/claude-model.mjs";
import { cleanUp, containers, engine } from "./containers.mjs";
import { answers, reports } from "./delegating.mjs";
import { delay, task, until } from "./kit.mjs";

await task("B10","컨테이너의 메인 대화와 이 컴퓨터의 스레드",async t => {
    t.env.CCC_RUNTIME = engine;
    if (process.env.DAILY_PROXY) Object.assign(t.env,{HTTPS_PROXY:process.env.DAILY_PROXY,https_proxy:process.env.DAILY_PROXY,NO_PROXY:"localhost,127.0.0.1",no_proxy:"localhost,127.0.0.1"});
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n","mise.toml":"[tools]\n"}});
    t.settleClaude(project);
    try {
        const terminal = t.terminal(project);
        await t.step("the container is there",async () => { const {code,text} = await terminal.run("ccc pwd",180000); assert.equal(code,0,text); });
        const folder = /\/project\/\S+/.exec(terminal.screen())[0], profile = join(t.home,".ccc/profiles/default"), file = join(profile,"claude.json");
        const json = () => { try { return JSON.parse(readFileSync(file,"utf8")); } catch { return {}; } };
        // The user has worked with Claude in containers before: it is signed in and trusts the folder.
        mkdirSync(join(profile,"claude"),{recursive:true});
        writeFileSync(file,JSON.stringify({...json(),...claude.settled(folder)}));
        writeFileSync(join(profile,"claude/settings.json"),JSON.stringify({skipDangerousModePermissionPrompt:true}));
        const server = await t.serve(project), {open} = await t.browser(), page = await open(server.url);
        const main = page.getByLabel("메인 대화",{exact:true}).first(), log = main.getByRole("log",{name:"대화"}), field = main.getByRole("textbox").first();
        const say = async text => { await field.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
        const home = async () => { await page.locator(".tree .project",{hasText:"가게 shop"}).click(); await field.waitFor(); };
        const list = () => page.evaluate(async () => { const api = body => fetch(location.pathname.replace(/\/$/,"") + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}).then(r => r.json()), {projects} = await api({action:"projectList"}); return (await api({action:"sessionList",project:projects[0].id})).sessions.map(s => [s.title,s.refs.environment,s.state]); });
        await t.step("a thread that the user began on this computer",async () => { await t.session(page,"가게 shop","claude"); const own = page.locator(".term:visible").getByLabel("세션에 할 말"); await own.waitFor(); await own.click(); await page.keyboard.insertText("영수증"); await page.keyboard.press("Enter"); await page.getByText("답: 영수증").first().waitFor(); });
        await t.step("the main conversation in the container gives work to a thread there",async () => {
            await home(); await say("맡겨: 장바구니 고치기"); await delay(3000); await t.picture(page,"1-starting");
            await log.getByText("스레드에 맡겼습니다.").waitFor({timeout:90000}); await log.getByText("보고를 받았습니다.").waitFor({timeout:60000}); await t.picture(page,"2-done");
            console.log("     " + JSON.stringify(await list())); assert.equal(reports.length,1);
            assert.deepEqual((await list()).map(([,where]) => where).sort(),["docker","docker","local"]);
        });
        await t.step("work for the thread on this computer needs a yes, and the user hears so",async () => {
            await say("전해: 영수증: 영수증 고치기"); await log.getByText("허락이 필요합니다").waitFor(); await t.picture(page,"3-refused"); assert.equal(reports.length,1);
        });
        await t.step("the user allows it, and it is done",async () => {
            await page.locator("nav.tools").getByRole("button",{name:/^더보기/}).click(); await delay(500); await t.picture(page,"4-menu");
            await page.getByRole("button",{name:"메시지",exact:true}).filter({visible:true}).first().click({timeout:3000}); await delay(1500); await t.picture(page,"5-messages");
            await page.getByText("만들기 권한").first().click(); await page.waitForTimeout(500); await t.picture(page,"6-rights");
            await page.getByLabel("다른 세션을 만들 수 있음").check(); await page.getByLabel("이 컴퓨터").last().check(); await page.getByRole("button",{name:"권한 저장"}).click(); await page.getByRole("button",{name:"허용",exact:true}).click(); await delay(1500); await t.picture(page,"7-saved");
            await home(); await say("전해: 영수증: 영수증 고치기"); await log.getByText("스레드에 전했습니다.").waitFor(); await until(() => reports.length === 2,"the second report"); await until(async () => await log.getByText("보고를 받았습니다.").count() === 2,"its answer"); await t.picture(page,"8-done");
        });
        await server.stop();
    } finally { for (const {id} of containers(t.home)) console.log("     container " + id.slice(0,12)); cleanUp(t.home); }
},{claude:answers});
