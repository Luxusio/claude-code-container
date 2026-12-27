// What a server without CCC_AUTOMATION leaves out: automations and the connected services. Nothing in the page leads there, nothing starts,
// and what was saved with them is still there when they are on again. PW and BIN as in web-support.cjs, with a folder it leaves pictures.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { join } = require("node:path");
const { sandbox } = require("./web-support.cjs");
const { contrast } = require("./environment-look.cjs");

const pictures = process.argv[2], hidden = /자동화|연동|이슈|Jira|리뷰 요청/;
sandbox(async t => {
    const folder = t.folder("shop");
    // Somebody who worked with them before: a rule that starts every second, a home that shows issues in the middle and a widget for them.
    let server = await t.serve(folder,{CCC_AUTOMATION:"1"});
    const [{id:project}] = (await server.api("projectList")).projects;
    await server.api("projectTrust",{project,trusted:true});
    await server.api("automationCreate",{requestId:randomUUID(),name:"아침 정리",project,draft:{trigger:{type:"manual",settings:{}},limit:1,steps:[]}}).catch(error => assert.fail(error));
    const widget = (id, type, y) => ({id,type,rect:[0,y,6,3]});
    await server.api("dashboardSave",{kind:"dashboard",id:"home-1",base:0,doc:{schemaVersion:1,id:"home-1",title:"회사",columns:12,home:{main:"issues"},
        widgets:[widget("a","ccc.issues",0),widget("b","ccc.automationRuns",3)]}});
    await server.api("dashboardSelect",{kind:"dashboard",id:"home-1"});
    const saved = (await server.api("automationList")).rules;
    assert.equal(saved.length,1);
    await server.end();

    server = await t.serve(folder,{CCC_AUTOMATION:""});
    for (const action of ["automationList","automationStart","integrationState"]) await assert.rejects(server.api(action),`${action} is answered`);
    const {browser} = await t.browser(), context = await browser.newContext({viewport:{width:1440,height:900}}), page = await t.page(context,server.url);
    const look = async (name, at) => {
        const text = await page.locator(at).innerText();
        assert.doesNotMatch(text,hidden,name + " leads to what is not there");
        assert.deepEqual(await contrast(page,at),[]);
        if (pictures) await page.screenshot({path:join(pictures,"release-" + name + ".png")});
        return text;
    };
    await page.evaluate(() => { location.hash = "#v/home"; });
    await page.locator(".home textarea").waitFor();
    await page.getByRole("heading",{name:"내 할 일"}).waitFor();
    await page.waitForTimeout(800);
    assert.match(await look("home","body"),/진행 중/);
    console.log("PASS 홈 shows the conversation, the work and the things to do, also for a home with a list of issues in the middle");
    await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+k");
    await page.locator("dialog.commands input").fill("");
    await look("commands","dialog.commands");
    await page.keyboard.press("Escape");
    await page.locator("#settings").click();
    await page.locator(".sections").waitFor();
    assert.match(await look("settings",".sections"),/계정/);
    await page.evaluate(id => { location.hash = "#p/" + id; },project);
    await page.getByRole("tab",{name:"정보"}).click();
    await page.getByText("동시에 맡기는 스레드").waitFor();
    await look("project",".thread-overview");
    console.log("PASS the commands, the settings and the project lead to neither");
    assert.deepEqual(t.problems,[]);
    await server.end();

    server = await t.serve(folder,{CCC_AUTOMATION:"1"});
    assert.deepEqual((await server.api("automationList")).rules,saved);
    assert.equal((await server.api("dashboardList",{kind:"dashboard"})).items.find(i => i.id === "home-1").doc.widgets.length,2);
    await server.end();
    console.log("PASS what was saved is there again");
});
