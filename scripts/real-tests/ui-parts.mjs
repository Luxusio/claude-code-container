// The parts of web/ui in real Chromium: keyboard, focus, blocked and busy buttons, dialogs, menus, contrast and width.
//   PW=<playwright-core> BIN=<chromium> [SHOTS=<folder>] node scripts/real-tests/ui-parts.mjs
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";

const { chromium } = createRequire(import.meta.url)(process.env.PW || "playwright-core");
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

    await part("tabs").getByRole("tab",{name:"변경"}).focus(); await page.keyboard.press("ArrowRight");
    assert.equal(await part("tabs").getByRole("tabpanel").textContent(),"history");
    await page.keyboard.press("End"); assert.equal(await part("tabs").getByRole("tab",{selected:true}).textContent(),"브랜치");
    pass("tabs work with arrows");

    for (const kind of ["input","state","outside","unsure","defect"]) for (let i = 0; i < 2; i++) await part("toast").getByRole("button",{name:kind}).click();
    const toasts = page.locator(".ui-toast");
    assert.equal(await toasts.count(),5,"the same message is there once");
    const offers = async kind => (await page.locator(".ui-toast .ui-notice." + kind).getByRole("button").allTextContents()).join();
    assert.deepEqual([await offers("input"),await offers("state"),await offers("outside"),await offers("unsure"),await offers("defect")],
        ["","","다시 시도","상태 확인","상태 확인,오류 정보 복사"]);
    await shot(page,"toasts-open");
    while (await toasts.count()) await toasts.first().getByRole("button",{name:"메시지 닫기"}).click();
    pass("each kind offers only what is safe");

    // Text on its real background, at least 4.5:1 and 12 px. Targets at least 28 px.
    const look = await page.evaluate(() => {
        const canvas = document.createElement("canvas").getContext("2d",{willReadFrequently:true}), found = [];
        const over = colors => { canvas.clearRect(0,0,1,1); for (const c of colors) { canvas.fillStyle = c; canvas.fillRect(0,0,1,
            1); } return [...canvas.getImageData(0,0,1,1).data].slice(0,3); };
        const light = rgb => { const [r,g,b] = rgb.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * r
            + .7152 * g + .0722 * b; };
        for (const e of document.querySelectorAll(".gallery-part *")) {
            const style = getComputedStyle(e), own = [...e.childNodes].some(n => n.nodeType === 3 && n.data.trim());
            if (e.closest("svg") || !e.checkVisibility({visibilityProperty:true,opacityProperty:true})) continue;
            if (e.matches("button,input:not([type=checkbox]),select,summary,.ui-toggle")
                && e.getBoundingClientRect().height < 28) found.push("small target: " + e.className);
            if (!own) continue;
            if (parseFloat(style.fontSize) < 12) found.push("small text: " + e.textContent.slice(0,30));
            const back = []; for (let p = e; p; p = p.parentElement) back.unshift(getComputedStyle(p).backgroundColor);
            const a = light(over(["#181819",...back])), b = light(over(["#181819",...back,style.color])), ratio = (Math.max(a,b) + .05) / (Math.min(a,b) + .05);
            if (ratio < 4.5) found.push(ratio.toFixed(2) + ": " + e.className + " " + e.textContent.slice(0,30));
        }
        return found;
    });
    assert.deepEqual(look,[]);
    pass("text is readable and targets are large enough");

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
