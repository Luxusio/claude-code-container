// Small apps on 홈: a skill becomes a widget that takes inputs, runs and shows its result where it stands, and one sentence becomes an app that
// the user sees before it is added. Real server, page and terminal owner in a temporary HOME. The Claude CLI is a stand-in that uses the real tools.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/home-apps.mjs [screenshot folder]
import { pickFrom, valueOf } from "./pick.cjs";
import { strict as assert } from "node:assert";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { sandbox, until } from "./messages-support.mjs";
import { turnOn, writeKit } from "./plugin-kit.cjs";

const report = `**이번 주에는 결제와 로그인을 끝냈습니다.**

- 결제가 실패하면 세 번까지 다시 시도합니다
- 로그인이 풀리던 문제를 고쳤습니다
- 장바구니 수량 오류는 원인을 찾았고 다음 주에 고칩니다

| 저장소 | 합친 변경 | 남은 일 |
| --- | --- | --- |
| shop-api | 7 | 2 |
| shop-web | 4 | 1 |

다음 주에는 장바구니와 영수증 내려받기를 진행합니다.`;
const design = {name:"변경 검토",icon:"review",action:"검토",work:{task:"아래 브랜치의 변경을 읽고 고칠 점을 심각한 순서로 적으세요. 파일은 바꾸지 마세요."},
    inputs:[{name:"브랜치",kind:"choice",choices:["feature/checkout","feature/login"]},{name:"중점",kind:"text",optional:true,hint:"예: 동시성"}]};
