// The parts of web/ui in real Chromium: keyboard, focus, blocked and busy buttons, dialogs, menus, contrast and width.
//   PW=<playwright-core> BIN=<chromium> [SHOTS=<folder>] node scripts/real-tests/ui-parts.mjs
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW || "playwright-core"), look = require("./theme-look.cjs");
/** As the user sees it when nothing moves any more. */
const rest = page => page.evaluate(() => Promise.allSettled(document.getAnimations().filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished)).then(() => undefined));
const faint = async page => { await rest(page); return look.faint(page); };
const server = spawn(process.execPath,["scripts/ui-gallery.mjs"],{stdio:["ignore","pipe","inherit"]});
const url = await new Promise(done => server.stdout.once("data",data => done(String(data).trim())));
const browser = await chromium.launch({executablePath:process.env.BIN,headless:true});
const pass = name => console.log("PASS " + name);
const shot = (page, name) => process.env.SHOTS ? page.screenshot({path:join(process.env.SHOTS,name + ".png"),fullPage:!name.includes("open")}) : undefined;
try {
    const page = await browser.newPage({viewport:{width:1440,height:900}}), problems = [];
    page.setDefaultTimeout(30000);
    page.on("pageerror",error => problems.push(error.message));
    await page.goto(url);
    const part = name => page.locator('[data-part="' + name + '"]'),
        focused = () => page.evaluate(() => document.activeElement.textContent || document.activeElement.ariaLabel);
    // The dialog gives the focus back when it is taken off the page, a moment after Escape.
    const closed = () => page.waitForFunction(() => !document.querySelector("dialog"));
    await part("inbox/notice").waitFor();
    await shot(page,"gallery-1440");

    const blocked = part("button").getByRole("button",{name:"막힘"}).first();
    await blocked.focus();
    await page.keyboard.press("Tab"); await page.keyboard.press("Shift+Tab");
    assert.equal(await page.locator(".ui-tip:popover-open").textContent(),"Docker가 꺼져 있습니다. Docker를 실행하면 누를 수 있습니다.");
    await page.keyboard.press("Enter"); await blocked.click({force:true});
    assert.equal(await blocked.getAttribute("aria-description"),"Docker가 꺼져 있습니다. Docker를 실행하면 누를 수 있습니다.");
    await part("button").getByRole("button",{name:"진행 중인 버튼"}).first().click({force:true});
    await part("button").getByRole("button",{name:"원격으로 보내기"}).hover({force:true});
    for (const reason of ["아직 읽는 중입니다.","연결된 원격이 없습니다."]) await page.locator(".ui-tip:popover-open").getByText(reason,{exact:true}).waitFor({timeout:5000});
    const changing = part("button").getByRole("button",{name:"실행 환경 준비"});
    assert.equal(await changing.getAttribute("aria-disabled"),"true");
    await part("button").getByRole("switch").check();
    assert.equal(await changing.getAttribute("aria-disabled"),null);
    const looks = b => { const {color,backgroundColor,borderColor} = getComputedStyle(b); return [color,backgroundColor,borderColor]; };
    for (const button of await part("button").getByRole("button",{name:"막힘"}).all()) {
        await page.mouse.move(0,0);
        const plain = await button.evaluate(looks);
        await button.hover({force:true});
        assert.equal(await button.evaluate(b => b.matches(":hover")),true);
        assert.deepEqual(await button.evaluate(looks),plain,"the pointer changes nothing on a blocked button");
    }
    // A press has drawn a blocked button under the pointer, which has not moved since.
    const last = await part("button").getByRole("button",{name:"막힘"}).last().boundingBox(), open = page.locator(".ui-tip:popover-open");
    await page.mouse.click(4,4);
    await page.evaluate(() => { const b = document.querySelector("[data-part=button] [aria-disabled=true]"), made = b.getBoundingClientRect(); b.style.cssText = `position:fixed;left:0;top:0;width:${made.width}px`; });
    await page.waitForTimeout(300);
    assert.equal(await open.count(),0,"a button that comes under a resting pointer says nothing");
    await page.evaluate(() => { document.querySelector("[data-part=button] [aria-disabled=true]").style.cssText = ""; });
    await page.mouse.move(last.x + 5,last.y + 5); await open.waitFor(); await page.mouse.move(0,0); await open.waitFor({state:"hidden"});
    pass("a blocked button is reachable, says why and does nothing");

    const start = part("button").getByRole("button",{name:"세션 시작"}), before = await start.boundingBox();
    await start.click();
    assert.equal(await start.getAttribute("aria-busy"),"true");
    assert.deepEqual(await start.boundingBox(),before);
    await page.waitForFunction(() => !document.querySelector('[data-part="button"] .gallery-line:first-of-type [aria-busy]'));
    pass("a busy button keeps its size and ends by itself");

    const opener = part("dialog").getByRole("button",{name:"입력 대화상자"});
    await opener.focus(); await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog"), name = dialog.getByRole("textbox",{name:"새 브랜치"});
    await dialog.waitFor();
    assert.deepEqual(await faint(page),[],"a dialog in both themes");
    assert.ok(await name.evaluate(e => e === document.activeElement));
    await name.fill("");
    await page.keyboard.press("Enter");
    assert.equal(await dialog.getByRole("button",{name:"만들기"}).getAttribute("aria-busy"),null,"a blocked form is not sent with Enter");
    await name.fill("a b"); await page.keyboard.press("Enter");
    assert.equal(await dialog.getByRole("button",{name:"만들기"}).getAttribute("aria-busy"),"true");
    await page.keyboard.press("Escape"); await page.keyboard.press("Escape");
    assert.equal(await page.locator(".ui-tip:popover-open").count(),1,"Escape shows sendingNow tip while busy");
    await dialog.getByRole("button",{name:"취소"}).click({force:true});
    assert.equal(await dialog.count(),1,"it stays open while the change is being sent");
    await dialog.getByText("예시: 저장소가 잠겨 있습니다.").waitFor();
    assert.equal(await page.locator(".ui-tip:popover-open").count(),0,"sendingNow tip clears after submit failure (Pass 9 ui #3)");
    assert.equal(await name.getAttribute("aria-invalid"),"true");
    await shot(page,"dialog-open");
    await page.keyboard.press("Escape");
    await closed();
    assert.equal(await focused(),"입력 대화상자");
    // A click beside a dialog closes it, but not one that only ends there, the second half of a double click, or one during a change.
    const beside = async () => { const {x,y} = await page.locator("dialog").boundingBox(); return [x - 30,y + 40]; };
    const settle = () => rest(page);
    await opener.click(); await dialog.waitFor(); await settle();
    await name.fill("feature/typed");
    const field = await name.boundingBox();
    await page.mouse.move(field.x + 20,field.y + 10); await page.mouse.down(); await page.mouse.move(...await beside(),{steps:4}); await page.mouse.up();
    assert.equal(await dialog.count(),1,"a selection that ends beside it keeps it");
    await page.mouse.click(...await beside()); await closed();
    await opener.click(); await dialog.waitFor(); await settle();
    assert.equal(await name.inputValue(),"feature/typed","what was typed is back after an accident");
    await name.fill("a b"); await page.keyboard.press("Enter");
    await page.mouse.click(...await beside());
    assert.equal(await page.locator(".ui-tip:popover-open").count(),1,"backdrop click shows sendingNow tip while busy (Pass 9 ui #3)");
    assert.equal(await dialog.count(),1,"not while a change is being sent");
    await dialog.getByText("예시: 저장소가 잠겨 있습니다.").waitFor();
    assert.equal(await page.locator(".ui-tip:popover-open").count(),0,"backdrop sendingNow tip clears after submit failure (Pass 9 ui #3)");
    await dialog.getByRole("button",{name:"취소"}).click(); await closed();
    await page.evaluate(() => { const b = [...document.querySelectorAll('[data-part="dialog"] button')][1]; b.addEventListener("click",() => {
        const box = document.querySelector("dialog[open]"), at = {bubbles:true,clientX:2,clientY:2,detail:2};
        box.dispatchEvent(new PointerEvent("pointerdown",at)); box.dispatchEvent(new MouseEvent("click",at));
    },{once:true}); });
    await part("dialog").getByRole("button",{name:"확인"}).click();
    assert.equal(await dialog.count(),1,"a double click opens it and leaves it open");
    await page.keyboard.press("Escape"); await closed();
    // The first half of this double click closes the question, the second one would press what stands behind it.
    await part("dialog").getByRole("button",{name:"확인"}).click(); await dialog.waitFor(); await settle();
    await page.evaluate(() => { window.behind = []; for (const name of ["mousedown","click","dblclick"]) document.body.addEventListener(name,e => { if (!e.target.closest("dialog")) window.behind.push(name); }); });
    await dialog.getByRole("button",{name:"취소"}).dblclick(); await closed();
    assert.deepEqual(await page.evaluate(() => window.behind),[],"nothing behind a closed dialog gets the rest of a double click");
    await opener.click(); await dialog.waitFor(); await page.keyboard.press("Escape"); await closed();
    assert.deepEqual(await page.evaluate(() => window.behind),["mousedown","click"],"the next press counts");
    await part("dialog").getByRole("button",{name:"목록이 있는 대화상자"}).click(); await dialog.waitFor(); await settle();
    for (const role of ["button","combobox"]) {
        await dialog.getByRole(role).first().click(); await page.locator(".ui-menu:popover-open").waitFor();
        await page.mouse.click(...await beside()); await page.locator(".ui-menu:popover-open").waitFor({state:"hidden"});
        assert.equal(await page.locator("dialog[open]").count(),1,"a click beside an open list closes the list, not the dialog");
    }
    await page.mouse.click(...await beside()); await closed();
    pass("a click beside a dialog closes it, and nothing typed is lost");

    // Long names, paths and commands stay inside, whatever the width of the window.
    await page.context().grantPermissions(["clipboard-read","clipboard-write"]);
    for (const width of [1440,390,320]) {
        await page.setViewportSize({width,height:900});
        await part("dialog").getByRole("button",{name:"긴 내용"}).click(); await dialog.waitFor(); await settle();
        const wide = await page.evaluate(() => [...document.querySelectorAll("dialog[open], dialog[open] *:not(input,.ui-said,svg *)")].filter(e => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline").map(e => e.className || e.tagName));
        assert.deepEqual(wide,[],"nothing in a dialog scrolls sideways at " + width);
        await shot(page,"dialog-long-open-" + width);
        // A click on its text gives the focus to the dialog itself, and then a key makes the ring visible.
        await dialog.locator("h2").click(); await page.keyboard.press("Shift");
        await page.evaluate(() => document.querySelector("dialog[open]").focus({focusVisible:true}));
        assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector("dialog[open]")).outlineStyle),"none","no ring around a dialog");
        if (width === 1440) {
            await dialog.getByRole("button",{name:"명령 복사"}).click();
            await page.locator(".ui-tip:popover-open").getByText("복사했습니다.").waitFor();
            assert.equal(await page.evaluate(() => navigator.clipboard.readText()),await dialog.locator(".ui-code code").textContent());
        }
        await page.keyboard.press("Tab");
        assert.notEqual(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle),"none","the keyboard still sees where it is");
        await page.keyboard.press("Escape"); await closed();
    }
    await page.setViewportSize({width:1440,height:900});
    pass("long text stays inside a dialog, a command is copied whole, and only controls show the focus");
    await opener.focus();

    // What opened it is drawn again behind the dialog.
    await opener.evaluate(e => { e.dataset.key = "opener"; });
    await page.keyboard.press("Enter"); await dialog.waitFor();
    await page.evaluate(() => { const old = document.querySelector("[data-key=opener]"); old.replaceWith(old.cloneNode(true)); });
    await page.keyboard.press("Escape");
    // Not by its role: a closed dialog has none, also before it is removed and gives the focus back.
    await page.locator("dialog").waitFor({state:"detached"});
    assert.equal(await focused(),"입력 대화상자","the focus goes to what replaced the opener");
    await part("dialog").getByRole("button",{name:"확인"}).click();
    assert.equal(await focused(),"취소","the safe answer has the focus");
    await shot(page,"confirm-open");
    await page.keyboard.press("Escape");
    await closed();
    assert.equal(await focused(),"확인");
    pass("dialogs take and return the focus, stay open after a failure and keep a blocked form");

    await page.setViewportSize({width:380,height:500});
    await part("dialog").getByRole("button",{name:"긴 양식"}).click(); await dialog.waitFor(); await settle();
    await page.keyboard.press("Enter"); await dialog.getByText("Docker를 사용할 수 없습니다").waitFor();
    const inSight = (inner, outer) => page.evaluate(([inner,outer]) => { const [a,b] = [inner,outer].map(s => document.querySelector(s).getBoundingClientRect()); return a.top >= b.top - 1 && a.bottom <= b.bottom + 1; },[inner,outer]);
    assert.ok(await inSight("dialog .ui-notice","dialog"),"a failure below a long form is in sight");
    await page.keyboard.press("Escape"); await closed();
    await page.setViewportSize({width:1440,height:900});
    pass("a failure is in sight, however long the form is");
    await part("dialog").getByRole("button",{name:"칸 없는 양식"}).click(); await dialog.waitFor();
    assert.equal(await focused(),"만들기","a form without a field begins at its main button");
    await page.keyboard.press("Escape"); await closed();

    // Enter pressed twice or held in a field does not agree to the question that the first one opened.
    const line = part("dialog").getByRole("textbox",{name:"보낼 말"});
    await line.focus(); await page.keyboard.press("Enter"); await dialog.waitFor();
    const atTitle = () => page.evaluate(() => document.activeElement.matches("dialog[open]>h2") && document.activeElement.textContent);
    assert.equal(await atTitle(),"보낼까요?","a question that begins in a field waits for an answer of its own");
    await page.keyboard.press("Enter"); assert.equal(await page.locator("dialog[open]").count(),1,"a second Enter neither agrees nor takes it away unread");
    await page.keyboard.press("Tab"); assert.equal(await focused(),"취소");
    await page.keyboard.press("Escape"); await closed();
    await part("dialog").getByRole("button",{name:"칸 없는 양식"}).focus();
    await page.keyboard.down("Enter"); await dialog.waitFor(); await page.keyboard.down("Enter"); await page.keyboard.down("Enter");
    assert.equal(await page.locator("dialog[open]").count(),1,"a key that is held answers nothing"); await page.keyboard.up("Enter");
    await page.keyboard.press("Escape"); await closed();
    const steps = part("dialog").getByRole("button",{name:"이어지는 양식"}), second = page.getByRole("dialog",{name:"둘째 양식"});
    await steps.click(); await dialog.waitFor(); await page.keyboard.press("Enter"); await second.waitFor();
    assert.equal(await atTitle(),"둘째 양식","a form right after another one is read first");
    await page.keyboard.press("Enter"); assert.equal(await second.count(),1,"the second Enter agrees to nothing");
    await page.keyboard.press("Tab"); await page.keyboard.press("Tab"); await page.keyboard.press("Enter"); await closed();
    await steps.click(); await dialog.getByRole("button",{name:"계속"}).click(); await second.waitFor();
    assert.equal(await focused(),"만들기","whoever pressed the button before begins at the main one"); await page.keyboard.press("Escape"); await closed();
    pass("Enter in a field or held down agrees to nothing");

    // The control in use goes away with its press. The next Enter does nothing to another one, and nothing scrolls.
    const list = part("keepFocus").getByRole("list"), names = () => list.getByRole("button").allTextContents();
    await list.getByRole("button",{name:"둘 삭제"}).focus();
    const scrolled = await page.evaluate(() => scrollY); await page.keyboard.press("Enter"); await page.keyboard.press("Enter");
    assert.deepEqual(await names(),["하나 삭제","셋 삭제"],"only the one that was meant is gone");
    assert.ok(await list.evaluate(e => e === document.activeElement),"the focus rests on the list, not on another action or a field");
    assert.equal(await page.evaluate(() => scrollY),scrolled); await page.keyboard.press("Tab"); assert.equal(await focused(),"하나 삭제");
    pass("the focus never goes on to another action by itself");

    const press = part("lateDrawing").getByRole("button"), presses = () => press.textContent();
    await press.focus(); await page.keyboard.down("Space"); await page.waitForTimeout(300); await page.keyboard.up("Space");
    assert.equal(await presses(),"눌림 1","an answer in the middle of the space bar takes no press away");
    const {x,y} = await part("lateDrawing").locator(".gallery-line").boundingBox(); await page.mouse.move(x + 9,y + 9); await page.mouse.down(); await page.waitForTimeout(300); await page.mouse.up();
    assert.equal(await presses(),"눌림 2","nor one in the middle of a click");
    await press.evaluate(e => { e.old = true; }); await page.locator("h1").click(); await page.waitForFunction(() => !document.querySelector("[data-key=press]").old);
    pass("what comes late waits for the end of a press");

    const group = part("choice").getByRole("radiogroup").first();
    await group.getByRole("radio").first().focus(); await page.keyboard.press("ArrowRight");
    assert.equal(await group.getByRole("radio").nth(1).isChecked(),true);
    pass("a choice works with arrows");

    const more = page.getByRole("button",{name:"프로젝트 메뉴"});
    await more.focus(); await page.keyboard.press("Enter");
    await page.getByRole("menu").waitFor();
    // The menu takes the focus in its toggle event, which comes after it is visible.
    await page.waitForFunction(() => document.activeElement?.closest("[role=menu]"));
    assert.match(await focused(),/이름 바꾸기/);
    await page.keyboard.press("ArrowDown"); assert.match(await focused(),/마지막 폴더입니다/);
    await page.keyboard.press("Enter");
    await shot(page,"menu-open");
    await page.keyboard.press("ArrowDown"); await page.keyboard.press("ArrowDown"); assert.match(await focused(),/이름 바꾸기/);
    await page.keyboard.press("Escape");
    assert.equal(await focused(),"프로젝트 메뉴");
    await more.focus(); await page.keyboard.down("Enter"); await page.waitForFunction(() => document.activeElement?.closest("[role=menu]"));
    await page.keyboard.down("Enter"); await page.waitForTimeout(300); assert.equal(await page.getByRole("menu").count(),1,"the key that opened it, still held down, chooses nothing");
    await page.keyboard.up("Enter"); await page.keyboard.press("Escape"); await page.getByRole("menu").waitFor({state:"hidden"});
    await more.click(); await page.getByRole("menu").waitFor(); await more.click(); await page.getByRole("menu").waitFor({state:"hidden"});
    pass("a menu works with arrows, explains a blocked entry and closes with its button");

    for (const [role,name] of [["button","긴 이름의 메뉴"],["combobox","긴 브랜치"]]) {
        await part("without a space").getByRole(role,{name}).click(); await page.locator(".ui-menu:popover-open").waitFor();
        assert.ok(await page.locator(".ui-menu:popover-open").evaluate(e => e.scrollWidth <= e.clientWidth),"a name without a space is whole in the list of " + name);
        await page.keyboard.press("Escape"); await page.locator(".ui-menu:popover-open").waitFor({state:"hidden"});
    }
    assert.deepEqual(await part("without a space").locator(".gallery-tight").evaluate(box => [...box.querySelectorAll("*")].filter(e => !e.closest("svg,.ui-menu") && e.getBoundingClientRect().right > box.getBoundingClientRect().right + 1).map(e => e.className || e.tagName)),[]);
    assert.ok(await part("section").getByRole("heading",{name:"보관한 대화와 프로젝트"}).evaluate(e => { e.closest(".gallery-tight").style.maxWidth = "240px"; return e.getBoundingClientRect().height < 2 * parseFloat(getComputedStyle(e).lineHeight); }),"a title is not squeezed beside its actions");
    pass("a name without a space stays inside of every part");

    const pick = part("select (quiet)").getByRole("combobox",{name:"AI"}), entry = () => page.waitForFunction(() => document.activeElement?.closest("[role=menu],[role=listbox]"));
    await pick.focus(); await page.keyboard.press("ArrowDown"); await entry();
    assert.equal(await page.locator(".ui-menu:popover-open").getByRole("option",{selected:true}).textContent(),"Claude");
    assert.equal(await focused(),"Claude","it begins at the present choice");
    await shot(page,"picker-open");
    await page.keyboard.press("c"); assert.equal(await focused(),"Codex","a letter leads to the next name with it");
    // After a pause a letter begins another name.
    await page.waitForTimeout(800); await page.keyboard.press("a"); await page.keyboard.press("Enter");
    assert.match(await focused(),/Antigravity.*설치되어 있지 않습니다/,"a blocked one says why and is not taken");
    await page.keyboard.press("Home"); await page.keyboard.press("ArrowDown"); await page.keyboard.press("Enter");
    await page.locator(".ui-menu:popover-open").waitFor({state:"hidden"});
    assert.equal(await page.evaluate(() => document.activeElement.value),"codex");
    await pick.click(); await page.getByRole("option",{name:"Claude"}).click();
    assert.equal(await pick.evaluate(e => e.value),"claude");
    assert.equal(await pick.evaluate(e => getComputedStyle(e).outlineStyle),"none","the mouse leaves no outline");
    pass("a picker begins at its choice, finds names by their letters and has an outline only for the keyboard");

    const where = part("select").getByRole("combobox",{name:"실행 위치"}), shut = () => page.locator(".ui-menu:popover-open").waitFor({state:"hidden"});
    const wideBefore = (await where.boundingBox()).width;
    await where.focus(); await page.keyboard.press("ArrowDown"); await entry();
    assert.equal(await where.getAttribute("aria-expanded"),"true");
    assert.equal(await page.locator(".ui-menu:popover-open").getByRole("option",{selected:true}).textContent(),"이 컴퓨터");
    assert.deepEqual(await faint(page),[],"an open list in both themes");
    await shot(page,"select-open");
    await page.keyboard.press("Home"); await page.keyboard.press("Enter"); await shut();
    assert.equal(await where.evaluate(e => e.value),"docker");
    assert.equal(await where.evaluate(e => e === document.activeElement),true,"the focus is back");
    await where.click(); await page.getByRole("option",{name:/원격 실행/}).click({force:true});
    assert.equal(await where.evaluate(e => e.value),"docker","a blocked one is not taken");
    await page.getByRole("option",{name:"이 컴퓨터"}).click(); await shut();
    assert.equal((await where.boundingBox()).width,wideBefore,"another choice moves nothing beside it");
    assert.equal(await part("select").getByRole("combobox",{name:"프로필"}).textContent(),"work (사용할 수 없음)");
    await part("field").getByText("실행 위치",{exact:true}).click();
    await page.locator(".ui-menu:popover-open").waitFor(); await page.keyboard.press("Escape"); await shut();
    pass("a select opens the list of CCC, works with the keyboard and keeps its width");

    const clock = part("field").getByRole("combobox",{name:"시각"});
    await clock.click(); await page.getByRole("option",{name:"09:30"}).click(); await shut();
    assert.equal(await clock.inputValue(),"09:30");
    for (const [typed,time] of [["오후 3시","15:00"],["930","09:30"],["25:00","09:30"],["7","07:00"]]) { await clock.fill(typed); await clock.blur(); assert.equal(await clock.inputValue(),time,typed); }
    // Enter takes what was written. Only the arrows go to a time of the list.
    for (const [typed,time] of [["9","09:00"],["9:10","09:10"],["오후 3시","15:00"]]) {
        await clock.click(); await clock.press("ControlOrMeta+a"); await clock.pressSequentially(typed); await clock.press("Enter");
        assert.equal(await clock.inputValue(),time,typed + " and Enter");
    }
    await clock.press("ControlOrMeta+a"); await clock.pressSequentially("9:10"); await clock.press("ArrowDown"); await clock.press("Enter");
    assert.equal(await clock.inputValue(),"10:00");
    const words = part("suggest").getByRole("combobox"); await words.click(); await page.keyboard.type("작성"); await page.keyboard.press("ArrowDown"); await page.keyboard.press("Enter"); await shut();
    assert.equal(await words.inputValue(),"{{event.author}}");
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"),part("field").getByRole("button",{name:"파일"}).click()]);
    await chooser.setFiles({name:"a.json",mimeType:"application/json",buffer:Buffer.from("{}")}); await part("field").getByText("a.json").waitFor();
    const [another] = await Promise.all([page.waitForEvent("filechooser"),part("field").getByRole("button",{name:"파일"}).click()]);
    assert.equal(await another.element().evaluate(e => e.files.length),0,"the same file can be chosen again, after it was corrected");
    assert.equal(await part("field").getByText("a.json").count(),1,"and stays the chosen one until then");
    // Pass 13 ui #1: cancelling the reopened chooser restores the previously selected file into input.files!
    await another.element().evaluate(e => e.dispatchEvent(new Event("cancel")));
    assert.deepEqual(await another.element().evaluate(e => [...e.files].map(f => f.name)),["a.json"],"cancelling reopened file chooser must restore prior file in input.files");
    assert.equal(await part("field").getByText("a.json").count(),1,"prior file name stays visible after cancel");
    pass("a time, a suggestion and a file are chosen in parts of CCC");

    const shownTip = page.locator(".ui-tip:popover-open");
    await part("tip").getByRole("button").hover(); await shownTip.waitFor(); await shot(page,"tip-open");
    assert.match(await shownTip.textContent(),/^세션 관계\n누가/);
    await part("tip").getByText("그대로 보이는 글").hover(); await shownTip.waitFor({state:"hidden"}); await page.waitForTimeout(700);
    assert.equal(await shownTip.count(),0,"words that stand there are not repeated");
    await part("tip").locator(".gallery-narrow").hover(); await shownTip.waitFor(); await page.mouse.move(0,0); await shownTip.waitFor({state:"hidden"});
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("[title]")].map(e => e.outerHTML.slice(0,80))),[],"no box of the browser");
    await part("menu").getByRole("button").first().click(); await page.locator(".ui-menu:popover-open").waitFor();
    // As for a line that was drawn anew under the pointer.
    await part("tip").getByRole("button").dispatchEvent("pointerover",{pointerType:"mouse",bubbles:true}); await page.waitForTimeout(700);
    assert.deepEqual([await shownTip.isVisible(),await page.locator(".ui-menu:popover-open").count()],[false,1],"no tip lies over an open menu");
    await page.keyboard.press("Escape");
    await part("without a space").getByRole("combobox",{name:"긴 브랜치"}).hover(); await shownTip.waitFor();
    assert.match(await shownTip.textContent(),/^feature.*끝$/,"the whole name of a choice that is cut off");
    await page.mouse.move(0,0); await shownTip.waitFor({state:"hidden"});
    // The focus stays on a button that is scrolled away, its words do not stay behind.
    await part("button").getByRole("button",{name:"막힘"}).last().focus(); await page.keyboard.press("Shift+Tab"); await shownTip.waitFor();
    const gap = () => page.evaluate(() => Math.round(document.querySelector(".ui-tip").getBoundingClientRect().top - document.activeElement.getBoundingClientRect().bottom)), apart = await gap();
    await page.evaluate(() => scrollBy(0,60)); await page.waitForTimeout(200);
    assert.deepEqual([await shownTip.count(),await gap()],[1,apart],"the words go along with their button");
    await page.evaluate(() => scrollBy(0,3000)); await shownTip.waitFor({state:"hidden"});
    // The key that leads to it scrolls it into sight.
    await part("button").getByRole("button",{name:"진행 중인 버튼"}).first().focus(); await page.evaluate(() => scrollTo(0,document.body.scrollHeight));
    await page.keyboard.press("Shift+Tab"); await page.waitForTimeout(300);
    assert.equal(await shownTip.count(),1,"a key that scrolls a blocked button into sight leaves its words open");
    pass("a tip adds what is not in sight, and nothing else");

    await part("tabs").getByRole("tab",{name:"변경"}).focus(); await page.keyboard.press("ArrowRight");
    assert.equal(await part("tabs").getByRole("tabpanel").textContent(),"history");
    await page.keyboard.press("End"); assert.equal(await part("tabs").getByRole("tab",{selected:true}).textContent(),"브랜치");
    await page.keyboard.press("Alt+ArrowLeft"); assert.equal(await part("tabs").getByRole("tab",{selected:true}).textContent(),"브랜치","a key of the browser changes no tab");
    pass("tabs work with arrows");

    for (const kind of ["input","state","outside","unsure","defect"]) for (let i = 0; i < 2; i++) await part("toast").getByRole("button",{name:kind}).click();
    const toasts = page.locator(".ui-toast:not(.leaving)");
    assert.equal(await toasts.count(),5,"the same message is there once");
    const offers = async kind => (await page.locator(".ui-toast:not(.leaving) .ui-notice." + kind).getByRole("button").allTextContents()).join();
    assert.deepEqual([await offers("input"),await offers("state"),await offers("outside"),await offers("unsure"),await offers("defect")],
        ["","","다시 시도","상태 확인","상태 확인,오류 정보 복사"]);
    await shot(page,"toasts-open");
    assert.deepEqual(await faint(page),[],"notices of every kind in both themes");
    // The line at the bottom in which the user writes stays free, also when it comes later or grows.
    const under = await page.evaluate(async () => {
        const line = document.createElement("textarea"), found = [];
        line.style.cssText = "position:fixed;right:20px;bottom:20px;width:300px;height:30px;box-sizing:border-box";
        document.body.append(line);
        for (const height of [30,150]) {
            line.style.height = height + "px";
            line.dispatchEvent(new Event("input",{bubbles:true}));
            await new Promise(done => setTimeout(done,100));
            found.push(document.querySelector(".ui-toasts").getBoundingClientRect().bottom <= line.getBoundingClientRect().top);
        }
        line.remove();
        return found;
    });
    assert.deepEqual(under,[true,true],"a message lies over the line in which the user writes");
    while (await toasts.count()) await toasts.first().getByRole("button",{name:"메시지 닫기"}).click();
    pass("each kind offers only what is safe");

    // Whoever writes goes on writing after closing a message.
    await words.focus(); await part("toast").getByRole("button",{name:"outside"}).evaluate(b => b.click());
    await toasts.first().waitFor(); await toasts.first().getByRole("button",{name:"메시지 닫기"}).click();
    assert.equal(await words.evaluate(e => e === document.activeElement),true,"the focus is back where it was");
    await toasts.waitFor({state:"detached"});
    // Not back into a field that they had left long ago, but also into one that was drawn anew.
    const tell = () => part("toast").getByRole("button",{name:"outside"}).evaluate(b => b.click()), shut1 = toasts.first().getByRole("button",{name:"메시지 닫기"});
    await words.focus(); await tell(); await shut1.focus(); await page.locator("h1").click();
    await shut1.click(); await toasts.waitFor({state:"detached"});
    assert.equal(await words.evaluate(e => e === document.activeElement),false,"the field from before is not used again");
    await words.evaluate(e => { e.dataset.key = "words"; }); await words.focus(); await tell(); await shut1.focus();
    await words.evaluate(e => { const made = e.cloneNode(); e.replaceWith(made); setTimeout(() => made.replaceWith(e),1500); }); await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => document.activeElement.dataset.key),"words","the same field, drawn anew"); await page.waitForTimeout(1600);
    await toasts.waitFor({state:"detached"});
    await page.setViewportSize({width:380,height:420});
    for (const kind of ["input","state","outside","unsure","defect"]) await part("toast").getByRole("button",{name:kind}).evaluate(b => b.click());
    await settle();
    assert.ok(await inSight(".ui-toast:last-child",".ui-toasts"),"the newest message is in sight");
    await page.setViewportSize({width:1440,height:900});
    while (await toasts.count()) await toasts.first().getByRole("button",{name:"메시지 닫기"}).click();
    // The pointer that only passes over it does not end the time of whoever is in it with the keyboard.
    await part("toast").getByRole("button",{name:"알림",exact:true}).click(); await settle();
    await toasts.getByRole("button",{name:"메시지 닫기"}).focus();
    // A second toast arriving in the same host keeps focus inside the first toast instead of blurring it.
    await part("toast").getByRole("button",{name:"outside"}).evaluate(b => b.click());
    await settle();
    assert.equal(await toasts.first().evaluate(e => e.contains(document.activeElement)),true,"a second toast keeps focus inside the focused toast");
    await toasts.nth(1).getByRole("button",{name:"메시지 닫기"}).evaluate(b => b.click());
    await toasts.first().getByRole("button",{name:"메시지 닫기"}).focus(); await toasts.hover(); await page.mouse.move(5,5);
    await page.waitForTimeout(6500);
    assert.equal(await toasts.count(),1,"a message stays while the focus is in it");
    await page.keyboard.press("Enter"); await toasts.waitFor({state:"detached"});
    pass("closing a message gives the focus back, and the newest one is in sight");

    // Text at least 12 px, targets at least 28 px.
    const flaws = await page.evaluate(() => {
        const found = [];
        for (const e of document.querySelectorAll(".gallery-part *")) {
            const style = getComputedStyle(e), own = [...e.childNodes].some(n => n.nodeType === 3 && n.data.trim());
            if (e.closest("svg") || !e.checkVisibility({visibilityProperty:true,opacityProperty:true})) continue;
            if (e.matches("button,input:not([type=checkbox]),select,summary,.ui-toggle")
                && e.getBoundingClientRect().height < 28) found.push("small target: " + e.className);
            if (own && parseFloat(style.fontSize) < 12) found.push("small text: " + e.textContent.slice(0,30));
        }
        return found;
    });
    assert.deepEqual(flaws,[]);
    assert.deepEqual(await faint(page),[],"every part in both themes");
    pass("text, marks and edges are readable in both themes and targets are large enough");

    await page.setViewportSize({width:390,height:844});
    await shot(page,"gallery-390");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth),390);
    await part("dialog").getByRole("button",{name:"넓은 대화상자"}).click();
    const box = await page.getByRole("dialog").boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 390);
    await page.keyboard.press("Escape");
    await page.setViewportSize({width:1440,height:900});
    await page.emulateMedia({forcedColors:"active"});
    const ground = (at, pseudo) => at.evaluate((e,pseudo) => getComputedStyle(e,pseudo).backgroundColor,pseudo);
    const [off,on] = [part("toggle").getByRole("switch").nth(0),part("toggle").getByRole("switch").nth(1)];
    assert.notEqual(await ground(off),await ground(off,"::after"),"the knob is seen"); assert.notEqual(await ground(off),await ground(on));
    const checks = part("checkbox").getByRole("checkbox");
    assert.notEqual(await ground(checks.nth(0)),await ground(checks.nth(1))); assert.notEqual(await ground(checks.nth(1)),await ground(checks.nth(1),"::after"));
    assert.notEqual(await ground(part("meter").locator("i").first()),await ground(part("meter").locator(".ui-meter").first()));
    assert.notEqual(await ground(part("tabs").getByRole("tab",{selected:true})),await ground(part("tabs").getByRole("tab",{selected:false}).first()));
    // P2B-12: forced-colors :focus-visible outline on forced-color-adjust:none selected tab uses HighlightText (not raw --focus).
    const activeTab = part("tabs").getByRole("tab",{selected:true});
    const tabOutline = await activeTab.evaluate(tab => {
        tab.focus({focusVisible:true});
        const probe = document.createElement("span");
        probe.style.cssText = "forced-color-adjust:none;color:HighlightText;position:fixed;left:-9999px";
        document.body.append(probe);
        const expected = getComputedStyle(probe).color;
        probe.remove();
        const st = getComputedStyle(tab);
        return {style:st.outlineStyle,color:st.outlineColor,expected};
    });
    assert.notEqual(tabOutline.style,"none","selected tab must keep visible focus outline in forced-colors");
    assert.equal(tabOutline.color,tabOutline.expected,"selected tab focus outline must use HighlightText in forced-colors");
    // P3B-11 & P3B-15: forced-colors search cancel button paints visibly & aria-disabled checkbox uses GrayText.
    const fcSearch = await page.evaluate(() => {
        const search = document.createElement("input");
        search.id = "p3b11-search";
        search.className = "ui-input";
        search.type = "search";
        search.value = "abc";
        search.style.cssText = "position:fixed;top:8px;left:8px;width:140px;height:30px;z-index:9999";
        const box = document.createElement("label");
        box.id = "p3b15-check";
        box.className = "ui-check";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.setAttribute("aria-disabled","true");
        box.append(cb,document.createTextNode("비활성"));
        const boxChecked = document.createElement("label");
        boxChecked.id = "p3b15-check-on";
        boxChecked.className = "ui-check";
        const cbChecked = document.createElement("input");
        cbChecked.type = "checkbox";
        cbChecked.checked = true;
        cbChecked.setAttribute("aria-disabled","true");
        boxChecked.append(cbChecked,document.createTextNode("비활성 선택됨"));
        document.body.append(search,box,boxChecked);
        search.focus();
        const probe = (color) => {
            const p = document.createElement("span");
            p.style.cssText = `forced-color-adjust:none;color:${color};position:fixed;left:-9999px`;
            document.body.append(p);
            const c = getComputedStyle(p).color;
            p.remove();
            return c;
        };
        return {
            cbBorder:getComputedStyle(cb).borderColor,
            cbOpacity:getComputedStyle(cb).opacity,
            cbCheckedBg:getComputedStyle(cbChecked).backgroundColor,
            grayText:probe("GrayText"),
        };
    });
    const searchShot = await page.locator("#p3b11-search").screenshot();
    const cancelVisiblePx = await page.evaluate(async (b64) => {
        const img = new Image(); img.src = "data:image/png;base64," + b64; await img.decode();
        const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
        const g = c.getContext("2d"); g.drawImage(img,0,0);
        // Inspect right cancel-button region (excluding 2px border) for pixels contrasting with Canvas background.
        const bg = g.getImageData(img.width - 4,Math.floor(img.height / 2),1,1).data;
        const d = g.getImageData(img.width - 28,4,24,img.height - 8).data;
        let diff = 0;
        for (let i = 0; i < d.length; i += 4) {
            if (Math.abs(d[i] - bg[0]) + Math.abs(d[i + 1] - bg[1]) + Math.abs(d[i + 2] - bg[2]) > 80) diff++;
        }
        document.getElementById("p3b11-search")?.remove();
        document.getElementById("p3b15-check")?.remove();
        document.getElementById("p3b15-check-on")?.remove();
        return diff;
    },searchShot.toString("base64"));
    assert.ok(cancelVisiblePx >= 20,`search cancel button must paint visibly in forced-colors (got ${cancelVisiblePx} contrasting px)`);
    assert.equal(fcSearch.cbBorder,fcSearch.grayText,"aria-disabled checkbox border must use GrayText in forced-colors");
    assert.equal(fcSearch.cbOpacity,"1","aria-disabled checkbox must not double-dim GrayText in forced-colors");
    assert.equal(fcSearch.cbCheckedBg,fcSearch.grayText,"checked aria-disabled checkbox fill must use GrayText in forced-colors");
    pass("with the contrast colors of Windows a switch, a box, a bar and a choice still say what they are");
    await page.emulateMedia({forcedColors:"none"});

    // P3B-14: disabled danger menu button stays muted (does not inherit red danger color).
    const dangerCheck = await page.evaluate(() => {
        const m = document.createElement("div");
        m.className = "ui-menu";
        const enabledDanger = document.createElement("button");
        enabledDanger.className = "danger";
        const disabledDanger = document.createElement("button");
        disabledDanger.className = "danger";
        disabledDanger.setAttribute("aria-disabled","true");
        m.append(enabledDanger,disabledDanger);
        document.body.append(m);
        const out = {
            enabledColor:getComputedStyle(enabledDanger).color,
            disabledColor:getComputedStyle(disabledDanger).color,
        };
        m.remove();
        return out;
    });
    assert.notEqual(dangerCheck.disabledColor,dangerCheck.enabledColor,"disabled danger menu item must not use danger red");

    // P2B-9: toast keepClear() in short viewport with high textarea never clips top/close button above y=0.
    await page.setViewportSize({width:390,height:280});
    await page.evaluate(() => {
        const ta = document.createElement("textarea");
        ta.id = "p2b9-ta";
        ta.style.cssText = "position:fixed;left:8px;top:30px;width:300px;height:210px;z-index:1";
        document.body.append(ta);
    });
    await part("toast").getByRole("button",{name:"state"}).click();
    const toastRegion = page.locator(".ui-toasts:popover-open");
    await toastRegion.waitFor();
    const toastBox = await toastRegion.boundingBox();
    assert.ok(toastBox && toastBox.y >= 0,"short viewport toast must never clip above y=0: " + JSON.stringify(toastBox));
    await toastRegion.getByRole("button",{name:"닫기"}).first().click();
    await page.evaluate(() => { document.getElementById("p2b9-ta")?.remove(); });
    await page.setViewportSize({width:1440,height:900});

    // Reused tooltip and floating menu reset inline left/top before measuring so right-edge openings never cramp left-edge openings (Step 4 B#15 & B#16).
    const tipTarget = part("button").getByRole("button",{name:"막힘"}).first();
    await tipTarget.evaluate(el => { el.style.cssText = "position:fixed;right:8px;top:80px;z-index:9"; });
    await tipTarget.hover({force:true});
    await shownTip.waitFor();
    await page.mouse.move(0,0);
    await shownTip.waitFor({state:"hidden"});
    await tipTarget.evaluate(el => { el.style.cssText = "position:fixed;left:12px;top:80px;z-index:9"; });
    await tipTarget.hover({force:true});
    await shownTip.waitFor();
    const tipBox = await shownTip.boundingBox();
    assert.ok(tipBox.width > 160,"reused tooltip keeps natural width after right-edge open: " + tipBox.width);
    assert.ok(tipBox.x >= 7 && tipBox.x + tipBox.width <= 1440 - 7,"reused tooltip stays within viewport");
    await page.mouse.move(0,0);
    await shownTip.waitFor({state:"hidden"});
    await tipTarget.evaluate(el => { el.style.cssText = ""; });

    const menuOpener = part("without a space").getByRole("button",{name:"긴 이름의 메뉴"});
    await menuOpener.evaluate(el => { el.style.cssText = "position:fixed;right:8px;top:80px;z-index:9"; });
    await menuOpener.click();
    await page.locator(".ui-menu:popover-open").waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".ui-menu:popover-open").waitFor({state:"hidden"});
    await menuOpener.evaluate(el => { el.style.cssText = "position:fixed;left:12px;top:80px;z-index:9"; });
    await menuOpener.click();
    await page.locator(".ui-menu:popover-open").waitFor();
    const menuBox = await page.locator(".ui-menu:popover-open").boundingBox();
    const menuNoOverflow = await page.locator(".ui-menu:popover-open").evaluate(e => e.scrollWidth <= e.clientWidth);
    assert.ok(menuBox.width > 200 && menuNoOverflow,"reused menu keeps natural width after right-edge open: " + menuBox.width);
    assert.ok(menuBox.x >= 7 && menuBox.x + menuBox.width <= 1440 - 7,"reused menu stays within viewport");
    await page.keyboard.press("Escape");
    await page.locator(".ui-menu:popover-open").waitFor({state:"hidden"});
    await menuOpener.evaluate(el => { el.style.cssText = ""; });
    pass("reused tooltips and floating menus measure unconstrained after right-edge openings");

    // Step 4 P4C-14: tooltip hides immediately when its target element is hidden.
    // Use the last button in the row so hiding it does not shift a sibling blocked button under the stationary cursor.
    const hideTipTarget = part("button").getByRole("button",{name:"막힘"}).last();
    await hideTipTarget.hover({force:true});
    await shownTip.waitFor();
    await hideTipTarget.evaluate(el => { el.hidden = true; });
    await shownTip.waitFor({state:"hidden",timeout:1500});
    await hideTipTarget.evaluate(el => { el.hidden = false; });
    await page.mouse.move(0,0);

    // Step 4 P4C-17: movingMenu() (via contextMenu) inside a transformed modal <dialog> places at viewport coordinates without double-offset.
    await part("dialog").getByRole("button",{name:"목록이 있는 대화상자"}).click();
    await dialog.waitFor();
    await settle();
    await dialog.evaluate(el => { el.style.transform = "translate(40px, 60px)"; });
    const ctxTarget = dialog.locator('[data-key="dialog-context"]');
    const ctxTargetBox = await ctxTarget.boundingBox();
    const cx = Math.round(ctxTargetBox.x + ctxTargetBox.width / 2);
    const cy = Math.round(ctxTargetBox.y + ctxTargetBox.height / 2);
    await page.mouse.click(cx,cy,{button:"right"});
    const dlgMenu = page.locator(".ui-menu:popover-open");
    await dlgMenu.waitFor();
    assert.ok(await dlgMenu.getByRole("menuitem",{name:"오른쪽 클릭 항목"}).count() === 1,"movingMenu contextMenu opened inside dialog");
    const dlgMenuBox = await dlgMenu.boundingBox();
    assert.ok(Math.abs(dlgMenuBox.x - cx) <= 16,`movingMenu inside transformed dialog must not double-offset x (click=${cx}, menu=${dlgMenuBox.x})`);
    assert.ok(Math.abs(dlgMenuBox.y - (cy + 4)) <= 16 || Math.abs((dlgMenuBox.y + dlgMenuBox.height) - (cy - 4)) <= 16,
        `movingMenu inside transformed dialog must align to viewport click y (click=${cy}, menu=${JSON.stringify(dlgMenuBox)})`);
    await page.keyboard.press("Escape");
    await dlgMenu.waitFor({state:"hidden"});
    await page.keyboard.press("Escape");
    await closed();

    // Step 4 P4C-19: forced-colors rules cover native :disabled checkboxes, disabled .ui-row-main, search/tile/graph/drop/press states.
    await page.emulateMedia({forcedColors:"active"});
    const fcExtra = await page.evaluate(async () => {
        const host = document.createElement("div");
        host.id = "p4c19-host";
        const chk = document.createElement("label");
        chk.className = "ui-check";
        const cb1 = document.createElement("input");
        cb1.type = "checkbox"; cb1.disabled = true;
        chk.append(cb1,document.createTextNode("꺼짐"));
        const chk2 = document.createElement("label");
        chk2.className = "ui-check";
        const cb2 = document.createElement("input");
        cb2.type = "checkbox"; cb2.disabled = true; cb2.checked = true;
        chk2.append(cb2,document.createTextNode("꺼짐선택"));
        const rowMain = document.createElement("button");
        rowMain.className = "ui-row-main";
        rowMain.setAttribute("aria-disabled","true");
        rowMain.textContent = "비활성 줄";
        const talkOpt = document.createElement("button");
        talkOpt.className = "talk-option";
        talkOpt.setAttribute("aria-pressed","true");
        talkOpt.textContent = "선택됨";
        const cmMatch = document.createElement("span");
        cmMatch.className = "cm-searchMatch cm-searchMatch-selected";
        cmMatch.textContent = "hit";
        const tileSizes = document.createElement("div");
        tileSizes.className = "tile-sizes";
        const tileBtn = document.createElement("button");
        tileBtn.setAttribute("aria-pressed","true");
        tileSizes.append(tileBtn);
        const svgNS = "http://www.w3.org/2000/svg";
        const graphCanvas = document.createElement("div");
        graphCanvas.className = "graph-canvas";
        const svg = document.createElementNS(svgNS,"svg");
        const nodeG = document.createElementNS(svgNS,"g");
        nodeG.setAttribute("class","node selected");
        const rect = document.createElementNS(svgNS,"rect");
        nodeG.append(rect); svg.append(nodeG); graphCanvas.append(svg);
        const dropBlock = document.createElement("div");
        dropBlock.className = "auto-block";
        dropBlock.setAttribute("data-drop","before");
        const menuEl = document.createElement("div");
        menuEl.className = "ui-menu";
        menuEl.popover = "manual";
        const menuEnabled = document.createElement("button");
        menuEnabled.textContent = "활성 항목";
        const menuApart = document.createElement("button");
        menuApart.className = "apart";
        menuApart.textContent = "구분된 항목";
        const menuDisabled = document.createElement("button");
        menuDisabled.setAttribute("aria-disabled","true");
        const menuSmall = document.createElement("small");
        menuSmall.className = "ui-quiet";
        menuSmall.textContent = "이유";
        menuDisabled.append(document.createTextNode("비활성 항목"),menuSmall);
        menuEl.append(menuEnabled,menuApart,menuDisabled);
        const curRow = document.createElement("button");
        curRow.className = "ui-row-main";
        curRow.setAttribute("aria-current","page");
        curRow.setAttribute("aria-expanded","false");
        const curDot = document.createElement("span");
        curDot.className = "ui-dot";
        const curDotOff = document.createElement("span");
        curDotOff.className = "ui-dot off";
        curRow.append(curDot,curDotOff,document.createTextNode("현재 줄"));
        const cmdDlg = document.createElement("div");
        cmdDlg.className = "ui-dialog commands";
        const cmdLi = document.createElement("li");
        cmdLi.setAttribute("aria-selected","true");
        cmdLi.textContent = "명령";
        cmdDlg.append(cmdLi);
        const sectionsEl = document.createElement("div");
        sectionsEl.className = "sections";
        const secBtn = document.createElement("button");
        secBtn.setAttribute("aria-pressed","true");
        secBtn.textContent = "설정 섹션";
        sectionsEl.append(secBtn);
        const docksEl = document.createElement("div");
        docksEl.id = "docks";
        const dvActive = document.createElement("div");
        dvActive.className = "dv-active-tab";
        const dvDefault = document.createElement("div");
        dvDefault.className = "dv-default-tab";
        dvDefault.textContent = "활성 탭";
        dvActive.append(dvDefault);
        docksEl.append(dvActive);
        host.append(chk,chk2,rowMain,talkOpt,cmMatch,tileSizes,graphCanvas,dropBlock,menuEl,curRow,cmdDlg,sectionsEl,docksEl);
        document.body.append(host);
        menuEl.showPopover();
        const probe = (color) => {
            const p = document.createElement("span");
            p.style.cssText = `forced-color-adjust:none;color:${color};position:fixed;left:-9999px`;
            document.body.append(p);
            const c = getComputedStyle(p).color;
            p.remove();
            return c;
        };
        const menuDisabledRest = getComputedStyle(menuDisabled).color;
        const menuSmallRest = getComputedStyle(menuSmall).color;
        const menuEnabledRest = getComputedStyle(menuEnabled).color;
        menuDisabled.focus();
        await Promise.allSettled(menuDisabled.getAnimations({subtree:true}).map(a => a.finished));
        const menuDisabledFocusBg = getComputedStyle(menuDisabled).backgroundColor;
        const menuDisabledFocusColor = getComputedStyle(menuDisabled).color;
        const menuDisabledFocusOutlineStyle = getComputedStyle(menuDisabled).outlineStyle;
        const menuDisabledFocusOutlineColor = getComputedStyle(menuDisabled).outlineColor;
        const menuSmallFocusColor = getComputedStyle(menuSmall).color;
        menuEnabled.focus();
        await Promise.allSettled(menuEnabled.getAnimations({subtree:true}).map(a => a.finished));
        const menuEnabledFocusBg = getComputedStyle(menuEnabled).backgroundColor;
        const menuEnabledFocusColor = getComputedStyle(menuEnabled).color;
        const out = {
            grayText:probe("GrayText"),
            highlight:probe("Highlight"),
            highlightText:probe("HighlightText"),
            cb1Border:getComputedStyle(cb1).borderColor,
            cb1Opacity:getComputedStyle(cb1).opacity,
            cb2Bg:getComputedStyle(cb2).backgroundColor,
            rowColor:getComputedStyle(rowMain).color,
            talkBg:getComputedStyle(talkOpt).backgroundColor,
            talkColor:getComputedStyle(talkOpt).color,
            cmBg:getComputedStyle(cmMatch).backgroundColor,
            cmColor:getComputedStyle(cmMatch).color,
            tileBg:getComputedStyle(tileBtn).backgroundColor,
            graphStroke:getComputedStyle(rect).stroke,
            dropBg:getComputedStyle(dropBlock,"::after").backgroundColor,
            menuDisabledRest,menuSmallRest,menuEnabledRest,menuDisabledFocusBg,menuDisabledFocusColor,menuDisabledFocusOutlineStyle,menuDisabledFocusOutlineColor,menuSmallFocusColor,menuEnabledFocusBg,menuEnabledFocusColor,
            apartBorderTopStyle:getComputedStyle(menuApart,"::before").borderTopStyle,
            apartBorderTopWidth:getComputedStyle(menuApart,"::before").borderTopWidth,
            curRowChevronBorder:getComputedStyle(curRow,"::before").borderRightColor,
            curDotBg:getComputedStyle(curDot).backgroundColor,
            curDotBorder:getComputedStyle(curDot).borderColor,
            curDotOffBg:getComputedStyle(curDotOff).backgroundColor,
            cmdBg:getComputedStyle(cmdLi).backgroundColor,
            cmdColor:getComputedStyle(cmdLi).color,
            secBg:getComputedStyle(secBtn).backgroundColor,
            secColor:getComputedStyle(secBtn).color,
            dvTabBg:getComputedStyle(dvDefault).backgroundColor,
            dvTabColor:getComputedStyle(dvDefault).color,
        };
        host.remove();
        return out;
    });
    assert.equal(fcExtra.cb1Border,fcExtra.grayText,"native :disabled checkbox must use GrayText border");
    assert.equal(fcExtra.cb1Opacity,"1","native :disabled checkbox must not double-dim");
    assert.equal(fcExtra.cb2Bg,fcExtra.grayText,"checked native :disabled checkbox must use GrayText fill");
    assert.equal(fcExtra.rowColor,fcExtra.grayText,"aria-disabled .ui-row-main must use GrayText");
    assert.equal(fcExtra.talkBg,fcExtra.highlight,"pressed .talk-option must use Highlight background");
    assert.equal(fcExtra.talkColor,fcExtra.highlightText,"pressed .talk-option must use HighlightText color");
    assert.equal(fcExtra.cmBg,fcExtra.highlight,"selected .cm-searchMatch must use Highlight background");
    assert.equal(fcExtra.cmColor,fcExtra.highlightText,"selected .cm-searchMatch must use HighlightText color");
    assert.equal(fcExtra.tileBg,fcExtra.highlight,"pressed .tile-sizes button must use Highlight background");
    assert.equal(fcExtra.graphStroke,fcExtra.highlight,"selected graph node rect must use Highlight stroke");
    assert.equal(fcExtra.dropBg,fcExtra.highlight,".auto-block[data-drop]::after must use Highlight background");
    assert.equal(fcExtra.menuDisabledRest,fcExtra.grayText,"aria-disabled .ui-menu button must use GrayText at rest (Pass 7 ui #1)");
    assert.equal(fcExtra.menuSmallRest,fcExtra.grayText,"aria-disabled .ui-menu button small must use GrayText at rest (Pass 7 ui #1)");
    assert.notEqual(fcExtra.menuDisabledRest,fcExtra.menuEnabledRest,"disabled menu item must differ from enabled menu item in forced-colors");
    assert.notEqual(fcExtra.menuDisabledFocusBg,fcExtra.highlight,"focused aria-disabled .ui-menu button must not use Highlight background (Pass 10 ui #3)");
    assert.equal(fcExtra.menuDisabledFocusColor,fcExtra.grayText,"focused aria-disabled .ui-menu button must keep GrayText color (Pass 10 ui #3)");
    assert.equal(fcExtra.menuSmallFocusColor,fcExtra.grayText,"focused aria-disabled .ui-menu button small must keep GrayText color (Pass 10 ui #3)");
    assert.equal(fcExtra.menuDisabledFocusOutlineStyle,"solid","focused aria-disabled .ui-menu button must keep solid focus outline (Pass 10 ui #3)");
    assert.equal(fcExtra.menuDisabledFocusOutlineColor,fcExtra.highlight,"focused aria-disabled .ui-menu button outline must use Highlight (Pass 10 ui #3)");
    assert.equal(fcExtra.menuEnabledFocusBg,fcExtra.highlight,"focused enabled .ui-menu button must use Highlight background (Pass 10 ui #3)");
    assert.equal(fcExtra.menuEnabledFocusColor,fcExtra.highlightText,"focused enabled .ui-menu button must use HighlightText color (Pass 10 ui #3)");
    assert.equal(fcExtra.apartBorderTopStyle,"solid",".ui-menu button.apart::before must use border-top so divider survives forced-colors (Pass 8 ui #3)");
    assert.equal(fcExtra.apartBorderTopWidth,"1px",".ui-menu button.apart::before must have 1px border-top width");
    assert.equal(fcExtra.curRowChevronBorder,fcExtra.highlightText,"current row chevron must use HighlightText in forced-colors (Pass 8 ui #2)");
    assert.equal(fcExtra.curDotBg,fcExtra.highlightText,"current row dot must use HighlightText fill in forced-colors (Pass 8 ui #2)");
    assert.equal(fcExtra.curDotBorder,fcExtra.highlightText,"current row dot must use HighlightText border in forced-colors (Pass 8 ui #2)");
    assert.equal(fcExtra.curDotOffBg,fcExtra.highlight,"current row off dot must use Highlight ground in forced-colors (Pass 8 ui #2)");
    assert.equal(fcExtra.cmdBg,fcExtra.highlight,"selected command palette item must use Highlight in forced-colors (Pass 8 app #3)");
    assert.equal(fcExtra.cmdColor,fcExtra.highlightText,"selected command palette item must use HighlightText in forced-colors (Pass 8 app #3)");
    assert.equal(fcExtra.secBg,fcExtra.highlight,"active settings section button must use Highlight in forced-colors (Pass 8 app #4)");
    assert.equal(fcExtra.secColor,fcExtra.highlightText,"active settings section button must use HighlightText in forced-colors (Pass 8 app #4)");
    assert.equal(fcExtra.dvTabBg,fcExtra.highlight,"active dock tab must use Highlight in forced-colors (Pass 8 app #5)");
    assert.equal(fcExtra.dvTabColor,fcExtra.highlightText,"active dock tab must use HighlightText in forced-colors (Pass 8 app #5)");

    // Pass 9 ui #1, #5, app #6, and cross-screen forced-colors assertions:
    const fcP9 = await page.evaluate(async () => {
        const host = document.createElement("div");
        host.style.cssText = "position:fixed;top:0;left:0;z-index:9999;display:flex;flex-wrap:wrap;gap:4px";
        const probe = color => {
            const p = document.createElement("span");
            p.style.cssText = `forced-color-adjust:none;color:${color};position:fixed;left:-9999px`;
            document.body.append(p);
            const c = getComputedStyle(p).color;
            p.remove();
            return c;
        };
        const disPressedBtn = document.createElement("button");
        disPressedBtn.className = "ui-button";
        disPressedBtn.setAttribute("aria-pressed","true");
        disPressedBtn.setAttribute("aria-disabled","true");
        disPressedBtn.textContent = "비활성 눌림";
        const disCurRow = document.createElement("button");
        disCurRow.className = "ui-row-main";
        disCurRow.setAttribute("aria-current","page");
        disCurRow.setAttribute("aria-disabled","true");
        disCurRow.setAttribute("aria-expanded","false");
        const disCurDot = document.createElement("span");
        disCurDot.className = "ui-dot";
        const disCurDotOff = document.createElement("span");
        disCurDotOff.className = "ui-dot off";
        disCurRow.append(disCurDot,disCurDotOff,document.createTextNode("비활성 현재"));
        const plainBtn = document.createElement("button");
        plainBtn.className = "ui-button";
        plainBtn.textContent = "기본 버튼";
        const plainSel = document.createElement("button");
        plainSel.className = "ui-select";
        plainSel.textContent = "선택";
        const choiceWrap = document.createElement("div");
        choiceWrap.className = "ui-choice";
        const choiceLbl = document.createElement("label");
        choiceLbl.textContent = "라디오";
        choiceWrap.append(choiceLbl);
        const badgeEl = document.createElement("span");
        badgeEl.className = "ui-badge";
        badgeEl.textContent = "배지";
        const dotFail = document.createElement("i");
        dotFail.className = "dot failed";
        const treeWrap = document.createElement("div");
        treeWrap.className = "tree";
        const sessWait = document.createElement("div");
        sessWait.className = "session";
        const dotWait = document.createElement("i");
        dotWait.className = "dot waiting";
        sessWait.append(dotWait);
        const sessCur = document.createElement("div");
        sessCur.className = "session";
        sessCur.setAttribute("aria-current","page");
        const dotCurWait = document.createElement("i");
        dotCurWait.className = "dot waiting";
        sessCur.append(dotCurWait);
        const sessCurDis = document.createElement("div");
        sessCurDis.className = "session";
        sessCurDis.setAttribute("aria-current","page");
        sessCurDis.setAttribute("aria-disabled","true");
        const dotCurDisWait = document.createElement("i");
        dotCurDisWait.className = "dot waiting";
        sessCurDis.append(dotCurDisWait);
        treeWrap.append(sessWait,sessCur,sessCurDis);
        const newsBtn = document.createElement("button");
        newsBtn.className = "news";
        const dashDrop = document.createElement("div");
        dashDrop.className = "dash-group";
        dashDrop.dataset.drop = "after";
        const itemNeeds = document.createElement("div");
        itemNeeds.className = "item-needs";
        const itemLive = document.createElement("div");
        itemLive.className = "item-live";
        const itemWrite = document.createElement("div");
        itemWrite.className = "item-write";
        const itemSend = document.createElement("button");
        itemSend.className = "item-send";
        itemWrite.append(itemSend);
        const talkWrite = document.createElement("div");
        talkWrite.className = "talk-write";
        const talkTa = document.createElement("textarea");
        talkWrite.append(talkTa);
        const talkNew = document.createElement("button");
        talkNew.className = "talk-open";
        talkNew.dataset.new = "1";
        const autoAsk = document.createElement("div");
        autoAsk.className = "auto-ask";
        const autoSaid = document.createElement("div");
        autoSaid.className = "auto-said";
        const autoShared = document.createElement("div");
        autoShared.className = "auto-shared";
        const pluginCard = document.createElement("div");
        pluginCard.className = "plugin-card";
        const homeRing = document.createElement("div");
        homeRing.className = "home-ring";
        homeRing.style.setProperty("--part","40%");
        const tileSizes = document.createElement("div");
        tileSizes.className = "tile-sizes";
        const tileBar = document.createElement("i");
        tileSizes.append(tileBar);
        // Collapsed sidebar waiting indicator (app #6):
        document.body.classList.add("waiting","compact");
        const fakeMain = document.createElement("main");
        const fakeHeader = document.createElement("header");
        const collapseBtn = document.createElement("button");
        collapseBtn.dataset.tip = "사이드바 접기";
        fakeHeader.append(collapseBtn);
        fakeMain.append(fakeHeader);
        host.append(disPressedBtn,disCurRow,plainBtn,plainSel,choiceWrap,badgeEl,dotFail,treeWrap,newsBtn,dashDrop,itemNeeds,itemLive,itemWrite,talkWrite,talkNew,autoAsk,autoSaid,autoShared,pluginCard,homeRing,tileSizes,fakeMain);
        document.body.append(host);
        talkTa.focus();
        const out = {
            grayText:probe("GrayText"),
            highlight:probe("Highlight"),
            highlightText:probe("HighlightText"),
            buttonText:probe("ButtonText"),
            canvasText:probe("CanvasText"),
            canvas:probe("Canvas"),
            disPressedColor:getComputedStyle(disPressedBtn).color,
            disPressedBg:getComputedStyle(disPressedBtn).backgroundColor,
            disCurColor:getComputedStyle(disCurRow).color,
            disCurBg:getComputedStyle(disCurRow).backgroundColor,
            disCurChevron:getComputedStyle(disCurRow,"::before").borderRightColor,
            disCurDotBg:getComputedStyle(disCurDot).backgroundColor,
            disCurDotOffBg:getComputedStyle(disCurDotOff).backgroundColor,
            plainBtnBorderStyle:getComputedStyle(plainBtn).borderTopStyle,
            plainBtnBorderColor:getComputedStyle(plainBtn).borderTopColor,
            plainSelBorderColor:getComputedStyle(plainSel).borderTopColor,
            choiceBorderColor:getComputedStyle(choiceLbl).borderTopColor,
            badgeBorderStyle:getComputedStyle(badgeEl).borderTopStyle,
            badgeBorderColor:getComputedStyle(badgeEl).borderTopColor,
            dotFailBg:getComputedStyle(dotFail).backgroundColor,
            dotWaitAfterColor:getComputedStyle(dotWait,"::after").color,
            dotCurWaitBg:getComputedStyle(dotCurWait).backgroundColor,
            dotCurDisWaitBg:getComputedStyle(dotCurDisWait).backgroundColor,
            dotCurDisWaitAfterColor:getComputedStyle(dotCurDisWait,"::after").color,
            newsAfterBg:getComputedStyle(newsBtn,"::after").backgroundColor,
            collapseWaitBg:getComputedStyle(collapseBtn,"::after").backgroundColor,
            dashDropAfterBg:getComputedStyle(dashDrop,"::after").backgroundColor,
            itemNeedsBorderStyle:getComputedStyle(itemNeeds).borderTopStyle,
            itemNeedsBorder:getComputedStyle(itemNeeds).borderTopColor,
            itemLiveBorderStyle:getComputedStyle(itemLive).borderTopStyle,
            itemLiveBorder:getComputedStyle(itemLive).borderTopColor,
            itemSendBg:getComputedStyle(itemSend).backgroundColor,
            itemSendColor:getComputedStyle(itemSend).color,
            talkWriteOutline:getComputedStyle(talkWrite).outlineColor,
            talkNewAfterBg:getComputedStyle(talkNew,"::after").backgroundColor,
            autoAskBorderStyle:getComputedStyle(autoAsk).borderTopStyle,
            autoAskBorder:getComputedStyle(autoAsk).borderTopColor,
            autoSaidBorderStyle:getComputedStyle(autoSaid).borderTopStyle,
            autoSaidBorder:getComputedStyle(autoSaid).borderTopColor,
            autoSharedBorderStyle:getComputedStyle(autoShared).borderTopStyle,
            autoSharedBorder:getComputedStyle(autoShared).borderTopColor,
            pluginCardBorder:getComputedStyle(pluginCard).borderTopColor,
            homeRingImg:getComputedStyle(homeRing,"::before").backgroundImage,
            tileBarBg:getComputedStyle(tileBar).backgroundColor,
        };
        document.body.classList.remove("waiting","compact");
        host.remove();
        return out;
    });
    assert.equal(fcP9.disPressedColor,fcP9.grayText,"disabled pressed .ui-button must use GrayText (Pass 9 ui #1)");
    assert.notEqual(fcP9.disPressedBg,fcP9.highlight,"disabled pressed .ui-button must not use Highlight background");
    assert.equal(fcP9.disCurColor,fcP9.grayText,"disabled current .ui-row-main must use GrayText (Pass 9 ui #1)");
    assert.notEqual(fcP9.disCurBg,fcP9.highlight,"disabled current .ui-row-main must not use Highlight background");
    assert.equal(fcP9.disCurChevron,fcP9.grayText,"disabled current row chevron must use GrayText");
    assert.equal(fcP9.disCurDotBg,fcP9.grayText,"disabled current row dot must use GrayText");
    assert.equal(fcP9.disCurDotOffBg,fcP9.canvas,"disabled current row off dot must use Canvas");
    assert.equal(fcP9.plainBtnBorderStyle,"solid","plain .ui-button keeps solid border in forced-colors (Pass 9 ui #5)");
    assert.equal(fcP9.plainBtnBorderColor,fcP9.buttonText,"plain .ui-button border uses ButtonText");
    assert.equal(fcP9.plainSelBorderColor,fcP9.buttonText,"non-quiet .ui-select border uses ButtonText");
    assert.equal(fcP9.choiceBorderColor,fcP9.buttonText,"unchecked .ui-choice label border uses ButtonText");
    assert.equal(fcP9.badgeBorderStyle,"solid",".ui-badge has solid border in forced-colors");
    assert.equal(fcP9.badgeBorderColor,fcP9.canvasText,".ui-badge border uses CanvasText");
    assert.equal(fcP9.dotFailBg,fcP9.highlight,".dot.failed uses Highlight background (Pass 9 app #6)");
    assert.equal(fcP9.dotWaitAfterColor,fcP9.highlightText,".tree .session>.dot.waiting::after uses HighlightText");
    assert.equal(fcP9.dotCurWaitBg,fcP9.highlightText,"[aria-current] .dot.waiting inverts to HighlightText");
    assert.equal(fcP9.dotCurDisWaitBg,fcP9.grayText,"disabled [aria-current] .dot.waiting uses GrayText (not HighlightText)");
    assert.equal(fcP9.dotCurDisWaitAfterColor,fcP9.canvas,"disabled [aria-current] .dot.waiting::after uses Canvas");
    assert.equal(fcP9.newsAfterBg,fcP9.highlight,".news::after uses Highlight background");
    assert.equal(fcP9.collapseWaitBg,fcP9.highlight,"collapsed sidebar waiting dot uses Highlight background");
    assert.equal(fcP9.dashDropAfterBg,fcP9.highlight,".dash-group[data-drop]::after uses Highlight background (Pass 9 home #10)");
    assert.equal(fcP9.itemNeedsBorderStyle,"solid",".item-needs has solid border in forced-colors (Pass 9 tasks #3)");
    assert.equal(fcP9.itemNeedsBorder,fcP9.canvasText,".item-needs border uses CanvasText (Pass 9 tasks #3)");
    assert.equal(fcP9.itemLiveBorderStyle,"solid",".item-live has solid border in forced-colors");
    assert.equal(fcP9.itemLiveBorder,fcP9.canvasText,".item-live border uses CanvasText");
    assert.equal(fcP9.itemSendBg,fcP9.highlight,"enabled .item-send uses Highlight background");
    assert.equal(fcP9.itemSendColor,fcP9.highlightText,"enabled .item-send uses HighlightText color");
    assert.equal(fcP9.talkWriteOutline,fcP9.highlight,".talk-write:focus-within outline uses Highlight (Pass 9 assistant #5)");
    assert.equal(fcP9.talkNewAfterBg,fcP9.highlight,".talk-open[data-new]::after uses Highlight");
    assert.equal(fcP9.autoAskBorderStyle,"solid",".auto-ask has solid border in forced-colors (Pass 9 automation #4)");
    assert.equal(fcP9.autoAskBorder,fcP9.canvasText,".auto-ask border uses CanvasText (Pass 9 automation #4)");
    assert.equal(fcP9.autoSaidBorderStyle,"solid",".auto-said has solid border in forced-colors");
    assert.equal(fcP9.autoSaidBorder,fcP9.canvasText,".auto-said border uses CanvasText");
    assert.equal(fcP9.autoSharedBorderStyle,"solid",".auto-shared has solid border in forced-colors");
    assert.equal(fcP9.autoSharedBorder,fcP9.canvasText,".auto-shared border uses CanvasText");
    assert.equal(fcP9.pluginCardBorder,fcP9.canvasText,".plugin-card border uses CanvasText (Pass 9 plugins #6)");
    assert.match(fcP9.homeRingImg,/conic-gradient/,".home-ring::before keeps conic-gradient in forced-colors");
    assert.equal(fcP9.tileBarBg,fcP9.buttonText,".tile-sizes i uses ButtonText");

    // Hovering (without focusing) an aria-disabled menu button must keep GrayText (Pass 9 ui #1):
    await page.evaluate(() => {
        const m = document.createElement("div");
        m.id = "p9-hover-menu";
        m.className = "ui-menu";
        m.popover = "manual";
        m.style.cssText = "position:fixed;top:20px;left:20px";
        const b = document.createElement("button");
        b.id = "p9-hover-dis";
        b.setAttribute("aria-disabled","true");
        const sm = document.createElement("small");
        sm.className = "ui-quiet";
        sm.textContent = "사유";
        b.append(document.createTextNode("호버 비활성"),sm);
        m.append(b);
        document.body.append(m);
        m.showPopover();
    });
    await page.locator("#p9-hover-dis").hover();
    const hoverDis = await page.evaluate(() => {
        const b = document.querySelector("#p9-hover-dis");
        const sm = b.querySelector("small");
        const res = {color:getComputedStyle(b).color,bg:getComputedStyle(b).backgroundColor,smColor:getComputedStyle(sm).color};
        document.querySelector("#p9-hover-menu").remove();
        return res;
    });
    assert.equal(hoverDis.color,fcP9.grayText,"hovered unfocused aria-disabled menu button keeps GrayText");
    assert.equal(hoverDis.smColor,fcP9.grayText,"hovered unfocused aria-disabled menu small keeps GrayText");
    assert.notEqual(hoverDis.bg,fcP9.highlight,"hovered unfocused aria-disabled menu button must not use Highlight bg");

    // Pass 10 home #1 & accounts #2: forced-colors for .applet-past>button[aria-pressed=true] and .ui-toggle input[aria-disabled=true]:
    const fcP10 = await page.evaluate(() => {
        const host = document.createElement("div");
        host.style.cssText = "position:fixed;top:0;left:0;z-index:9999";
        const past = document.createElement("div");
        past.className = "applet-past";
        const pastBtn = document.createElement("button");
        pastBtn.setAttribute("aria-pressed","true");
        pastBtn.textContent = "지난 실행";
        past.append(pastBtn);
        const disTog = document.createElement("label");
        disTog.className = "ui-toggle";
        const disInp = document.createElement("input");
        disInp.type = "checkbox";
        disInp.setAttribute("aria-disabled","true");
        disTog.append(disInp,document.createTextNode("비활성 꺼짐"));
        const disTogOn = document.createElement("label");
        disTogOn.className = "ui-toggle";
        const disInpOn = document.createElement("input");
        disInpOn.type = "checkbox";
        disInpOn.checked = true;
        disInpOn.setAttribute("aria-disabled","true");
        disTogOn.append(disInpOn,document.createTextNode("비활성 켜짐"));
        host.append(past,disTog,disTogOn);
        document.body.append(host);
        const res = {
            pastBg:getComputedStyle(pastBtn).backgroundColor,
            pastColor:getComputedStyle(pastBtn).color,
            disTogColor:getComputedStyle(disTog).color,
            disInpOutline:getComputedStyle(disInp).outlineColor,
            disInpOpacity:getComputedStyle(disInp).opacity,
            disInpKnob:getComputedStyle(disInp,"::after").backgroundColor,
            disInpOnBg:getComputedStyle(disInpOn).backgroundColor,
            disInpOnKnob:getComputedStyle(disInpOn,"::after").backgroundColor,
        };
        host.remove();
        return res;
    });
    assert.equal(fcP10.pastBg,fcP9.highlight,".applet-past>button[aria-pressed=true] uses Highlight bg (Pass 10 home #1)");
    assert.equal(fcP10.pastColor,fcP9.highlightText,".applet-past>button[aria-pressed=true] uses HighlightText color (Pass 10 home #1)");
    assert.equal(fcP10.disTogColor,fcP9.grayText,"aria-disabled .ui-toggle label uses GrayText (Pass 10 accounts #2)");
    assert.equal(fcP10.disInpOutline,fcP9.grayText,"aria-disabled .ui-toggle input uses GrayText outline (Pass 10 accounts #2)");
    assert.equal(fcP10.disInpOpacity,"1","aria-disabled .ui-toggle input does not double-dim in forced-colors");
    assert.equal(fcP10.disInpKnob,fcP9.grayText,"aria-disabled unchecked .ui-toggle knob uses GrayText");
    assert.equal(fcP10.disInpOnBg,fcP9.grayText,"aria-disabled checked .ui-toggle track uses GrayText");
    assert.equal(fcP10.disInpOnKnob,fcP9.canvas,"aria-disabled checked .ui-toggle knob uses Canvas");

    // Pass 11 forced-colors checks: load the real panel stylesheets AFTER gallery's contrast.css (matching lazy-loaded production cascade!)
    // so every override is genuinely verified against the real panel selectors (.graph-line, .live-send/.live-question/.live-chip, .git-sides mark, .tile .ui-input, .applet-field>.ui-select):
    const p11PanelCss = ["web/graph/panel.css","web/live/panel.css","web/git/panel.css","web/home/tiles.css","web/applet/applet.css"]
        .map(file => readFileSync(file,"utf8")).join("\n");
    const fcP11 = await page.evaluate(panelCss => {
        const extraStyle = document.createElement("style");
        extraStyle.textContent = panelCss;
        document.head.append(extraStyle);
        const probe = (prop,val) => { const d = document.createElement("div"); d.style[prop] = val; document.body.append(d); const got = getComputedStyle(d)[prop]; d.remove(); return got; };
        const host = document.createElement("div");
        try {
            const notice = document.createElement("div"); notice.className = "ui-notice";
            const strip = document.createElement("div"); strip.className = "ui-notice strip";
            const code = document.createElement("div"); code.className = "ui-code";
            const out = document.createElement("pre"); out.className = "ui-output";
            const sec = document.createElement("section"); sec.className = "ui-section";
            const nestedSec = document.createElement("section"); nestedSec.className = "ui-section";
            sec.append(nestedSec);
            const grp = document.createElement("div"); grp.className = "ui-group";
            const eff = document.createElement("div"); eff.className = "ui-effects";
            const graphBtn = document.createElement("button"); graphBtn.className = "ui-button"; graphBtn.setAttribute("aria-pressed","true");
            const graphLine = document.createElement("i"); graphLine.className = "graph-line talks"; graphBtn.append(graphLine);
            const liveWrap = document.createElement("div"); liveWrap.className = "live-write";
            const liveSendOn = document.createElement("button"); liveSendOn.className = "ui-button icon live-send";
            const liveSendOff = document.createElement("button"); liveSendOff.className = "ui-button icon live-send"; liveSendOff.setAttribute("aria-disabled","true");
            liveWrap.append(liveSendOn,liveSendOff);
            const liveQ = document.createElement("div"); liveQ.className = "live-question";
            const liveChip = document.createElement("span"); liveChip.className = "live-chip";
            const gitSides = document.createElement("div"); gitSides.className = "git-sides";
            const gitMark = document.createElement("mark"); gitMark.textContent = "diff"; gitSides.append(gitMark);
            const tile = document.createElement("div"); tile.className = "tile";
            const tileInput = document.createElement("input"); tileInput.className = "ui-input"; tile.append(tileInput);
            const appField = document.createElement("div"); appField.className = "applet-field";
            const appSel = document.createElement("button"); appSel.className = "ui-select";
            const appSelDis = document.createElement("button"); appSelDis.className = "ui-select"; appSelDis.disabled = true;
            appField.append(appSel,appSelDis);
            host.append(notice,strip,code,out,sec,grp,eff,graphBtn,liveWrap,liveQ,liveChip,gitSides,tile,appField);
            document.body.append(host);
            const cs = el => getComputedStyle(el);
            return {
                canvasText:probe("color","CanvasText"),
                buttonText:probe("color","ButtonText"),
                markBg:probe("backgroundColor","Mark"),
                markText:probe("color","MarkText"),
                noticeBorder:[cs(notice).borderTopWidth,cs(notice).borderTopColor],
                stripWidths:[cs(strip).borderTopWidth,cs(strip).borderBottomWidth,cs(strip).borderTopColor],
                codeBorder:[cs(code).borderTopWidth,cs(code).borderTopColor],
                outBorder:[cs(out).borderTopWidth,cs(out).borderTopColor],
                secBorder:[cs(sec).borderTopWidth,cs(sec).borderTopColor],
                nestedSecBorder:cs(nestedSec).borderTopWidth,
                grpBorder:[cs(grp).borderTopWidth,cs(grp).borderTopColor],
                effBorder:[cs(eff).borderTopWidth,cs(eff).borderTopColor],
                graphLineColor:cs(graphLine).borderTopColor,
                liveSendOn:[cs(liveSendOn).backgroundColor,cs(liveSendOn).color,cs(liveSendOn).borderTopWidth],
                liveSendOff:[cs(liveSendOff).borderTopWidth,cs(liveSendOff).borderTopColor,cs(liveSendOff).color],
                liveQ:[cs(liveQ).borderTopWidth,cs(liveQ).borderTopColor],
                liveChip:[cs(liveChip).borderTopWidth,cs(liveChip).borderTopColor],
                gitMark:[cs(gitMark).backgroundColor,cs(gitMark).color],
                tileInput:[cs(tileInput).borderTopWidth,cs(tileInput).borderTopColor],
                appSel:[cs(appSel).borderTopWidth,cs(appSel).borderTopColor],
                appSelDis:[cs(appSelDis).borderTopWidth,cs(appSelDis).borderTopColor,cs(appSelDis).color],
            };
        } finally {
            host.remove();
            extraStyle.remove();
        }
    },p11PanelCss);
    assert.deepEqual(fcP11.noticeBorder,["1px",fcP11.canvasText],".ui-notice gets CanvasText border in forced-colors (Pass 11 ui #1)");
    assert.deepEqual(fcP11.stripWidths,["1px","0px",fcP11.canvasText],".ui-notice.strip preserves top-only hairline (Pass 11 ui #1)");
    assert.deepEqual(fcP11.codeBorder,["1px",fcP11.canvasText],".ui-code gets 1px CanvasText border (Pass 11 ui #2)");
    assert.deepEqual(fcP11.outBorder,["1px",fcP11.canvasText],".ui-output gets 1px CanvasText border (Pass 11 ui #2)");
    assert.deepEqual(fcP11.secBorder,["1px",fcP11.canvasText],".ui-section gets CanvasText border (Pass 11 ui #2)");
    assert.equal(fcP11.nestedSecBorder,"0px","nested .ui-section .ui-section stays borderless (Pass 11 ui #2)");
    assert.deepEqual(fcP11.grpBorder,["1px",fcP11.canvasText],".ui-group gets CanvasText border (Pass 11 ui #2)");
    assert.deepEqual(fcP11.effBorder,["1px",fcP11.canvasText],".ui-effects gets CanvasText border (Pass 11 ui #2)");
    assert.equal(fcP11.graphLineColor,fcP9.highlightText,"pressed .graph-line uses HighlightText border-top-color (Pass 11 sessions #2)");
    assert.deepEqual(fcP11.liveSendOn,[fcP9.highlight,fcP9.highlightText,"1px"],"enabled .live-send uses Highlight/HighlightText (Pass 11 live #1)");
    assert.deepEqual(fcP11.liveSendOff,["1px",fcP9.grayText,fcP9.grayText],"disabled .live-send uses GrayText border and color (Pass 11 live #1)");
    assert.deepEqual(fcP11.liveQ,["1px",fcP11.canvasText],".live-question gets 1px CanvasText border (Pass 11 live #2)");
    assert.deepEqual(fcP11.liveChip,["1px",fcP11.canvasText],".live-chip gets 1px CanvasText border (Pass 11 live #2)");
    assert.deepEqual(fcP11.gitMark,[fcP11.markBg,fcP11.markText],".git-sides mark uses Mark/MarkText (Pass 11 git #2)");
    assert.deepEqual(fcP11.tileInput,["1px",fcP11.canvasText],".tile .ui-input gets 1px CanvasText border (Pass 11 home #3)");
    assert.deepEqual(fcP11.appSel,["1px",fcP11.buttonText],".applet-field>.ui-select gets 1px ButtonText border (Pass 11 home #4)");
    assert.deepEqual(fcP11.appSelDis,["1px",fcP9.grayText,fcP9.grayText],"disabled .applet-field>.ui-select uses GrayText (Pass 11 home #4)");

    // Pass 12 forced-colors checks: forced-color-adjust:none on .ui-toggle/.ui-check/.ui-dot/.ui-skeleton,
    // plus real panel CSS for body>aside, .msgs-item/.work-card/.work-result, .talk-send, .thread-ask/.thread-card/.thread-prepare,
    // .talk-bubble/.talk-answer code/pre, .dash-widget/.dash-group/.dash-chip, .acct-list/.sys-news, .ui-mark, .talk-pin:
    const p12PanelCss = ["web/app/app.css","web/assistant/panel.css","web/home/panel.css","web/applet/applet.css","web/messages/panel.css","web/sessions/parts/work.css","web/threads/view.css","web/dashboard/panel.css","web/accounts/panel.css","web/system/panel.css","web/talk/viewer.css","web/talk/view.css","web/git/panel.css"]
        .map(file => readFileSync(file,"utf8")).join("\n");
    const fcP12 = await page.evaluate(panelCss => {
        const extra = document.createElement("style");
        extra.textContent = panelCss;
        document.head.append(extra);
        const host = document.createElement("div");
        try {
            const tog = document.createElement("label"); tog.className = "ui-toggle";
            const togInp = document.createElement("input"); togInp.type = "checkbox"; togInp.checked = true; tog.append(togInp);
            const chk = document.createElement("label"); chk.className = "ui-check";
            const chkInp = document.createElement("input"); chkInp.type = "checkbox"; chkInp.checked = true; chk.append(chkInp);
            const dotOn = document.createElement("span"); dotOn.className = "ui-dot good";
            const dotOff = document.createElement("span"); dotOff.className = "ui-dot off";
            const skel = document.createElement("div"); skel.className = "ui-skeleton";
            const skelI = document.createElement("i"); skel.append(skelI);
            const aside = document.createElement("aside");
            const msgsItem = document.createElement("div"); msgsItem.className = "msgs-item";
            const workCard = document.createElement("div"); workCard.className = "work-card";
            const workRes = document.createElement("pre"); workRes.className = "work-result";
            const talkWrite = document.createElement("div"); talkWrite.className = "talk-write";
            const talkSendOn = document.createElement("button"); talkSendOn.className = "ui-button icon talk-send";
            const talkSendOff = document.createElement("button"); talkSendOff.className = "ui-button icon talk-send"; talkSendOff.setAttribute("aria-disabled","true");
            talkWrite.append(talkSendOn,talkSendOff);
            const thAsk = document.createElement("article"); thAsk.className = "thread-ask";
            const thCard = document.createElement("button"); thCard.className = "thread-card";
            const thPrep = document.createElement("div"); thPrep.className = "thread-prepare";
            const bubble = document.createElement("div"); bubble.className = "talk-bubble";
            const ans = document.createElement("div"); ans.className = "talk-answer";
            const ansCode = document.createElement("code"); const ansPre = document.createElement("pre");
            ans.append(ansCode,ansPre);
            const dashW = document.createElement("div"); dashW.className = "dash-widget";
            const homeView = document.createElement("div"); homeView.className = "home";
            const homeDashW = document.createElement("div"); homeDashW.className = "dash-widget";
            homeView.append(homeDashW);
            const appMaking = document.createElement("div"); appMaking.className = "applet-making";
            const appPic = document.createElement("div"); appPic.className = "applet-picture";
            appMaking.append(appPic);
            const tileCov = document.createElement("div"); tileCov.className = "tile-cover";
            const tileCovBtn = document.createElement("button"); tileCovBtn.className = "ui-button icon"; tileCovBtn.setAttribute("aria-disabled","true");
            tileCov.append(tileCovBtn);
            const dashG = document.createElement("div"); dashG.className = "dash-group";
            const dashC = document.createElement("button"); dashC.className = "dash-chip";
            const acct = document.createElement("div"); acct.className = "acct-list"; acct.textContent = "row";
            const sysN = document.createElement("div"); sysN.className = "sys-news";
            const mark = document.createElement("mark"); mark.className = "ui-mark";
            const pin = document.createElement("span"); pin.className = "talk-pin";
            const picRetry = document.createElement("button"); picRetry.className = "talk-picture"; picRetry.textContent = "다시 불러오기";
            const picLoad = document.createElement("button"); picLoad.className = "talk-picture"; picLoad.disabled = true; picLoad.textContent = "그림을 불러오는 중";
            const gitSelRow = document.createElement("div"); gitSelRow.className = "git-row"; gitSelRow.setAttribute("aria-selected","true");
            const gitSelDisBtn = document.createElement("button"); gitSelDisBtn.className = "ui-button"; gitSelDisBtn.setAttribute("aria-disabled","true"); gitSelDisBtn.textContent = "막힘";
            gitSelRow.append(gitSelDisBtn);
            host.append(tog,chk,dotOn,dotOff,skel,msgsItem,workCard,workRes,talkWrite,thAsk,thCard,thPrep,bubble,ans,dashW,homeView,appMaking,tileCov,dashG,dashC,acct,sysN,mark,pin,picRetry,picLoad,gitSelRow);
            document.body.append(aside,host);
            const cs = (el,pseudo) => getComputedStyle(el,pseudo);
            const res = {
                togFca:cs(togInp).forcedColorAdjust,
                togBg:cs(togInp).backgroundColor,
                chkFca:cs(chkInp).forcedColorAdjust,
                chkBorder:cs(chkInp).borderTopColor,
                chkBg:cs(chkInp).backgroundColor,
                dotFca:cs(dotOn).forcedColorAdjust,
                dotOnBg:cs(dotOn).backgroundColor,
                dotOffBg:cs(dotOff).backgroundColor,
                skelFca:cs(skelI,"::before").forcedColorAdjust,
                skelAnim:cs(skelI,"::before").animationName,
                asideBorder:[cs(aside).borderRightWidth,cs(aside).borderRightColor],
                msgsBorder:[cs(msgsItem).borderTopWidth,cs(msgsItem).borderTopColor],
                workCardBorder:[cs(workCard).borderTopWidth,cs(workCard).borderTopColor],
                workResBorder:[cs(workRes).borderTopWidth,cs(workRes).borderTopColor],
                talkSendOn:[cs(talkSendOn).backgroundColor,cs(talkSendOn).color,cs(talkSendOn).borderTopWidth],
                talkSendOff:[cs(talkSendOff).borderTopWidth,cs(talkSendOff).borderTopColor,cs(talkSendOff).color],
                thAsk:[cs(thAsk).borderTopWidth,cs(thAsk).borderTopColor],
                thCard:[cs(thCard).borderTopWidth,cs(thCard).borderTopColor],
                thPrep:[cs(thPrep).borderTopWidth,cs(thPrep).borderTopColor],
                bubble:[cs(bubble).borderTopWidth,cs(bubble).borderTopColor],
                ansCode:[cs(ansCode).borderTopWidth,cs(ansCode).borderTopColor],
                ansPre:[cs(ansPre).borderTopWidth,cs(ansPre).borderTopColor],
                dashW:[cs(dashW).borderTopWidth,cs(dashW).borderTopColor],
                homeDashW:cs(homeDashW).borderTopWidth,
                appMakingPic:cs(appPic).borderTopWidth,
                tileCovDisBorder:cs(tileCovBtn).borderTopColor,
                dashG:[cs(dashG).borderTopWidth,cs(dashG).borderTopColor],
                dashC:[cs(dashC).borderTopWidth,cs(dashC).borderTopColor],
                acct:[cs(acct).borderTopWidth,cs(acct).borderTopColor],
                sysN:[cs(sysN).borderTopWidth,cs(sysN).borderTopColor],
                mark:[cs(mark).backgroundColor,cs(mark).color],
                pin:[cs(pin).backgroundColor,cs(pin).color],
                picRetry:[cs(picRetry).borderTopWidth,cs(picRetry).borderTopColor,parseFloat(cs(picRetry).minHeight)],
                picLoad:[cs(picLoad).borderTopWidth,cs(picLoad).borderTopColor,cs(picLoad).color],
                gitSelDis:[cs(gitSelDisBtn).color,cs(gitSelDisBtn).borderTopColor],
            };
            aside.remove();
            return res;
        } finally {
            host.remove();
            extra.remove();
        }
    },p12PanelCss);
    assert.equal(fcP12.togFca,"none",".ui-toggle input sets forced-color-adjust:none (Pass 12 ui #1)");
    assert.equal(fcP12.togBg,fcP9.highlight,"checked .ui-toggle uses Highlight bg");
    assert.equal(fcP12.chkFca,"none",".ui-check input sets forced-color-adjust:none (Pass 12 ui #1)");
    assert.equal(fcP12.chkBorder,fcP9.highlight,"checked .ui-check uses Highlight border");
    assert.equal(fcP12.chkBg,fcP9.highlight,"checked .ui-check uses Highlight bg");
    assert.equal(fcP12.dotFca,"none",".ui-dot sets forced-color-adjust:none (Pass 12 ui #2)");
    assert.equal(fcP12.dotOnBg,fcP11.canvasText,"active .ui-dot uses CanvasText bg");
    assert.equal(fcP12.dotOffBg,fcP9.canvas,"off .ui-dot stays hollow Canvas bg");
    assert.equal(fcP12.skelFca,"none",".ui-skeleton i::before sets forced-color-adjust:none (Pass 12 ui #3)");
    assert.equal(fcP12.skelAnim,"none",".ui-skeleton disables var(--hover) animation in forced-colors");
    assert.deepEqual(fcP12.asideBorder,["1px",fcP11.canvasText],"body>aside gets CanvasText right border (Pass 12 app #3)");
    assert.deepEqual(fcP12.msgsBorder,["1px",fcP11.canvasText],".msgs-item gets CanvasText border (Pass 12 sessions #7)");
    assert.deepEqual(fcP12.workCardBorder,["1px",fcP11.canvasText],".work-card gets CanvasText border (Pass 12 sessions #7)");
    assert.deepEqual(fcP12.workResBorder,["1px",fcP11.canvasText],".work-result gets CanvasText border (Pass 12 sessions #7)");
    assert.deepEqual(fcP12.talkSendOn,[fcP9.highlight,fcP9.highlightText,"1px"],"enabled .talk-send uses Highlight/HighlightText (Pass 12 threads #3)");
    assert.deepEqual(fcP12.talkSendOff,["1px",fcP9.grayText,fcP9.grayText],"disabled .talk-send uses GrayText (Pass 12 threads #3)");
    assert.deepEqual(fcP12.thAsk,["1px",fcP11.canvasText],".thread-ask gets CanvasText border (Pass 12 threads #4)");
    assert.deepEqual(fcP12.thCard,["1px",fcP11.buttonText],".thread-card gets ButtonText border (Pass 12 threads #4)");
    assert.deepEqual(fcP12.thPrep,["1px",fcP11.canvasText],".thread-prepare gets CanvasText border (Pass 12 threads #4)");
    assert.deepEqual(fcP12.bubble,["1px",fcP11.canvasText],".talk-bubble gets CanvasText border (Pass 12 threads #5)");
    assert.deepEqual(fcP12.ansCode,["1px",fcP11.canvasText],".talk-answer code gets CanvasText border (Pass 12 threads #5)");
    assert.deepEqual(fcP12.ansPre,["1px",fcP11.canvasText],".talk-answer pre gets CanvasText border (Pass 12 threads #5)");
    assert.deepEqual(fcP12.dashW,["1px",fcP11.canvasText],".dash-widget gets CanvasText border (Pass 12 home #3)");
    assert.equal(fcP12.homeDashW,"0px",".home:not(.home-editing) .dash-widget preserves border:0 in forced-colors");
    assert.equal(fcP12.appMakingPic,"0px",".applet-making>.applet-picture preserves border:0 in forced-colors");
    assert.equal(fcP12.tileCovDisBorder,fcP9.grayText,"disabled .tile-cover>.ui-button.icon keeps GrayText border in forced-colors");
    assert.deepEqual(fcP12.dashG,["1px",fcP11.canvasText],".dash-group gets CanvasText border (Pass 12 home #3)");
    assert.deepEqual(fcP12.dashC,["1px",fcP11.buttonText],".dash-chip gets ButtonText border (Pass 12 home #3)");
    assert.deepEqual(fcP12.acct,["1px",fcP11.canvasText],".acct-list gets CanvasText border (Pass 12 accounts #2)");
    assert.deepEqual(fcP12.sysN,["1px",fcP11.canvasText],".sys-news gets CanvasText border (Pass 12 accounts #3)");
    assert.deepEqual(fcP12.mark,[fcP11.markBg,fcP11.markText],".ui-mark uses Mark/MarkText");
    assert.deepEqual(fcP12.pin,[fcP9.highlight,fcP9.highlightText],".talk-pin uses Highlight/HighlightText");
    assert.deepEqual(fcP12.picRetry.slice(0,2),["1px",fcP11.buttonText],"non-image button.talk-picture gets 1px ButtonText border (Pass 13 talk #1)");
    assert.ok(fcP12.picRetry[2] >= 28,"non-image button.talk-picture meets minimum target height (Pass 13 talk #1)");
    assert.deepEqual(fcP12.picLoad,["1px",fcP9.grayText,fcP9.grayText],"disabled non-image button.talk-picture uses GrayText (Pass 13 talk #1)");
    assert.deepEqual(fcP12.gitSelDis,[fcP9.grayText,fcP9.grayText],"disabled button inside selected .git-row keeps GrayText in forced-colors (Pass 13 git #5)");

    // Pass 18 ui #1: disabled buttons and blocked .tools .tool must NOT double-dim with opacity:0.5 in forced-colors (even with app.css + screen.css loaded after contrast.css)!
    const p18Css = ["web/app/app.css","web/app/screen.css"].map(file => readFileSync(file,"utf8")).join("\n");
    const fcP18 = await page.evaluate(css => {
        const extra = document.createElement("style");
        extra.textContent = css;
        document.head.append(extra);
        const host = document.createElement("div");
        try {
            const plainDis = document.createElement("button"); plainDis.disabled = true; plainDis.textContent = "비활성";
            const selDis = document.createElement("button"); selDis.className = "ui-select"; selDis.disabled = true;
            const picDis = document.createElement("button"); picDis.className = "talk-picture"; picDis.disabled = true;
            const uiDis = document.createElement("button"); uiDis.className = "ui-button"; uiDis.setAttribute("aria-disabled","true");
            const tools = document.createElement("div"); tools.className = "tools";
            const toolDis = document.createElement("button"); toolDis.className = "tool"; toolDis.setAttribute("aria-disabled","true");
            tools.append(toolDis);
            host.append(plainDis,selDis,picDis,uiDis,tools);
            document.body.append(host);
            return {
                plainDis:getComputedStyle(plainDis).opacity,
                selDis:getComputedStyle(selDis).opacity,
                picDis:getComputedStyle(picDis).opacity,
                uiDis:getComputedStyle(uiDis).opacity,
                toolDis:getComputedStyle(toolDis).opacity,
            };
        } finally {
            host.remove();
            extra.remove();
        }
    },p18Css);
    assert.deepEqual(fcP18,{plainDis:"1",selDis:"1",picDis:"1",uiDis:"1",toolDis:"1"},"disabled buttons and blocked toolbar tools must stay opacity:1 in forced-colors (Pass 18 ui #1)");
    await page.emulateMedia({forcedColors:"none"});

    // Pass 10 accounts #2 (normal mode): aria-disabled .ui-toggle input dims to opacity 0.5:
    const normDisTogOpacity = await page.evaluate(() => {
        const lbl = document.createElement("label");
        lbl.className = "ui-toggle";
        const inp = document.createElement("input");
        inp.type = "checkbox";
        inp.setAttribute("aria-disabled","true");
        lbl.append(inp,document.createTextNode("비활성"));
        document.body.append(lbl);
        const op = getComputedStyle(inp).opacity;
        lbl.remove();
        return op;
    });
    assert.equal(normDisTogOpacity,"0.5","aria-disabled .ui-toggle input uses opacity 0.5 in normal mode (Pass 10 accounts #2)");

    // Pass 10 ui #2: keyboard Tab onto iconButton -> Escape clears `over` so subsequent pointer hover still opens tooltip:
    const tipIconBtn = part("iconButton").locator("button.icon[data-tip]:not([aria-disabled=true]):not([aria-busy=true])").first();
    await page.mouse.move(1,1);
    await tipIconBtn.focus();
    await page.keyboard.press("Escape");
    await tipIconBtn.hover();
    await page.locator(".ui-tip:popover-open").waitFor({timeout:2000});
    assert.equal(await page.locator(".ui-tip:popover-open").count(),1,"hovering iconButton after focus + Escape must still open tooltip (Pass 10 ui #2)");
    await page.mouse.move(1,1);

    // Pass 9 ui #6: prefers-reduced-motion: reduce eliminates transition duration on .ui-toggle input and ::after:
    await page.emulateMedia({reducedMotion:"reduce"});
    const toggleTrans = await page.evaluate(() => {
        const inp = document.querySelector(".ui-toggle input");
        return {input:getComputedStyle(inp).transitionDuration,after:getComputedStyle(inp,"::after").transitionDuration};
    });
    assert.equal(toggleTrans.input,"0s",".ui-toggle input must have 0s transition under prefers-reduced-motion: reduce (Pass 9 ui #6)");
    assert.equal(toggleTrans.after,"0s",".ui-toggle input::after must have 0s transition under prefers-reduced-motion: reduce (Pass 9 ui #6)");
    await page.emulateMedia({reducedMotion:"no-preference"});
    pass("tooltip hides with hidden target, movingMenu aligns in transformed dialogs, forced-colors styles disabled/pressed/drop/current/apart/dock/cross-screen states, and toggle honors reduced motion");

    // Pass 8 ui #1: active toast already on screen moves into a newly opened modal <dialog> (and back to body when it closes) without stealing focus.
    await part("toast").getByRole("button",{name:"input",exact:true}).click();
    await toastRegion.locator(".ui-toast").first().waitFor();
    assert.equal(await toastRegion.evaluate(el => el.parentElement === document.body),true,"toast starts in document.body");
    await part("dialog").getByRole("button",{name:"확인"}).click();
    await dialog.waitFor();
    await settle();
    assert.equal(await toastRegion.evaluate(el => el.parentElement === document.querySelector("dialog:modal")),true,"opening modal dialog promotes existing toast into topmost dialog:modal (Pass 8 ui #1)");
    assert.equal(await toastRegion.evaluate(el => el.matches(":popover-open")),true,"promoted toast stays popover-open above dialog backdrop");
    assert.equal(await page.evaluate(() => document.querySelector("dialog:modal")?.contains(document.activeElement) && !document.querySelector(".ui-toasts")?.contains(document.activeElement)),true,"dialog keeps focus and toast does not steal it");
    // Close toast directly inside open modal dialog (proves it is interactive and not inert behind backdrop!):
    await toastRegion.getByRole("button",{name:"메시지 닫기"}).first().click();
    await toastRegion.locator(".ui-toast").waitFor({state:"detached"});
    await page.keyboard.press("Escape");
    await closed();
    // Re-open toast, open modal, close modal -> toast moves back to document.body and stays open!
    await part("toast").getByRole("button",{name:"input",exact:true}).click();
    await toastRegion.locator(".ui-toast").first().waitFor();
    await part("dialog").getByRole("button",{name:"확인"}).click();
    await dialog.waitFor();
    await settle();
    assert.equal(await toastRegion.evaluate(el => el.parentElement === document.querySelector("dialog:modal")),true);
    await page.keyboard.press("Escape");
    await closed();
    assert.equal(await toastRegion.evaluate(el => el.parentElement === document.body && el.matches(":popover-open")),true,"closing modal returns active toast to document.body");
    await toastRegion.getByRole("button",{name:"메시지 닫기"}).first().click();
    await toastRegion.locator(".ui-toast").waitFor({state:"detached"});
    pass("Pass 8 ui #1: active toast promotes into newly opened modal dialog without stealing focus and stays interactive");

    // Step 4 P6A ui #1: notice copy failure shows selectable fallback code block, selects it, and removes it once retry succeeds.
    const defectNotice = part("notice").locator(".ui-notice.defect").first();
    await page.evaluate(() => {
        window.__origWriteText = navigator.clipboard.writeText.bind(navigator.clipboard);
        navigator.clipboard.writeText = () => Promise.reject(new DOMException("blocked","NotAllowedError"));
    });
    await defectNotice.getByRole("button",{name:"오류 정보 복사"}).click();
    await defectNotice.getByText("복사하지 못했습니다. 골라 둔 오류 정보를 직접 복사하세요.").waitFor();
    const fallbackCode = defectNotice.locator("pre.ui-output code");
    await fallbackCode.waitFor();
    assert.equal(await fallbackCode.textContent(),"번호: 4821-0937");
    assert.equal(await page.evaluate(() => window.getSelection()?.toString()),"번호: 4821-0937","copy failure selects fallback error text for direct copy");
    await page.evaluate(() => { navigator.clipboard.writeText = window.__origWriteText; });
    await defectNotice.getByRole("button",{name:"오류 정보 복사"}).click();
    await defectNotice.getByText("복사했습니다.").waitFor();
    assert.equal(await fallbackCode.count(),0,"successful retry removes fallback pre block");

    // Step 4 P6A ui #2: dimmed choice option shows tooltip on keyboard ArrowRight, hides on Escape and blur.
    const choiceGroup = part("choice").getByRole("radiogroup").first();
    await choiceGroup.getByRole("radio",{name:"Claude"}).focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await shownTip.waitFor();
    assert.equal(await shownTip.textContent(),"설치되어 있지 않습니다.");
    await page.keyboard.press("Escape");
    await shownTip.waitFor({state:"hidden"});
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowRight");
    await shownTip.waitFor();
    await page.evaluate(() => { document.activeElement?.blur(); });
    await shownTip.waitFor({state:"hidden"});

    // Step 4 P6A ui #3: short viewport right-edge scrollable select fits inside viewport after scrollbar widens it.
    await page.setViewportSize({width:500,height:200});
    const clockOpener = part("field").getByRole("combobox",{name:"시각"});
    await clockOpener.evaluate(el => { el.style.cssText = "position:fixed;right:8px;top:8px;width:90px;z-index:9"; });
    await clockOpener.click();
    const tallList = page.locator(".ui-menu:popover-open");
    await tallList.waitFor();
    const tallBox = await tallList.boundingBox();
    assert.ok(tallBox.x >= 7 && tallBox.x + tallBox.width <= 500 - 7,`scrollable right-edge popup must stay within viewport: ${JSON.stringify(tallBox)}`);
    await page.keyboard.press("Escape");
    await tallList.waitFor({state:"hidden"});
    await clockOpener.evaluate(el => { el.style.cssText = ""; });
    await page.setViewportSize({width:1440,height:900});
    pass("Pass 6 ui #1-#3: notice copy fallback, dimmed choice keyboard tooltip, and scrollable right-edge popup bounds");

    // Pass 13 ui motion (no-preference): leaving <dialog> clears focus + sets aria-hidden/inert synchronously, and closing .ui-menu disables pointer-events.
    await page.emulateMedia({reducedMotion:"no-preference"});
    const askOpener = part("dialog").getByRole("button",{name:"확인"});
    await askOpener.click();
    await dialog.waitFor();
    await askOpener.evaluate(el => { el.hidden = true; });
    await page.keyboard.press("Escape");
    const leavingState = await page.evaluate(() => {
        const d = document.querySelector("dialog:not([open])");
        return d ? {ariaHidden:d.getAttribute("aria-hidden"),inert:d.inert,containsActive:d.contains(document.activeElement)} : null;
    });
    assert.ok(leavingState,"leaving dialog stays connected during ui-sink exit animation under no-preference");
    assert.equal(leavingState.ariaHidden,"true","leaving dialog sets aria-hidden=true during exit animation");
    assert.equal(leavingState.inert,true,"leaving dialog sets inert=true during exit animation");
    assert.equal(leavingState.containsActive,false,"leaving dialog must not trap document.activeElement during exit animation");
    // Opening a second dialog immediately while the first is still fading out exposes only 1 accessible dialog:
    await part("dialog").getByRole("button",{name:"칸 없는 양식"}).click();
    await dialog.waitFor();
    assert.equal(await page.getByRole("dialog").count(),1,"only the open dialog is exposed in the accessibility tree during previous exit animation");
    await page.keyboard.press("Escape");
    await closed();
    await page.evaluate(() => { for (const b of document.querySelectorAll('[data-part="dialog"] button')) b.hidden = false; });

    // Closing .ui-menu disables pointer-events immediately while transitioning out:
    const menuTrigger = page.getByRole("button",{name:"프로젝트 메뉴"});
    await menuTrigger.click();
    const openMenu = page.locator(".ui-menu:popover-open");
    await openMenu.waitFor();
    const menuId = await openMenu.getAttribute("id");
    await page.keyboard.press("Escape");
    const closingPointer = await page.evaluate(id => getComputedStyle(document.getElementById(id)).pointerEvents,menuId);
    assert.equal(closingPointer,"none","closing .ui-menu must have pointer-events: none during close transition");
    pass("Pass 13 ui motion: leaving dialog clears focus & hides from a11y tree, and closing menu ignores pointer events");

    // Pass 14 ui #3-#4: tabs padding >= 3px (no clipped focus ring) and disabled controls skip :active press motion.
    const tabsPad = await part("tabs").locator(".ui-tabs").first().evaluate(el => {
        const s = getComputedStyle(el);
        return {pt:parseFloat(s.paddingTop),pl:parseFloat(s.paddingLeft)};
    });
    assert.ok(tabsPad.pt >= 3 && tabsPad.pl >= 3,"ui-tabs padding must be >= 3px to avoid clipping 3px focus ring: " + JSON.stringify(tabsPad));
    const motionRuleText = readFileSync(join(process.cwd(),"web/ui/motion.css"),"utf8");
    assert.match(motionRuleText,/\.ui-button\.icon\):active:not\(\[aria-disabled=true\],:disabled,\[aria-busy=true\]\)/);
    assert.match(motionRuleText,/\.ui-toggle:active input:not\(:disabled,\[aria-disabled=true\],\[aria-busy=true\]\):after/);
    assert.match(motionRuleText,/\.ui-check:active input:not\(:disabled,\[aria-disabled=true\],\[aria-busy=true\]\)/);
    pass("Pass 14 ui #3-#4: tabs focus padding >= 3px and disabled controls excluded from active press motion");

    // Pass 15 ui #1-#3 & graph #1:
    // #1: under reducedMotion:"no-preference", programmatically closing a dialog while a select [popover=auto] is open closes the popover synchronously without disturbing manual toast host.
    await part("dialog").getByRole("button",{name:"목록이 있는 대화상자"}).click();
    await dialog.waitFor();
    const dlgSelect = dialog.getByRole("combobox").first();
    await dlgSelect.click();
    await page.locator(".ui-menu:popover-open").waitFor();
    const afterClose = await page.evaluate(async () => {
        const d = document.querySelector("dialog[open]");
        const sel = d.querySelector('[role="combobox"]');
        d.close();
        // HTML dialog.close() queues the "close" event; wait 1 task (well before the 150ms ui-sink exit animation completes).
        await new Promise(r => setTimeout(r,0));
        return {
            openMenus:document.querySelectorAll(".ui-menu:popover-open").length,
            expanded:sel?.getAttribute("aria-expanded"),
            leaving:document.querySelectorAll("dialog:not([open])").length,
        };
    });
    assert.equal(afterClose.openMenus,0,"programmatic dialog.close() must hide open [popover=auto] menus on close event");
    assert.equal(afterClose.expanded,"false","programmatic dialog.close() must reset combobox aria-expanded=false on close event");
    assert.equal(afterClose.leaving,1,"popover must close immediately on close event while dialog exit animation is still in progress");
    await closed();

    // #2: .ui-table uses layout.css (th fontWeight 600) and keeps visible :focus-visible outline when focused by keyboard.
    await part("dialog").getByRole("button",{name:"넓은 대화상자"}).click();
    await dialog.waitFor();
    const tableInfo = await dialog.locator(".ui-table").first().evaluate(el => {
        const th = el.querySelector("th");
        return {thWeight:th ? getComputedStyle(th).fontWeight : ""};
    });
    assert.equal(tableInfo.thWeight,"600","layout.css must own .ui-table th font-weight (not overridden by duplicate tabs.css rules)");
    await page.keyboard.press("Escape");
    await closed();

    // #3: motion.css checked active toggle thumb translates 13px (matching 15px knob width).
    assert.match(motionRuleText,/\.ui-toggle:active input:not\(:disabled,\[aria-disabled=true\],\[aria-busy=true\]\):checked:after\{translate:13px\}/);

    // graph #1: under forcedColors:"active", contrast.css beats lazy-loaded draw.css across base, faint, own, selected, and focus-visible nodes.
    await page.emulateMedia({forcedColors:"active"});
    const drawCssText = readFileSync(join(process.cwd(),"web/graph/draw.css"),"utf8");
    const graphContrast = await page.evaluate(css => {
        const style = document.createElement("style");
        style.id = "p15-draw-css";
        style.textContent = css;
        document.head.append(style);
        const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
        svg.setAttribute("class","graph-canvas");
        const mk = (cls) => {
            const g = document.createElementNS("http://www.w3.org/2000/svg","g");
            g.setAttribute("class","node " + cls);
            const r = document.createElementNS("http://www.w3.org/2000/svg","rect");
            const t = document.createElementNS("http://www.w3.org/2000/svg","text");
            t.textContent = "n";
            g.append(r,t);
            svg.append(g);
            return {r,t};
        };
        const base = mk("");
        const faint = mk("faint");
        const own = mk("own");
        const sel = mk("selected");
        document.body.append(svg);
        const out = {
            baseStroke:getComputedStyle(base.r).stroke,
            faintStroke:getComputedStyle(faint.r).stroke,
            ownWidth:getComputedStyle(own.r).strokeWidth,
            selStroke:getComputedStyle(sel.r).stroke,
            selWidth:getComputedStyle(sel.r).strokeWidth,
        };
        svg.remove();
        style.remove();
        return out;
    },drawCssText);
    assert.notEqual(graphContrast.faintStroke,graphContrast.baseStroke,"forced-colors faint node stroke must differ from base node stroke");
    assert.notEqual(graphContrast.selStroke,graphContrast.baseStroke,"forced-colors selected node stroke must use distinct Highlight stroke");
    assert.equal(graphContrast.ownWidth,"2px","forced-colors .own node must preserve 2px stroke width");
    assert.equal(graphContrast.selWidth,"2px","forced-colors .selected node must preserve 2px stroke width");
    await page.emulateMedia({forcedColors:"none"});
    pass("Pass 15 ui #1-#3 & graph #1: dialog close hides popovers, layout.css owns .ui-table, toggle thumb translate:13px, and graph forced-colors");

    // Pass 16 ui #1: closing a menu resets typeahead buffer so immediately reopening (<700ms) starts fresh.
    const p16Pick = part("select (quiet)").getByRole("combobox",{name:"AI"});
    await p16Pick.focus();
    await page.keyboard.press("ArrowDown");
    await entry();
    await page.keyboard.press("c");
    assert.equal(await focused(),"Codex","first letter c focuses Codex");
    await page.keyboard.press("Escape");
    await page.locator(".ui-menu:popover-open").waitFor({state:"hidden"});
    await page.keyboard.press("ArrowDown");
    await entry();
    await page.keyboard.press("a");
    assert.match(await focused(),/Antigravity/,"reopening within 700ms must reset typeahead buffer so 'a' matches Antigravity instead of stale 'ca'");
    await page.keyboard.press("Escape");
    await page.locator(".ui-menu:popover-open").waitFor({state:"hidden"});
    pass("Pass 16 ui #1: menu cleanup resets typeahead buffer on reopen");

    // Pass 17 ui #1 & #3:
    // #3: menu() blocks direct showPopover() when opener is aria-disabled/aria-busy, and auto-closes via MutationObserver when opener hides.
    const p17Sel = part("select (quiet)").locator(".ui-select").first();
    const p17Blocked = await p17Sel.evaluate(el => {
        const list = el.popoverTargetElement;
        el.setAttribute("aria-disabled","true");
        list.showPopover();
        const openDis = list.matches(":popover-open");
        el.removeAttribute("aria-disabled");
        el.setAttribute("aria-busy","true");
        list.showPopover();
        const openBusy = list.matches(":popover-open");
        el.removeAttribute("aria-busy");
        return {openDis,openBusy};
    });
    assert.deepEqual(p17Blocked,{openDis:false,openBusy:false},"menu beforetoggle must block direct showPopover when opener is aria-disabled or aria-busy");
    await p17Sel.click();
    await page.locator(".ui-menu:popover-open").waitFor();
    await p17Sel.evaluate(el => { el.parentElement.hidden = true; });
    await page.locator(".ui-menu:popover-open").waitFor({state:"hidden"});
    assert.equal(await p17Sel.getAttribute("aria-expanded"),"false","hiding opener container must auto-close menu popover and reset aria-expanded");
    await p17Sel.evaluate(el => { el.parentElement.hidden = false; });

    // #1: suggest() closes when container hides and on outside pointerdown (bubble phase).
    const p17Suggest = part("suggest").locator("input").first();
    await p17Suggest.scrollIntoViewIfNeeded();
    await p17Suggest.click();
    await p17Suggest.fill("");
    const p17SuggestList = page.locator(".ui-suggest:popover-open");
    await p17SuggestList.waitFor();
    await p17Suggest.evaluate(el => { el.parentElement.hidden = true; });
    await p17SuggestList.waitFor({state:"hidden"});
    assert.equal(await p17Suggest.getAttribute("aria-expanded"),"false","hiding suggest container must auto-close popover");
    await p17Suggest.evaluate(el => { el.parentElement.hidden = false; });
    await p17Suggest.click();
    await p17SuggestList.waitFor();
    await page.mouse.click(5,5);
    await p17SuggestList.waitFor({state:"hidden"});
    pass("Pass 17 ui #1 & #3: menu blocks disabled showPopover and menu/suggest auto-close on hidden/outside");

    // Pass 18 ui #2: closed select() typeahead must ignore letter keys when aria-disabled="true" or aria-busy="true".
    const p18Type = await p17Sel.evaluate(el => {
        const before = el.value;
        let changes = 0;
        const onChange = () => { changes++; };
        el.addEventListener("change",onChange);
        const send = key => el.dispatchEvent(new KeyboardEvent("keydown",{key,bubbles:true,cancelable:true}));
        el.setAttribute("aria-disabled","true");
        send("c"); send("a");
        const afterDis = {value:el.value,changes};
        el.removeAttribute("aria-disabled");
        el.setAttribute("aria-busy","true");
        send("c"); send("a");
        const afterBusy = {value:el.value,changes};
        el.removeAttribute("aria-busy");
        send("c");
        const afterEnabled = {changed:el.value !== before,changes};
        el.value = before;
        el.removeEventListener("change",onChange);
        return {before,afterDis,afterBusy,afterEnabled};
    });
    assert.deepEqual(p18Type.afterDis,{value:p18Type.before,changes:0},"aria-disabled select must ignore closed typeahead");
    assert.deepEqual(p18Type.afterBusy,{value:p18Type.before,changes:0},"aria-busy select must ignore closed typeahead");
    assert.deepEqual(p18Type.afterEnabled,{changed:true,changes:1},"enabled select still accepts closed typeahead");
    pass("Pass 18 ui #1 & #2: forced-colors disabled button opacity:1 and blocked select typeahead guard");

    assert.deepEqual(problems,[]);
    pass("nothing is wider than a phone");
} finally {
    await browser.close();
    server.kill();
}
