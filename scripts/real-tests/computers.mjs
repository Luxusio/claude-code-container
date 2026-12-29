// Two computers: two CCCs with a home of their own, connected through the real door, and Chromium at one of them.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/computers.mjs
import { createServer } from "node:http";
import { strict as assert } from "node:assert";
import { createRequire } from "node:module";
import { join } from "node:path";

const {sandbox,section} = createRequire(import.meta.url)("./web-support.cjs");
const picture = async (page, name) => { if (process.env.CCC_WEB_TEST_ARTIFACTS) await page.screenshot({path:join(process.env.CCC_WEB_TEST_ARTIFACTS,"computers-" + name + ".png")}); };

await sandbox(strong => sandbox(async weak => {
    let there = await strong.serve(strong.folder("shop-api"));
    const here = await weak.serve(weak.folder("blog"));
    await there.api("computerName",{name:"개발 PC"});
    await here.api("computerName",{name:"노트북"});
    const [{browser},{browser:other}] = await Promise.all([weak.browser(),strong.browser()]), look = {viewport:{width:1280,height:800},colorScheme:"dark"};
    const atStrong = await strong.page(await other.newContext(look),there.url), page = await weak.page(await browser.newContext(look),here.url);

    // In front of the strong computer: one switch, and the code is there.
    await atStrong.locator("#settings").click();
    await section(atStrong,"computers");
    await atStrong.getByText("다른 컴퓨터의 연결 허용").click();
    const code = atStrong.locator(".value.big");
    await code.filter({hasText:/^\w{4}-\w{4}$/}).waitFor();
    await picture(atStrong,"1-allow");
    const address = "127.0.0.1:" + JSON.parse(strong.content(".ccc/server/computer/computers.json")).content.port;

    // In front of the weak one.
    await page.locator("#settings").click();
    await section(page,"computers");
    await page.getByRole("button",{name:"컴퓨터 추가"}).click();
    const dialog = page.locator("dialog[open]"), byAddress = dialog.getByRole("radio",{name:"이름이나 주소로 찾기"});
    await byAddress.waitFor().catch(() => undefined);
    await picture(page,"2-add");
    await byAddress.click();
    await dialog.getByLabel("이름이나 주소").last().fill(address);
    await dialog.getByLabel("연결 코드").fill("aaaa-aaaa");
    await dialog.getByRole("button",{name:"연결",exact:true}).click();
    await dialog.getByText("연결 코드가 맞지 않거나 시간이 지났습니다.").waitFor();
    await picture(page,"3-wrong");
    await dialog.getByLabel("연결 코드").fill((await code.textContent()).toLowerCase());
    await dialog.getByRole("button",{name:"연결",exact:true}).click();
    await dialog.waitFor({state:"detached"});
    await page.locator(".tree .far .project").getByText("shop-api").waitFor();
    await atStrong.locator("[data-computer]").getByText("연결됨").waitFor();
    await picture(page,"4-connected");
    await picture(atStrong,"5-guest");

    // Its project works here as it does there.
    await page.locator(".tree .far .project").getByText("shop-api").click();
    const frame = page.frameLocator(".computer iframe");
    await frame.locator(".tools").waitFor();
    assert.equal(await frame.locator("body>aside").count(),0,"only one side bar");
    assert.match(new URL(page.url()).hash,/^#c\/[a-f0-9]{64}\/p\//);
    await picture(page,"6-project");
    const [{id:project}] = (await there.api("projectList")).projects;
    await frame.locator("body").evaluate(() => { location.hash = "#v/settings"; });
    await weak.until(async () => (await page.evaluate(() => location.hash)).endsWith("/v/settings"),"the page around it follows");
    assert.equal(await frame.locator('[data-section="computers"]').count(),0,"only decided in front of it");
    await page.locator(".tree .far .project").getByText("shop-api").click();
    await weak.until(async () => (await frame.locator("body").evaluate(() => location.hash)).startsWith("#p/" + project),"it follows the page around it");
    const requestId = crypto.randomUUID(), started = await there.api("sessionStart",{project,environment:"local",runtime:"shell",client:crypto.randomUUID(),cols:80,rows:24,requestId});
    await frame.locator("body").evaluate((_,at) => { location.hash = at; },"#p/" + project + "/" + started.id);
    const screen = frame.locator('[data-panel="session"] .term-screen:not([hidden])');
    await screen.waitFor();
    await frame.getByRole("button",{name:"여기서 입력하기"}).click();
    await frame.locator('[data-panel="session"] .stage[data-owner=true]').waitFor();
    await screen.click();
    await page.keyboard.insertText("echo typed-$((40+2)) > typed.txt");
    await page.keyboard.press("Enter");
    await strong.until(() => strong.content("shop-api/typed.txt")?.includes("typed-42"),"what was typed here arrived there");
    await picture(page,"7-terminal");

    // What a program shows only on its own computer opens here too.
    const app = createServer((_,res) => { res.setHeader("Content-Type","text/html").end("<h1>made there</h1>"); });
    await new Promise(done => app.listen(0,"127.0.0.1",done));
    const opened = page.context().waitForEvent("page");
    await frame.locator("body").evaluate((body,href) => { const a = Object.assign(document.createElement("a"),{href,target:"_blank",rel:"noopener noreferrer",id:"made",textContent:"made"}); a.style = "position:fixed;top:200px;left:300px;z-index:9"; body.append(a); },"http://localhost:" + app.address().port + "/");
    await frame.locator("#made").click();
    const made = await opened;
    await made.getByRole("heading",{name:"made there"}).waitFor();
    assert.notEqual(new URL(made.url()).port,String(app.address().port),"both are one computer in this test, so the port was taken");
    await made.close();
    await frame.locator("#made").evaluate(a => a.remove());
    app.closeAllConnections();
    app.close();

    // A new project there, asked for here.
    await page.locator(".far .group").getByRole("button",{name:"개발 PC에 프로젝트 만들기"}).click();
    const make = frame.locator("dialog[open]");
    await make.getByLabel("프로젝트 이름").fill("installer");
    await picture(page,"8-new");
    await make.getByRole("button",{name:"프로젝트 만들기"}).click();
    await page.locator(".tree .far .project").getByText("installer").waitFor();

    // The strong computer goes away and comes back.
    await there.end("SIGKILL");
    await page.locator(".computer-bar").getByText("개발 PC에 연결할 수 없습니다.").waitFor();
    await picture(page,"9-away");
    await page.locator(".tree").getByText("blog").click();
    await page.locator(".content > #docks:not([hidden])").waitFor();
    there = await strong.serve(join(strong.home,"shop-api"));
    await page.locator(".tree .far:not(.away) .project").getByText("shop-api").click();
    await page.locator(".computer-bar").waitFor({state:"hidden"});
    await frame.locator(".tools").waitFor();
    await weak.until(async () => !await frame.locator("html[data-offline]").count(),"the page inside is connected again");

    // Removed in front of the strong one: nothing of it can be used here any more.
    await atStrong.goto(there.url);
    await atStrong.locator("#settings").click();
    await section(atStrong,"computers");
    await atStrong.locator("[data-computer]").getByRole("button",{name:"연결 해제"}).click();
    await atStrong.locator("dialog[open]").getByRole("button",{name:"연결 해제"}).click();
    await page.locator(".computer-bar").getByText("개발 PC에서 이 컴퓨터의 연결을 해제했습니다.").waitFor();
    await picture(page,"10-removed");
    assert.equal(await page.locator(".computer iframe").count(),0,"nothing of it stays on the screen");
    // What was on its way when it was removed is refused.
    weak.problems.splice(0,weak.problems.length,...weak.problems.filter(p => !p.includes("403")));
    console.log("Two computers: connected, used, away, back and removed.");
}));
