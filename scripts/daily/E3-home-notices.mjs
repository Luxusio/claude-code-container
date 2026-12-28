// E3: 홈 with nothing and with work, its editor, several homes, the talk with the main agent, and sessions that ask while the user is elsewhere.
import { strict as assert } from "node:assert";
import { existsSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { delay, task, until } from "./kit.mjs";
const { pickFrom } = createRequire(import.meta.url)("../real-tests/pick.cjs");

/** Chromium without a window shows no notices of the system, so the page writes them down. */
const notices = () => {
    window.told = [];
    window.Notification = class {
        // The browser keeps the answer for every window.
        static get permission() { return localStorage.getItem("allowed") ?? "default"; }
        static async requestPermission() { localStorage.setItem("allowed","granted"); return "granted"; }
        constructor(title, {body,tag}) { for (const n of window.told) if (n.tag === tag) n.open = false; this.told = {title,body,tag,open:true,click:() => this.onclick?.()}; window.told.push(this.told); }
        close() { this.told.open = false; }
    };
};
const open = page => page.evaluate(() => window.told.filter(n => n.open).map(n => n.title + " | " + n.body));
/** Another program covers the window, or it comes to the front again. */
const cover = (page, value) => page.evaluate(v => {
    Object.defineProperty(document,"hidden",{configurable:true,get:() => v});
    document.dispatchEvent(new Event("visibilitychange"));
},value);

await task("E3","홈과 알림",async t => {
    const shop = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}}), blog = t.folder("블로그",{git:true,files:{"글.md":"첫 글\n"}});
    t.settleClaude(shop,blog);
    const server = await t.step("ccc agent serve shows an address",() => t.serve(t.home)), user = await t.browser();
    await user.context.addInitScript(notices);
    /** One window of the browser, with the names of what is in it. */
    const look = page => {
        const l = s => page.locator(s), part = id => l(`[data-part="${id}"]`), menu = l(".ui-menu:popover-open"), name = l(".home-switch > button").first();
        return {page,l,part,menu,name,box:l("dialog[open]"),bar:l(".home-bar"),log:l(".term").getByRole("log",{name:"대화"}),field:l(".term").getByLabel("세션에 할 말"),
            project:text => l(".tree .project").filter({hasText:text}),
            /** The user turns to this window first. Chromium draws the one behind it only once in a second. */
            async goHome() { await page.bringToFront(); await l('[data-key="v:home"]').click(); },
            job:id => part("work").locator(`[data-job="${id}"]`),order:() => l(".home-part:visible").evaluateAll(all => all.map(e => e.dataset.part)),
            async choose(item) { await name.click(); await menu.getByText(item,{exact:true}).click(); },
            async say(field, text) { await field.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); }};
    };
    const one = look(await user.open(server.url)), {page,l,part,menu,name,box,bar} = one;
    const picture = name => t.picture(page,name);

    await t.step("the first look asks for a folder, and leads to a session in it",async () => {
        await page.getByRole("heading",{name:"어느 폴더에서 일할까요?"}).waitFor();
        await page.getByText("가게 shop",{exact:true}).click();
        await page.getByRole("button",{name:"가게 shop에서 시작"}).click();
        await box.getByRole("heading",{name:"가게 shop에 새 세션"}).waitFor();
        await page.keyboard.press("Escape");
        await one.project("가게 shop").waitFor();
    });
    await t.step("home without data says what is not there",async () => {
        await one.goHome();
        await part("work").getByText("진행 중인 일이 없습니다.").waitFor();
        await part("todo").getByText("적어 둔 일이 없습니다.").waitFor();
        await picture("home-empty");
    });
    await t.step("a second project, and something to do",async () => {
        await page.getByLabel("프로젝트 만들기").click();
        await l("dialog [data-action=add-folder]").click();
        await l("dialog input[name=path]").fill(blog);
        await l("dialog [data-action=use-folder]").click();
        await l("dialog button[type=submit]").click();
        await box.getByRole("heading",{name:"블로그에 새 세션"}).waitFor();
        await page.keyboard.press("Escape");
        await one.goHome();
        await part("todo").getByRole("button",{name:"할 일 추가"}).click();
        await box.getByLabel("할 일",{exact:true}).fill("겨울 신발 사진을 새로 찍어 상품 소개에 넣고 가격표도 함께 고치기");
        await box.getByRole("button",{name:"추가",exact:true}).dblclick();
        await box.waitFor({state:"detached"});
        await part("todo").getByText("겨울 신발 사진").waitFor();
        await delay(500);
        assert.equal(await part("todo").getByText("겨울 신발 사진").count(),1,"pressed twice, written once");
    });

    await t.also("editing: cancel keeps the page as it was",async () => {
        await one.choose("이 홈 편집");
        await bar.waitFor();
        await l('[data-hide="todo"]').click();
        await part("todo").waitFor({state:"hidden"});
        await picture("home-edit");
        await bar.getByRole("button",{name:"취소"}).click();
        await bar.waitFor({state:"detached"});
        await part("todo").waitFor();
        assert.deepEqual(await one.order(),["assistant","work","todo"]);
    });
    await t.also("editing: moved, taken away, put back, added and kept",async () => {
        await one.choose("이 홈 편집");
        await bar.waitFor();
        const grip = part("todo").locator(".home-grip"), from = await grip.boundingBox(), to = await part("notices").boundingBox();
        await page.mouse.move(from.x + 5,from.y + 5);
        await page.mouse.down();
        await page.mouse.move(to.x + 20,to.y + 5,{steps:12});
        await page.mouse.up();
        assert.deepEqual(await one.order(),["assistant","todo","notices","work"]);
        await l('[data-hide="work"]').click();
        await l('[data-action="add"]').click();
        await menu.getByText("진행 중",{exact:true}).click();
        await part("work").waitFor();
        await l('[data-action="add"]').click();
        await menu.getByText("변경된 저장소",{exact:true}).click();
        await part("board").waitFor();
        await delay(500);
        await picture("home-edit-added");
        // The user looks at something else in between, and nothing is lost.
        await one.project("블로그").click();
        await delay(300);
        await picture("home-edit-left");
        if (await box.count()) t.note("leaving the editor asks: " + (await box.innerText()).replaceAll("\n"," / "));
        else await one.goHome();
        await bar.getByRole("button",{name:"완료"}).click();
        await bar.waitFor({state:"detached"});
        await page.reload();
        await part("board").waitFor();
        await part("todo").getByText("겨울 신발 사진").waitFor();
        assert.deepEqual(await one.order(),["assistant","todo","work","board"]);
        await picture("home-edited");
    });

    await t.also("the main agent answers, and its question goes away with the answer",async () => {
        const own = part("assistant"), field = own.getByLabel("메인 에이전트에게 부탁하기"), answers = own.locator(".talk-answer");
        await one.say(field,"안녕");
        await box.getByRole("button",{name:"취소"}).click();
        assert.equal(await field.inputValue(),"안녕");
        await field.press("Enter");
        await box.getByRole("button",{name:"시작"}).click();
        // Claude Code asks once whether it may work in the folder of the main agent.
        await own.getByRole("button",{name:"터미널 열기"}).click({timeout:10000});
        await t.sees(page,"Yes, I trust");
        await picture("main-agent-trust");
        const here = page.getByRole("button",{name:"여기서 입력하기"});
        if (await here.isVisible()) await here.click();
        await l(".term-screen:not([hidden])").click();
        await page.keyboard.press("ArrowDown");
        await until(async () => /[❯>] Yes, I trust/.test(await t.screen(page)),"the yes is chosen");
        await page.keyboard.press("Enter");
        await one.goHome();
        await answers.getByText("답: 안녕").waitFor();
        assert.equal(await answers.getByText("답: 안녕").count(),1);
        await one.say(field,"배포 전에 나에게 물어봐");
        const question = own.locator("[data-question]");
        await question.getByRole("button",{name:"시험 서버"}).waitFor();
        await picture("main-agent-asks");
        await l('[data-key="v:home"] .count').getByText("1").waitFor();
        await question.getByRole("button",{name:"시험 서버"}).click();
        await l('[data-key="v:home"] .count').waitFor({state:"hidden"});
        await own.getByText("내 결정: 시험 서버").waitFor();
        await until(() => t.said.claude.some(s => s.text.includes("시험 서버")),"the main agent hears the decision");
        await delay(1000);
        await picture("main-agent-answered");
    });

    const ids = {}, idle = "답: 안녕 ";
    /** From 홈 to a session. */
    const enter = async (w, p) => { await w.goHome(); await w.job(ids[p]).click(); await w.log.getByText(idle + p).waitFor(); };
    await t.step("a session in each project, and notices switched on",async () => {
        for (const p of ["가게 shop","블로그"]) {
            await t.session(page,p,"claude");
            await one.field.waitFor();
            await one.say(one.field,"안녕 " + p);
            await one.log.getByText(idle + p).waitFor();
            ids[p] = page.url().split("/").at(-1);
        }
        assert.notEqual(ids["가게 shop"],ids["블로그"]);
        await l("[data-action=notices]").click();
        await l("[data-action=notices][aria-pressed=true]").waitFor();
        await picture("notices-on");
    });
    await t.also("what CCC says below the list can be read to its end",async () => {
        const said = l("#status").getByText("작업이 끝난 세션을 알립니다.");
        await said.waitFor();
        assert.ok(await said.evaluate(e => e.scrollWidth <= e.clientWidth));
    });
    // The other window belongs to the same browser. The third one is another computer or a phone.
    const two = look(await user.open(server.url)), three = look(await (await t.browser()).open(server.url)), windows = [one,two];
    const waiting = (w, n) => until(async () => (/^\((\d+)\)/.exec(await w.page.title())?.[1] ?? "0") === String(n),n + " wait in the title of a window",10000).catch(async error => { throw new Error(error.message + ". It is " + await w.page.title()); });
    const shown = async () => (await Promise.all(windows.map(w => open(w.page)))).flat().sort();
    const shows = (wanted, what) => until(async () => JSON.stringify(await shown()) === JSON.stringify(wanted),what,10000).catch(async error => { throw new Error(error.message + ". Shown: " + JSON.stringify(await shown())); });
    const notice = (p, state) => idle.slice(3) + p + " | " + p + " · " + state;
    const coverAll = async value => { for (const w of windows) await cover(w.page,value); };
    /** Presses a notice, and gives the window that comes to the front with it. */
    const press = async p => { for (const w of windows) if ((await open(w.page)).some(n => n.includes(p))) {
        await w.page.evaluate(p => window.told.findLast(n => n.title.includes(p)).click(),p);
        await cover(w.page,false);
        await until(() => w.page.url().endsWith("/" + ids[p]),"the session of the notice",5000);
        return w;
    } };

    await t.also("a session that asks shows up in both windows, and the answer in one clears the other",async () => {
        await enter(one,"가게 shop");
        await two.goHome();
        await one.say(one.field,"명령 하나 실행해 줘");
        await one.log.locator("pre").getByText("touch made-by-claude").waitFor();
        await one.goHome();
        for (const w of windows) {
            await w.job(ids["가게 shop"]).getByText("답변 필요").waitFor();
            await w.project("가게 shop").locator(".dot.waiting").waitFor();
            await waiting(w,1);
        }
        await t.picture(two.page,"home-waiting");
        await two.job(ids["가게 shop"]).click();
        await two.log.getByRole("button",{name:"허락"}).waitFor();
        await t.picture(two.page,"session-asks");
        await two.log.getByRole("button",{name:"허락"}).dblclick();
        await until(() => existsSync(join(shop,"made-by-claude")),"the command");
        for (const w of windows) { await waiting(w,0); await w.project("가게 shop").locator(".dot.waiting").waitFor({state:"detached"}); }
        await part("work").getByText("답변 필요").waitFor({state:"detached"});
        await two.log.getByRole("button",{name:"허락"}).waitFor({state:"detached"});
    });
    await t.also("two ask at once while CCC is covered: one notice for each, which opens its own session and goes with the answer",async () => {
        rmSync(join(shop,"made-by-claude"),{force:true});
        await enter(one,"가게 shop");
        await enter(two,"블로그");
        await one.say(one.field,"오래 걸리는 명령 실행해 줘");
        await two.say(two.field,"오래 생각해서 골라 줘");
        await one.goHome();
        await two.goHome();
        await coverAll(true);
        await shows([notice("가게 shop","답변 필요"),notice("블로그","답변 필요")].sort(),"one notice for each session");
        for (const w of windows) await waiting(w,2);
        const at = await press("블로그");
        await at.log.getByRole("button",{name:/운영 서버/}).click();
        await t.picture(at.page,"notice-choice");
        await at.log.getByRole("button",{name:"답하기",exact:true}).click();
        await at.log.getByText('="운영 서버"').waitFor();
        await shows([notice("가게 shop","답변 필요")],"only the other notice is left");
        for (const w of windows) await waiting(w,1);
        // Somebody answers from another computer.
        await enter(three,"가게 shop");
        await three.log.getByRole("button",{name:"거절"}).click();
        await shows([],"the notice goes away with an answer from elsewhere");
        for (const w of windows) await waiting(w,0);
        assert.equal(existsSync(join(shop,"made-by-claude")),false);
        await coverAll(false);
    });
    await t.also("a session that asks belongs to another home",async () => {
        await one.goHome();
        await one.choose("새 홈");
        await box.getByLabel("이름").fill("집");
        await pickFrom(box.getByLabel("프로젝트",{exact:true}),"some");
        await box.getByRole("button",{name:"만들기"}).click();
        await box.getByText("프로젝트를 하나 이상 고르세요.").waitFor();
        await box.getByLabel("블로그",{exact:true}).check();
        await box.getByRole("button",{name:"만들기"}).click();
        await name.getByText("집").waitFor();
        await one.choose("새 홈");
        await box.getByLabel("이름").fill("회사에서 하는 일과 가게 일을 함께 보는 홈");
        await pickFrom(box.getByLabel("프로젝트",{exact:true}),"some");
        await box.getByLabel("가게 shop",{exact:true}).check();
        await box.getByRole("button",{name:"만들기"}).click();
        await name.getByText("회사에서").waitFor();
        await one.project("블로그").waitFor({state:"detached"});
        await enter(one,"가게 shop");
        await one.say(one.field,"명령 다시 실행해 줘");
        await one.log.getByRole("button",{name:"허락"}).waitFor();
        await one.goHome();
        await name.click();
        await menu.locator("[data-home]",{hasText:/^집/}).click();
        await one.project("가게 shop").waitFor({state:"detached"});
        await waiting(one,1);
        await l(".home-others").getByText("다른 홈에 확인 필요").waitFor({timeout:10000});
        await picture("home-other-asks");
        await l(".home-others").getByText("다른 홈에 확인 필요").click();
        await menu.locator("[data-home]",{hasText:"회사에서"}).getByText("확인 필요 1개").waitFor();
        await picture("home-menu");
        await menu.locator("[data-home]",{hasText:"회사에서"}).click();
        await one.job(ids["가게 shop"]).getByText("답변 필요").waitFor();
        await page.reload();
        await name.getByText("회사에서").waitFor();
        await one.choose("이 홈 편집");
        await bar.getByRole("button",{name:"삭제"}).click();
        await box.getByRole("button",{name:"삭제"}).click();
        await bar.waitFor({state:"detached"});
        assert.equal(await name.getByText("회사에서").count(),0);
        await picture("home-removed");
    });
    await t.also("a notice of a session that ends is taken back, and one pressed at that moment still leads somewhere",async () => {
        await coverAll(false);
        await enter(three,"블로그");
        await two.goHome();
        await coverAll(true);
        await three.say(three.field,"명령 실행해 줘");
        await until(async () => (await shown()).some(n => n.includes("블로그 · 답변 필요")),"the notice",10000);
        await three.project("블로그").click();
        await three.l(".thread-side").getByText(idle.slice(3) + "블로그",{exact:true}).click({button:"right"});
        await three.menu.getByText("닫기",{exact:true}).click();
        await three.box.getByText("‘답변 필요’").waitFor();
        await three.box.getByRole("button",{name:"닫기"}).click();
        await until(async () => !(await shown()).some(n => n.includes("블로그")),"the notice goes away",10000);
        for (const w of windows) await w.page.evaluate(() => window.told.findLast(n => n.title.includes("블로그"))?.click());
        await coverAll(false);
        const at = await until(() => windows.find(w => w.page.url().endsWith("/" + ids["블로그"])),"the session of the old notice",5000);
        await at.page.getByRole("button",{name:"되살리기"}).waitFor();
        await t.picture(at.page,"session-closed");
    });
    await t.step("the server ends with Ctrl+C, and its terminal shows no places in the code",async () => {
        await server.stop();
        assert.doesNotMatch(server.terminal.screen(),/\.js:\d+/);
    });
});
