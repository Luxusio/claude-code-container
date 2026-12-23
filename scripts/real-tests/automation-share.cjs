// An automation that goes from one person to another, in the real pages of two built servers with temporary HOMEs: shared without what is
// personal, installed as a plugin, filled in by names, and off until its new owner turns it on. Slack is a stand-in.
// Env: PW (playwright-core), BIN (Chromium), SHOTS (folder for pictures), SCALE.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { connectSlack } = require("./slack-standin.cjs");
const { turnOn } = require("./plugin-kit.cjs");
const { reporter, sandbox } = require("./web-support.cjs");

sandbox(async t => {
    t.program("claude",reporter());
    const server = await t.serve(t.folder("shop-api")), {browser} = await t.browser(), {api} = server, slack = await connectSlack(t,api);
    const {projects:[{id:project}]} = await api("projectList");
    const context = await browser.newContext({viewport:{width:1440,height:900},deviceScaleFactor:Number(process.env.SCALE ?? 1)}), page = await t.page(context,server.url);
    page.setDefaultTimeout(10000);
    const shot = name => process.env.SHOTS ? page.screenshot({path:join(process.env.SHOTS,"share-" + name + ".png")}) : undefined;
    const main = page.locator(".auto-main"), dialog = page.locator("dialog[open]"), menu = page.locator(".ui-menu:popover-open");
    const mine = await api("automationCreate",{requestId:crypto.randomUUID(),name:"장애 알림 원인 찾기",project,draft:{trigger:{type:"slack/message",settings:{channel:"C0ALERTS1",from:"A0GRAFANA",contains:"ERROR"}},
        steps:[{id:"look",type:"session.delegate",input:{prompt:"알림의 원인을 찾아 주세요.\n{{text}}",runtime:"claude",environment:"local"}},
            {id:"reply",type:"slack/reply",input:{channel:"{{channel}}",thread:"{{ts}}",text:"{{steps.look.answer}}"}}],limit:1,notify:true}});
    await page.evaluate(() => { location.hash = "#v/automation"; });
    await page.locator(".auto-list").getByRole("button",{name:"장애 알림 원인 찾기"}).click();
    await main.getByText("#alerts",{exact:false}).first().waitFor();

    // Sharing: what is personal is named with its present names, and every file is shown before anything is written.
    await main.getByRole("button",{name:"자동화 메뉴"}).click();
    await menu.getByRole("menuitem",{name:"공유하기"}).click();
    await dialog.getByText("채널: #alerts").waitFor();
    await dialog.getByText("글쓴이: Grafana (앱)").waitFor();
    await dialog.getByRole("button",{name:"다음"}).click();
    await dialog.getByText("소문자, 숫자, 줄표로 쓰세요. 예",{exact:false}).waitFor();
    await dialog.getByLabel("영문 이름").fill("alert-cause");
    await dialog.getByLabel("설명").fill("Slack 알림의 원인을 찾아 스레드에 답합니다.");
    await dialog.getByRole("checkbox",{name:/ERROR/}).check();
    await shot("what");
    await dialog.getByRole("button",{name:"다음"}).click();
    await dialog.getByText("받는 사람은 아래 내용을 모두 볼 수 있습니다.").waitFor();
    const files = await dialog.locator("pre").allTextContents();
    assert.equal(files.length,3);
    assert(!/C0ALERTS1|A0GRAFANA|ERROR/.test(files.join("\n")),"nothing personal is in the files");
    await shot("files");
    const path = join(t.folder("out"),"alert-cause");
    await dialog.getByLabel("새 폴더의 전체 경로").fill(path);
    await dialog.getByRole("button",{name:"저장",exact:true}).click();
    await dialog.getByText(path).waitFor();
    await dialog.getByRole("button",{name:"확인"}).click();
    assert.equal(readFileSync(join(path,"automations/alert-cause.json"),"utf8"),files[1]);

    // Installing starts nothing and makes nothing.
    execFileSync("git",["init","-q",path]);
    await page.evaluate(() => { location.hash = "#v/plugins"; });
    await api("pluginConnect",{path});
    const card = page.locator(".plugin-card",{has:page.getByRole("heading",{name:"장애 알림 원인 찾기"})});
    await card.getByText("준비된 자동화: 장애 알림 원인 찾기",{exact:false}).first().waitFor();
    await card.getByText("설치만으로는 자동화가 시작되지 않습니다",{exact:false}).waitFor();
    await card.scrollIntoViewIfNeeded();
    await shot("card");
    await card.getByRole("button",{name:"확인하고 켜기"}).click();
    await card.getByRole("button",{name:"준비된 자동화 보기"}).waitFor();
    assert.equal((await api("automationList")).rules.length,1);

    // Only what differs is asked, by its names. A list follows the field that it depends on.
    await card.getByRole("button",{name:"준비된 자동화 보기"}).click();
    const ready = page.locator(".auto-prepared").getByRole("button",{name:"장애 알림 원인 찾기"});
    await ready.waitFor();
    await shot("ready");
    await ready.click();
    const make = dialog.getByRole("button",{name:"만들기"});
    assert.equal(await make.getAttribute("aria-disabled"),"true");
    const choose = async (field,name) => { await dialog.getByRole("button",{name:new RegExp("^" + field)}).click(); await dialog.last().getByRole("button",{name,exact:true}).click(); await dialog.getByRole("button",{name:field + ": " + name}).waitFor(); };
    // The user renames a channel while this is open.
    await dialog.getByRole("button",{name:/^채널/}).click();
    await dialog.last().getByRole("button",{name:"#release",exact:true}).waitFor();
    slack.names.C0RELEASE = "release-alerts";
    await dialog.last().getByRole("button",{name:"새로고침"}).click();
    await dialog.last().getByRole("button",{name:"#release-alerts",exact:true}).waitFor();
    await shot("names");
    await page.keyboard.press("Escape");
    await choose("채널","#release-alerts");
    await choose("글쓴이","Grafana (앱)");
    await dialog.getByLabel("들어 있어야 할 말").fill("FAIL");
    await shot("fill");
    await make.click();
    await main.getByText("채널: #release-alerts",{exact:false}).waitFor();
    await main.getByRole("button",{name:"켜기",exact:true}).waitFor();
    await shot("made");
    const {rules} = await api("automationList"), copy = rules.find(r => r.id !== mine.id), made = await api("automationRead",{rule:copy.id});
    assert.deepEqual([rules.length,copy.enabled,copy.active,copy.project,copy.origin],[2,false,undefined,project,{plugin:"alert-cause",automation:"alert-cause",version:"1.0.0"}]);
    assert.deepEqual(made.draft.trigger.settings,{channel:"C0RELEASE",from:"A0GRAFANA",contains:"FAIL"});
    assert.deepEqual(made.problems.filter(p => !p.warning),[]);

    // Without the other plugin it says so instead of making something that cannot work.
    await api("pluginEnable",{plugin:"slack",enabled:false});
    await page.evaluate(() => { location.hash = "#v/plugins"; });
    await card.getByRole("button",{name:"준비된 자동화 보기"}).click();
    await page.locator(".auto-prepared").getByText("다른 플러그인 필요",{exact:false}).waitFor();
    await ready.click();
    await dialog.getByText("플러그인 slack도 있어야",{exact:false}).waitFor();
    await dialog.getByRole("button",{name:"플러그인 열기"}).click();
    await card.waitFor();
    assert.deepEqual(page.problems ?? [],[]);
    slack.close();
    console.log("PASS an automation goes from one person to another");
});
