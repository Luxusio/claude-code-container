// The parts of web/ui in real Chromium: keyboard, focus, blocked and busy buttons, dialogs, menus, contrast and width.
//   PW=<playwright-core> BIN=<chromium> [SHOTS=<folder>] node scripts/real-tests/ui-parts.mjs
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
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
    const closed = () => page.locator("dialog").waitFor({state:"detached"});
    await part("inbox/notice").waitFor();
    await shot(page,"gallery-1440");

    const blocked = part("button").getByRole("button",{name:"막힘"}).first();
    await blocked.focus();
    await page.keyboard.press("Tab"); await page.keyboard.press("Shift+Tab");
    assert.equal(await page.locator(".ui-tip:popover-open").textContent(),"Docker가 꺼져 있습니다. Docker를 실행하면 누를 수 있습니다.");
    await page.keyboard.press("Enter"); await blocked.click({force:true});
    assert.equal(await blocked.getAttribute("aria-description"),"Docker가 꺼져 있습니다. Docker를 실행하면 누를 수 있습니다.");
    await part("button").getByRole("button",{name:"진행 중인 버튼"}).first().click({force:true});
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
    await dialog.getByRole("button",{name:"취소"}).click({force:true});
    assert.equal(await dialog.count(),1,"it stays open while the change is being sent");
    await dialog.getByText("예시: 저장소가 잠겨 있습니다.").waitFor();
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
    assert.equal(await dialog.count(),1,"not while a change is being sent");
    await dialog.getByText("예시: 저장소가 잠겨 있습니다.").waitFor();
    await dialog.getByRole("button",{name:"취소"}).click(); await closed();
    await page.evaluate(() => { const b = [...document.querySelectorAll('[data-part="dialog"] button')][1]; b.addEventListener("click",() => {
        const box = document.querySelector("dialog[open]"), at = {bubbles:true,clientX:2,clientY:2,detail:2};
        box.dispatchEvent(new PointerEvent("pointerdown",at)); box.dispatchEvent(new MouseEvent("click",at));
    },{once:true}); });
    await part("dialog").getByRole("button",{name:"확인"}).click();
    assert.equal(await dialog.count(),1,"a double click opens it and leaves it open");
    await page.keyboard.press("Escape"); await closed();
    pass("a click beside a dialog closes it, and nothing typed is lost");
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
    await more.click(); await page.getByRole("menu").waitFor(); await more.click(); await page.getByRole("menu").waitFor({state:"hidden"});
    pass("a menu works with arrows, explains a blocked entry and closes with its button");

    const pick = part("picker").getByRole("button",{name:/^AI: /}), entry = () => page.waitForFunction(() => document.activeElement?.closest("[role=menu]"));
    await pick.focus(); await page.keyboard.press("ArrowDown"); await entry();
    assert.equal(await page.getByRole("menuitemradio",{checked:true}).textContent(),"Claude");
    assert.equal(await focused(),"Claude","it begins at the present choice");
    await shot(page,"picker-open");
    await page.keyboard.press("c"); assert.equal(await focused(),"Codex","a letter leads to the next name with it");
    // After a pause a letter begins another name.
    await page.waitForTimeout(800); await page.keyboard.press("a"); await page.keyboard.press("Enter");
    assert.match(await focused(),/Antigravity.*설치되어 있지 않습니다/,"a blocked one says why and is not taken");
    await page.keyboard.press("Home"); await page.keyboard.press("ArrowDown"); await page.keyboard.press("Enter");
    await page.getByRole("menu").waitFor({state:"hidden"});
    assert.equal(await page.evaluate(() => document.activeElement.ariaLabel),"AI: Codex");
    await pick.click(); await page.getByRole("menuitemradio",{name:"Claude"}).click();
    assert.equal(await pick.getAttribute("aria-label"),"AI: Claude");
    assert.equal(await pick.evaluate(e => getComputedStyle(e).outlineStyle),"none","the mouse leaves no outline");
    pass("a picker begins at its choice, finds names by their letters and has an outline only for the keyboard");

    await part("tabs").getByRole("tab",{name:"변경"}).focus(); await page.keyboard.press("ArrowRight");
    assert.equal(await part("tabs").getByRole("tabpanel").textContent(),"history");
    await page.keyboard.press("End"); assert.equal(await part("tabs").getByRole("tab",{selected:true}).textContent(),"브랜치");
    pass("tabs work with arrows");

    for (const kind of ["input","state","outside","unsure","defect"]) for (let i = 0; i < 2; i++) await part("toast").getByRole("button",{name:kind}).click();
    const toasts = page.locator(".ui-toast:not(.leaving)");
    assert.equal(await toasts.count(),5,"the same message is there once");
    const offers = async kind => (await page.locator(".ui-toast:not(.leaving) .ui-notice." + kind).getByRole("button").allTextContents()).join();
    assert.deepEqual([await offers("input"),await offers("state"),await offers("outside"),await offers("unsure"),await offers("defect")],
        ["","","다시 시도","상태 확인","상태 확인,오류 정보 복사"]);
    await shot(page,"toasts-open");
    assert.deepEqual(await faint(page),[],"notices of every kind in both themes");
    while (await toasts.count()) await toasts.first().getByRole("button",{name:"메시지 닫기"}).click();
    pass("each kind offers only what is safe");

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
    assert.deepEqual(problems,[]);
    pass("nothing is wider than a phone");
} finally {
    await browser.close();
    server.kill();
}
