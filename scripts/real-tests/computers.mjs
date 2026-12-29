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
    let here = await weak.serve(weak.folder("blog"));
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

    // While the dialog is open others appear, in any order. Nothing is taken out of the hands of whoever uses it.
    const near = (letter, name) => ({id:letter.repeat(64),name,address:"10.0.0." + letter.charCodeAt(0),connected:false}), [a,b,c] = [near("a","가"),near("b","나"),near("c","다")];
    let around = [];
    const answers = route => route.request().postData()?.includes('"computerSearch"') ? route.fulfill({contentType:"application/json",body:JSON.stringify({found:around})}) : route.fallback();
    await page.route("**/api",answers);
    await page.locator("#settings").click();
    await section(page,"computers");
    await page.getByRole("button",{name:"컴퓨터 추가"}).click();
    const asks = page.locator("dialog[open]"), names = () => asks.locator("[data-found]").evaluateAll(rows => rows.map(r => r.dataset.found.slice(0,1)).join("")), keyboard = () => page.evaluate(() => document.activeElement.dataset.found?.slice(0,1) ?? document.activeElement.className);
    await page.waitForTimeout(1000);
    await asks.getByLabel("이름이나 주소").last().click();
    around = [b,a];
    await asks.getByRole("radio",{name:"가"}).waitFor();
    assert.equal(await asks.getByLabel("이름이나 주소").last().evaluate(field => field === document.activeElement && field.offsetHeight > 0),true,"the field stays under the hands");
    await asks.getByRole("radio",{name:"가"}).click();
    await asks.getByLabel("연결 코드").fill("aa");
    await page.keyboard.press("Enter");
    await asks.getByText("연결 코드 8자리를 입력하세요.").waitFor();
    await asks.locator('[data-found^="b"]').focus();
    around = [c,a,b];
    await asks.getByRole("radio",{name:"다"}).waitFor();
    assert.deepEqual([await names(),await keyboard(),await asks.locator('[aria-checked=true]').getAttribute("data-found")],["bac","b",a.id],"order, keyboard and choice stay");
    assert.equal(await asks.getByText("연결 코드 8자리를 입력하세요.").count(),1,"what was wrong is still said");
    await asks.getByRole("button",{name:"취소"}).click();
    await page.unroute("**/api",answers);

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
    assert.equal(await frame.locator("main").evaluate(main => innerHeight - main.getBoundingClientRect().bottom),0,"no empty strip below it");
    assert.match(new URL(page.url()).hash,/^#c\/[a-f0-9]{64}\/p\//);
    assert.equal(await frame.locator("header .whose").textContent(),"개발 PC","whose page it is");
    assert.match(await page.title(),/개발 PC/);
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

    // What moves in there takes the keyboard from nobody here, and cannot put another page in the place of this one.
    const search = page.locator("aside .filter input");
    await search.click();
    await page.keyboard.type("bl");
    await frame.locator("body").evaluate(() => { location.hash = "#v/settings"; });
    await weak.until(async () => (await page.evaluate(() => location.hash)).endsWith("/v/settings"),"the page around it follows");
    await page.keyboard.type("og");
    assert.equal(await search.inputValue(),"blog","typing goes on where it was");
    // Nor can the page in there take it by itself, whatever it does.
    // What a test runs counts as a press for some seconds, also what it waits for, so it happens later.
    await frame.locator("body").evaluate(body => { setTimeout(() => { const own = document.createElement("input"); body.append(own); own.focus(); window.focus(); own.focus(); own.remove(); },6500); });
    await search.click();
    await page.waitForTimeout(7500);
    assert.equal(await page.evaluate(() => document.activeElement?.matches("aside .filter input")),true,"the keyboard stays");
    await search.fill("");
    await frame.locator("header strong").click();
    assert.equal(await frame.locator("body").evaluate(() => { try { window.top.location = "about:blank"; return "moved"; } catch { return "refused"; } }),"refused");
    assert.ok(page.url().startsWith(new URL(here.url).origin),"it is still the page of this computer");

    // What a program shows only on its own computer opens here too, after the user has said so in the page of this computer.
    const app = createServer((_,res) => { res.setHeader("Content-Type","text/html").end("<h1>made there</h1>"); });
    await new Promise(done => app.listen(0,"127.0.0.1",done));
    await frame.locator("body").evaluate((body,href) => { const a = Object.assign(document.createElement("a"),{href,target:"_blank",rel:"noopener noreferrer",id:"made",textContent:"made"}); a.style = "position:fixed;top:200px;left:300px;z-index:9"; body.append(a); },"http://localhost:" + app.address().port + "/");
    const question = page.locator("dialog[open]");
    await frame.locator("#made").click();
    await picture(page,"8-open");
    assert.equal(await question.getByRole("button",{name:"열기"}).getAttribute("aria-disabled"),"true","a press meant for something else does not open it");
    await question.getByRole("button",{name:"취소"}).click();
    // After a no it does not ask at once again, and never without a press.
    await frame.locator("#made").evaluate(a => { a.click(); a.click(); setTimeout(() => { a.click(); },6500); });
    await page.waitForTimeout(7500);
    assert.equal(await question.count(),0,"nobody has pressed anything");
    await frame.locator("#made").click();
    const opened = page.context().waitForEvent("page");
    await question.getByRole("button",{name:"열기"}).click();
    const made = await opened;
    await made.getByRole("heading",{name:"made there"}).waitFor();
    assert.notEqual(new URL(made.url()).port,String(app.address().port),"both are one computer in this test, so the port was taken");
    assert.match(new URL(made.url()).hostname,/^ccc-[a-f0-9]{16}\.localhost$/,"it gets nothing of the programs here");
    await made.close();
    const again = page.context().waitForEvent("page");
    await frame.locator("#made").click();
    await (await again).close();
    await page.locator("#settings").click();
    await section(page,"computers");
    await page.getByText("localhost:" + new URL(made.url()).port).waitFor();
    await picture(page,"8-ports");
    await page.getByRole("button",{name:"닫기",exact:true}).click();
    await page.getByText("localhost:" + new URL(made.url()).port).waitFor({state:"detached"});
    await page.locator(".tree .far .project").getByText("shop-api").click();
    await frame.locator("#made").evaluate(a => a.remove());
    app.closeAllConnections();
    app.close();

    // A new project there, asked for here.
    await page.locator(".far .group").getByRole("button",{name:"개발 PC에 프로젝트 만들기"}).click();
    const make = frame.locator("dialog[open]");
    await make.getByLabel("프로젝트 이름").fill("installer");
    await picture(page,"8-new");
    await page.locator(".far .group").getByRole("button",{name:"개발 PC에 프로젝트 만들기"}).click();
    assert.equal(await make.getByLabel("프로젝트 이름").inputValue(),"installer","asked for again, it stays");
    await make.getByRole("button",{name:"프로젝트 만들기"}).click();
    await page.locator(".tree .far .project").getByText("installer").waitFor();

    // CCC here is started again: the open page of the other computer goes on by itself.
    await here.end("SIGKILL");
    await frame.locator("html[data-offline]").waitFor({state:"attached"});
    // The page here says so, and there is a way to its side bar.
    await page.setViewportSize({width:390,height:800});
    await page.locator("main>header").getByRole("button",{name:"사이드바",exact:true}).waitFor();
    await page.waitForTimeout(33_000);
    await picture(page,"8-gone");
    assert.ok((await page.locator(".computer iframe").boundingBox()).width > 300,"what was typed there can still be read");
    await page.setViewportSize(look.viewport);
    here = await weak.serve(join(weak.home,"blog"));
    await weak.until(async () => !await frame.locator("html[data-offline]").count(),"the page inside is connected again",30000);
    await page.locator(".tree .far:not(.away) .project").getByText("installer").click();
    await weak.until(async () => (await frame.locator("header strong").textContent()) === "installer","it can be used again");

    // The strong computer goes away and comes back.
    await there.end("SIGKILL");
    await page.locator(".computer-bar").getByText("개발 PC에 연결할 수 없습니다.").waitFor();
    await picture(page,"9-away");
    // Also without the side bar there is a way out.
    await page.setViewportSize({width:600,height:800});
    await page.locator("main>header").getByRole("button",{name:"사이드바",exact:true}).click();
    await page.locator("body>aside").waitFor();
    await picture(page,"9-narrow");
    await page.keyboard.press("Escape");
    await page.setViewportSize(look.viewport);
    await page.locator(".tree").getByText("blog").click();
    await page.locator(".content > #docks:not([hidden])").waitFor();
    there = await strong.serve(join(strong.home,"shop-api"));
    await page.locator(".tree .far:not(.away) .project").getByText("shop-api").click();
    await page.locator(".computer-bar").waitFor({state:"hidden"});
    await frame.locator(".tools").waitFor();
    await weak.until(async () => !await frame.locator("html[data-offline]").count(),"the page inside is connected again");

    // Whoever typed there goes on there when it is back.
    await frame.locator("header strong").click();
    await there.end("SIGKILL");
    await page.locator(".computer-bar").getByText("개발 PC에 연결할 수 없습니다.").waitFor();
    there = await strong.serve(join(strong.home,"shop-api"));
    await page.locator(".computer-bar").waitFor({state:"hidden"});
    await weak.until(() => page.evaluate(() => document.activeElement?.matches(".computer iframe")),"the keyboard is back in the frame");

    // It goes away in the very moment when its page is loaded.
    const lost = route => route.request().isNavigationRequest() && route.request().frame() !== page.mainFrame() ? route.abort() : route.fallback();
    await page.route("**/*",lost);
    await page.reload();
    const card = page.locator(".computer .panel-failed");
    await card.waitFor({timeout:40_000});
    await picture(page,"9-late");
    await card.getByRole("button",{name:"다시 시도"}).click();
    await page.locator(".computer iframe").waitFor();
    await there.end("SIGKILL");
    await page.locator(".computer-bar").getByText("개발 PC에 연결할 수 없습니다.").waitFor();
    await page.unroute("**/*",lost);
    there = await strong.serve(join(strong.home,"shop-api"));
    await frame.locator(".tools").waitFor({timeout:30_000});

    // The page is loaded while the other one is away: its projects are still there, and nothing seems to load.
    await there.end("SIGKILL");
    await page.locator(".computer-bar").getByText("개발 PC에 연결할 수 없습니다.").waitFor();
    await page.reload();
    await page.locator(".tree .far.away .project").getByText("shop-api").waitFor();
    await page.locator(".tree .far.away .group").getByText("연결 안 됨").waitFor();
    await page.locator(".computer-bar").getByText("개발 PC에 연결할 수 없습니다.").waitFor();
    assert.equal(await page.locator(".computer .ui-loading").count(),0,"nothing is loaded");
    await picture(page,"9-reloaded");
    there = await strong.serve(join(strong.home,"shop-api"));
    await frame.locator(".tools").waitFor({timeout:30_000});

    // Removed in front of the strong one: nothing of it can be used here any more.
    await atStrong.goto(there.url);
    await atStrong.locator("#settings").click();
    await section(atStrong,"computers");
    await atStrong.locator("[data-computer]").getByRole("button",{name:"연결 해제"}).click();
    await atStrong.locator("dialog[open]").getByRole("button",{name:"연결 해제"}).click();
    await page.locator(".computer-bar").getByText("개발 PC에서 이 컴퓨터의 연결을 해제했습니다.").waitFor();
    await picture(page,"10-removed");
    assert.equal(await page.locator(".computer iframe").count(),0,"nothing of it stays on the screen");
    await page.reload();
    await page.locator(".computer-bar").getByText("개발 PC에서 이 컴퓨터의 연결을 해제했습니다.").waitFor();
    assert.equal(await page.locator(".computer .ui-loading").count(),0,"nothing seems to load");
    await page.locator(".computer-bar").getByRole("button",{name:"다시 연결"}).click();
    assert.equal(await page.evaluate(() => document.activeElement?.matches("dialog input.computer-code")),true,"only the code is missing");
    await page.keyboard.press("Escape");
    // What was on its way when it was removed is refused, and the browser told of the page that wanted to replace this one and to take the keyboard.
    weak.problems.splice(0,weak.problems.length,...weak.problems.filter(p => !p.includes("403") && !p.includes("allow-top-navigation") && !p.includes("focus-without-user-activation")));
    console.log("Two computers: connected, used, away, back and removed.");
}));