/** It works until HOME/go exists. */
const standIn = `
const fs=require("node:fs"),{createHash}=require("node:crypto"),args=process.argv.slice(2),said=args.at(-1),{CCC_AGENT_URL:url,CCC_AGENT_KEY:key,HOME}=process.env;
if(args.includes("--tools=")){process.stdin.resume();return}
const headers={Authorization:"Bearer "+key,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},wait=ms=>new Promise(r=>setTimeout(r,ms));
const call=async(name,input)=>{const r=(await (await fetch(url+"/mcp",{method:"POST",headers,body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:input}})})).json()).result;if(r.isError)throw new Error(name+" "+r.content[0].text);return r.content[0].text};
process.stdout.write("working\\r\\n");
(async()=>{
 await fetch(url+"/activity",{method:"POST",headers,body:JSON.stringify({event:"UserPromptSubmit",type:"",prompt:createHash("sha256").update(said).digest("hex")})});
 const input=said.includes("task_input")?await call("task_input",{}):"";
 fs.appendFileSync(HOME+"/asked",JSON.stringify({said,input})+"\\n");
 while(!fs.existsSync(HOME+"/go"))await wait(50);
 if(said.startsWith("The user wants a small app")){await call("app_skills",{});await call("propose_app",JSON.parse(fs.readFileSync(HOME+"/design","utf8")));return call("finish_task",{result:"앱을 만들었습니다."})}
 if(said.includes("고칠 점"))return call("finish_task",{result:"고칠 점이 없습니다."});
 await call("finish_task",{result:fs.readFileSync(HOME+"/report","utf8")});
})().catch(e=>{fs.appendFileSync(HOME+"/problems",e.stack+"\\n")}).finally(()=>process.exit(0));
`;
const {chromium} = createRequire(import.meta.url)(process.env.PW ?? "playwright-core");
await sandbox(async ({serve,home}) => {
    const claude = join(home,"bin/claude"), go = join(home,"go");
    writeFileSync(claude,"#!" + process.execPath + "\n(()=>{" + standIn + "})()"); chmodSync(claude,0o755);
    writeFileSync(join(home,"report"),report); writeFileSync(join(home,"design"),JSON.stringify(design));
    const server = await serve(), {id:project} = (await server.api("projectList")).projects[0];
    await server.api("projectRename",{project,name:"shop-api"});
    await server.api("environmentChoose",{project,choice:{environment:"local",profile:"default"}});
    const kit = join(home,"kit"); mkdirSync(kit); writeKit(kit,{name:"team"});
    for (const [name,head] of [["weekly","description: 한 주 동안 한 일을 모아 보고서로 씁니다"],["inner","description: 다른 스킬이 쓰는 규칙\nuser-invocable: false"]]) {
        mkdirSync(join(kit,"skills",name),{recursive:true}); writeFileSync(join(kit,"skills",name,"SKILL.md"),"---\n" + head + "\n---\nDo it.");
    }
    await turnOn(server.api,kit);
    const browser = await chromium.launch({executablePath:process.env.BIN,headless:true});
    try {
        const page = await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:Number(process.env.SCALE ?? 1),colorScheme:process.env.THEME ?? "light"}), errors = [];
        page.setDefaultTimeout(10000);
        page.on("pageerror",e => errors.push(e.message));
        const shot = async (name, at) => { if (at) await at.scrollIntoViewIfNeeded(); if (process.argv[2]) { await page.mouse.move(0,0); await page.waitForTimeout(400); await page.screenshot({path:join(process.argv[2],name + ".png")}); } };
        const asked = () => existsSync(join(home,"asked")) ? readFileSync(join(home,"asked"),"utf8").trim().split("\n").map(l => JSON.parse(l)) : [];
        const box = page.locator("dialog[open]"), menu = page.locator(".ui-menu:popover-open"), tile = name => page.locator(`.tile[aria-label="${name}"]`);
        const list = async () => (await server.api("appletList")).applets, add = async label => { await page.getByRole("button",{name:"위젯 추가",exact:true}).click(); await menu.getByRole("menuitem",{name:label,exact:true}).click(); };
        await page.goto(server.url + "#v/home");

        await add("앱 만들기");
        await box.getByText("/team:weekly").waitFor();
        assert.equal(await box.getByText("inner").count(),0,"a skill that nobody may call is not offered");
        await shot("app-make");
        await box.getByText("/team:weekly").click();
        await box.getByLabel("이름",{exact:true}).waitFor({state:"attached"});
        await box.locator("summary").click();
        await box.getByLabel("이름",{exact:true}).fill("주간 보고");
        await pickFrom(box.getByLabel("아이콘"),"report");
        await box.getByLabel("버튼").fill("보고서 쓰기");
        await box.getByLabel("입력칸 이름").fill("기간");
        await pickFrom(box.getByLabel(/종류$/),"choice");
        await box.getByLabel(/고를 값$/).fill("이번 주, 지난주");
        await shot("app-edit");
        await box.getByRole("button",{name:"홈에 추가"}).click();
        await page.getByRole("button",{name:"허용하고 계속"}).click();
        const weekly = tile("주간 보고");
        await weekly.waitFor();
        await box.waitFor({state:"detached"});
        const [app] = await list();
        assert.deepEqual([app.name,app.work,app.enabled],["주간 보고",{skill:{plugin:"team",skill:"weekly"}},true]);
        console.log("PASS a skill becomes an app on 홈, after one permission for its project");

        await pickFrom(weekly.getByLabel("기간",{exact:true}),"지난주");
        await shot("app-idle");
        await weekly.getByRole("button",{name:"보고서 쓰기"}).click();
        await weekly.getByRole("button",{name:"중지"}).waitFor();
        await until(() => asked().length === 1,"the skill is called");
        assert.equal(asked()[0].said,"/team:weekly 지난주");
        await shot("app-running");
        writeFileSync(go,"");
        await weekly.getByText("이번 주에는 결제와 로그인을 끝냈습니다.").waitFor();
        await shot("app-done");
        const fits = async (what, of = weekly) => assert.deepEqual(await of.evaluate(e => { const r = e.getBoundingClientRect(); return [...e.querySelectorAll("button,input,textarea")].filter(x => x.checkVisibility() && !x.closest(".applet-past,.applet-inputs"))
            .filter(x => { const b = x.getBoundingClientRect(); return b.right > r.right || b.bottom > r.bottom || b.top < r.top; }).map(x => x.textContent || x.ariaLabel); }),[],what);
        await fits("done");
        console.log("PASS it runs where it stands and shows the result in the same place");

        await weekly.getByRole("button",{name:"다시",exact:true}).click();
        assert.equal(await valueOf(weekly.getByLabel("기간",{exact:true})),"지난주");
        await weekly.getByRole("button",{name:"보고서 쓰기"}).click();
        await until(async () => (await server.api("automationRuns",{rule:app.rule})).runs.filter(r => r.status === "done").length === 2,"second run");
        await weekly.hover();
        await weekly.getByRole("button",{name:"주간 보고 펼치기"}).first().click();
        await page.waitForTimeout(900);
        assert(await weekly.evaluate(e => e.getBoundingClientRect().bottom <= innerHeight + 1),"opened, all of it is in sight");
        await until(async () => await weekly.locator(".applet-past [data-run]").count() === 2,"both runs are listed");
        await weekly.locator(".applet-past [data-run]").nth(1).click();
        await weekly.getByText("영수증 내려받기를 진행합니다.",{exact:false}).waitFor();
        await fits("opened");
        await shot("app-open");
        await page.setViewportSize({width:390,height:844}); await fits("opened, narrow"); await shot("app-open-narrow",weekly);
        await page.setViewportSize({width:1440,height:900});
        await weekly.getByRole("button",{name:"접기"}).click();
        await page.reload();
        await weekly.getByText("이번 주에는 결제와 로그인을 끝냈습니다.").waitFor();
        assert.equal(await page.locator("[data-part=plan]").getByText("주간 보고").count(),0,"it is no automation to the user");
        console.log("PASS opened it lists what it did before, and the last result is there after a reload");

        const {rmSync} = await import("node:fs"); rmSync(go);
        await add("앱 만들기");
        await box.getByLabel("어떤 앱을 만들까요?").fill("브랜치를 고르면 변경을 검토해 줘");
        await box.getByRole("button",{name:"만들기",exact:true}).click();
        const making = tile("앱");
        await making.getByText("AI가 앱을 만들고 있습니다",{exact:false}).waitFor();
        await shot("app-making",making);
        writeFileSync(go,"");
        await making.getByRole("button",{name:"홈에 추가"}).waitFor();
        await fits("proposal",making);
        await shot("app-proposed",making);
        assert.equal((await list()).length,1,"nothing is made before the user has seen it");
        await making.getByRole("button",{name:"홈에 추가"}).click();
        const review = tile("변경 검토");
        await review.getByRole("button",{name:"검토",exact:true}).click();
        await review.getByText("고칠 점이 없습니다.").waitFor();
        const last = asked().at(-1).said;
        assert(last.startsWith("아래 브랜치의") && last.includes("브랜치: feature/checkout") && !last.includes("중점"),last);
        await shot("apps");
        console.log("PASS one sentence becomes an app that the user sees first and then uses");

        const before = await list();
        await page.locator(".home-switch").getByRole("button",{name:"내 홈"}).click();
        await menu.getByText("이 홈 편집").click();
        await page.getByRole("button",{name:"변경 검토 빼기"}).click();
        await page.locator(".tiles-bar").getByRole("button",{name:"완료"}).click();
        await review.waitFor({state:"detached"});
        assert.equal((await list()).length,before.length,"taking it away keeps the app");
        await add("변경 검토");
        await review.getByText("고칠 점이 없습니다.").waitFor();
        await review.hover();
        await review.getByRole("button",{name:"변경 검토 메뉴"}).click();
        await menu.getByRole("menuitem",{name:"앱 삭제"}).click();
        await box.getByRole("button",{name:"삭제"}).click();
        await review.waitFor({state:"detached"});
        assert.deepEqual((await list()).map(a => a.name),["주간 보고"]);
        assert.deepEqual((await server.api("automationList")).rules.map(r => r.name),["주간 보고"]);
        assert.deepEqual(errors,[]);
        assert(!existsSync(join(home,"problems")),existsSync(join(home,"problems")) && readFileSync(join(home,"problems"),"utf8"));
        console.log("PASS an app that is taken away can come back with its results, and a deleted one is gone with its automation");
    } catch (error) { if (existsSync(join(home,"problems"))) console.error(readFileSync(join(home,"problems"),"utf8")); throw error; }
    finally { await browser.close(); }
});
