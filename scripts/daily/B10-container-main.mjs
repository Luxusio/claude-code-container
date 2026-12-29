// B10: the main conversation works in the container of the project, one thread there as well and one on this computer. Needs a running Docker with the image of CCC.
import { spawnSync } from "node:child_process";
import { strict as assert } from "node:assert";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as claude from "../real-tests/fixtures/claude-model.mjs";
import { cleanUp, containers, engine } from "./containers.mjs";
import { answers, reports } from "./delegating.mjs";
import { delay, task, until } from "./kit.mjs";

await task("B10","컨테이너의 메인 대화와 이 컴퓨터의 스레드",async t => {
    const {status,stdout} = spawnSync(engine,["info","--format","{{.OSType}}"],{encoding:"utf8",windowsHide:true});
    if (engine === "docker" && (status !== 0 || !stdout.startsWith("linux"))) return t.skip("all","no Docker with Linux containers on this computer");
    if (engine === "none") return t.skip("all","DAILY_ENGINE is none");
    if (engine === "podman") return t.skip("all","the page works with Docker only, see D2");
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
        const card = main.getByText("‘영수증’ 스레드에 이 일을 맡길까요?"), press = name => main.getByRole("button",{name,exact:true}).click(), heard = n => until(async () => await log.getByText("답을 들었습니다.").count() === n,"answer " + n);
        const ask = async work => { await say("전해: 영수증: " + work); await card.waitFor(); };
        await t.step("work for the thread on this computer is asked about in the conversation, and a no holds",async () => {
            await ask("영수증 지우기"); await t.picture(page,"3-card"); await press("거절"); await card.waitFor({state:"hidden"}); await heard(1); assert.equal(reports.length,1);
        });
        await t.step("the user allows it this once, and it is done",async () => { await ask("영수증 고치기"); await press("이번만 허락"); await until(() => reports.length === 2,"the second report"); await t.picture(page,"4-once"); });
        await t.step("the next one is asked about again, and from then on no more",async () => {
            await ask("영수증 늘리기"); await press("이 대화에서 계속 허락"); await until(() => reports.length === 3,"the third report");
            await say("전해: 영수증: 영수증 줄이기"); await until(() => reports.length === 4,"the fourth report"); assert.equal(await card.count(),0); await t.picture(page,"5-always");
        });
        await t.step("the page shows what was allowed, to take it back",async () => {
            await page.locator("nav.tools").getByRole("button",{name:/^더보기/}).click(); await page.getByRole("button",{name:"메시지",exact:true}).filter({visible:true}).first().click();
            await page.getByText("만들기 권한").first().click(); const local = page.getByLabel("이 컴퓨터").last(); await local.waitFor(); assert.equal(await local.isChecked(),true);
            await local.uncheck(); await page.getByRole("button",{name:"권한 저장"}).click(); await delay(1000); await ask("영수증 접기"); await t.picture(page,"6-taken-back");
        });
        await server.stop();
    } finally { for (const {id} of containers(t.home)) console.log("     container " + id.slice(0,12)); cleanUp(t.home); }
},{claude:answers});
