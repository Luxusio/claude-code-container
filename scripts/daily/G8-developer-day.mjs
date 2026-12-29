// G8: a day of a web developer. Two branches in copies of their own, Claude in one and Codex in the other, tests in a shell, commits,
// an urgent branch in between, a computer that goes off, yesterday's talk, merge and tidying up.
import { strict as assert } from "node:assert";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { task, until } from "./kit.mjs";

const cart = "exports.total = items => items.reduce((sum,i) => sum + i.price,0);\n";
await task("G8","개발자의 하루",async t => {
    // A clone, as a colleague would make it.
    const origin = t.folder("origin/shop",{git:true,files:{"packages/cart/cart.js":cart,"packages/cart/cart.test.js":"const {total} = require('./cart');\nrequire('node:assert').equal(total([{price:2},{price:3}]),5);\nconsole.log('cart ok');\n","packages/web/theme.css":"body{color:black}\n"}});
    const shop = join(t.folder("work"),"shop");
    t.git(t.home,"clone","-q",origin,shop);
    const dark = join(dirname(shop),"shop--feature-dark-mode"), discount = join(dirname(shop),"shop--feature-discount");
    t.settleClaude(shop,dark,discount);
    t.settleCodex(shop,dark,discount);

    let server = await t.step("ccc agent serve shows an address",() => t.serve(shop)), page = await (await t.browser()).open(server.url);
    const panel = () => page.locator('[data-panel="git"]'), sheet = () => page.locator(".git-sheet"), dialog = () => page.locator("dialog[open]");
    const line = name => panel().locator(".git-refs .git-row").filter({has:page.locator(".name",{hasText:new RegExp("^(● )?" + RegExp.escape(name) + "$")})}).first();
    const project = () => page.locator(".tree .project").filter({hasText:"shop"}).first();
    const talk = () => page.locator('[data-panel="session"] .term').getByLabel("세션에 할 말");
    const answer = text => page.getByRole("log",{name:"대화"}).getByText(text).locator("visible=true").first();
    const focus = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName);
    const menu = async (name, item) => { await line(name).click({button:"right"}); await page.getByRole("menuitem",{name:item,exact:true}).click(); };
    /** The whole of Git, for the copy that the user is in. */
    const wholeGit = async () => { if (!await panel().isVisible()) await page.locator('.tools [data-tool="git"]').click(); await panel().getByRole("button",{name:"Git 전체 보기"}).click(); };
    /** Commits everything that has changed, with the keyboard. */
    const commit = async text => {
        await panel().getByRole("button",{name:"모두 스테이징"}).click();
        await panel().getByRole("button",{name:"모두 해제"}).waitFor();
        await panel().getByLabel("커밋 메시지").click();
        await page.keyboard.type(text);
        await page.keyboard.press("Control+Enter");
        await panel().locator(".git-graph").getByText(text).first().waitFor();
    };
    const merge = async name => {
        await menu(name,"main에 병합");
        await sheet().getByRole("button",{name:"병합",exact:true}).click();
        await sheet().waitFor({state:"detached"});
        assert.equal(t.git(shop,"branch","--no-merged","main","--list",name),"");
    };
    /** A new session in a copy, then words and Enter without touching the mouse. */
    const begin = async (copy, tool, words) => {
        await t.session(page,"shop",tool,"local",copy);
        await talk().waitFor();
        await until(async () => await focus() === "세션에 할 말","the keyboard is in the conversation");
        await page.keyboard.type(words);
        await page.keyboard.press("Enter");
    };

    await t.step("two branches, each in a copy of its own",async () => {
        await project().click();
        await wholeGit();
        for (const name of ["feature/dark-mode","feature/discount"]) {
            await menu("main","여기서 새 브랜치");
            await sheet().getByLabel("이름").waitFor();
            // Nobody waits between the name and Enter.
            await page.keyboard.type(name);
            await page.keyboard.press("Enter");
            await sheet().waitFor({state:"detached"});
            await line(name).waitFor();
            await menu(name,"새 작업 사본에서 열기");
            await sheet().getByText("shop--" + name.replace("/","-")).first().waitFor();
            await sheet().getByRole("button",{name:"만들기"}).click();
            await sheet().waitFor({state:"detached"});
        }
        assert.deepEqual([dark,discount].map(f => t.git(f,"branch","--show-current")),["feature/dark-mode","feature/discount"]);
    });
    await t.also("names in the list of branches are whole while the pointer is elsewhere",async () => {
        await page.mouse.move(700,890);
        const names = await panel().locator(".git-refs .git-row:not(.current) .name").evaluateAll(all => all.map(e => [e.textContent,e.scrollWidth <= e.clientWidth]));
        await t.picture(page,"branches");
        assert.deepEqual(names.filter(([name,whole]) => name.startsWith("feature/") && !whole),[]);
        await panel().getByRole("button",{name:"간단히"}).click();
    });
    await t.step("Claude works on one of them after a yes",async () => {
        await begin(discount,"claude","명령 실행해 줘");
        await page.getByRole("button",{name:/^허락/}).first().click();
        await until(() => existsSync(join(discount,"made-by-claude")),"the work of Claude in its own copy");
        await t.picture(page,"claude");
    });
    await t.step("Codex works on the other",async () => {
        await begin(dark,"codex","안녕");
        await answer("답: 안녕").waitFor();
        await t.picture(page,"codex");
    });
    await t.step("the tests run in a shell of the copy",async () => {
        await t.session(page,"shop","shell","local",discount);
        writeFileSync(join(discount,"packages/cart/cart.js"),cart.replace("i.price","Math.floor(i.price)"));
        await until(async () => /[$#%>]\s*$/.test((await t.screen(page)).trimEnd()),"a prompt");
        await page.keyboard.type("node packages/cart/cart.test.js");
        await page.keyboard.press("Enter");
        await t.sees(page,"cart ok");
    });
    await t.step("the work is committed in the copy of the session",async () => {
        await wholeGit();
        // The file was written a moment ago by another program. Whoever stages everything has seen it in the list.
        await panel().getByRole("listbox",{name:"변경된 파일"}).getByText("cart.js").first().waitFor({timeout:10000});
        await commit("할인을 원 단위로");
        await until(() => t.git(discount,"log","-1","--format=%s") === "할인을 원 단위로","the commit");
        assert.deepEqual([t.git(discount,"status","--short"),t.git(shop,"log","-1","--format=%s")],["","처음"]);
    });
    await t.step("something urgent gets its own branch, commit and merge",async () => {
        await project().click();
        await page.getByRole("button",{name:"크게 보기"}).click();
        await menu("main","여기서 새 브랜치");
        await sheet().getByLabel("이름").waitFor();
        await page.keyboard.type("hotfix");
        await sheet().locator("label").filter({hasText:"전환"}).click();
        await sheet().getByRole("button",{name:"만들기"}).click();
        await sheet().waitFor({state:"detached"});
        assert.equal(t.git(shop,"branch","--show-current"),"hotfix");
        writeFileSync(join(shop,"packages/web/theme.css"),"body{color:navy}\n");
        await commit("급한 색 고침");
        await until(() => t.git(shop,"log","-1","--format=%s") === "급한 색 고침","the urgent commit");
        await line("main").dblclick();
        await until(() => t.git(shop,"branch","--show-current") === "main","the way back to main");
        await panel().locator(".git-refs .git-row.now").getByText("main").waitFor();
        await merge("hotfix");
        assert.equal(readFileSync(join(shop,"packages/web/theme.css"),"utf8").trim(),"body{color:navy}");
    });
    await t.step("the computer goes off while the page is open, and CCC starts again",async () => {
        await t.crash();
        server = await t.serve(shop);
        page = await (await t.browser()).open(server.url);
        await page.getByText("전에 나눈 대화도").waitFor();
        await page.getByText("홈",{exact:true}).first().click();
        await page.getByText("확인 필요").locator("visible=true").first().waitFor();
        await t.picture(page,"home-after");
    });
    await t.step("yesterday's talk goes on, with nothing in it that nobody said",async () => {
        await project().click();
        await page.locator(".threads [data-action=threads]").click();
        await page.locator(".thread-side").getByText("명령 실행해 줘").first().click();
        await t.picture(page,"yesterday");
        // Right after such a start CCC may open the whole session, because it does not know its thread yet.
        await page.getByLabel("세션에 할 말").filter({visible:true}).last().click();
        await page.keyboard.type("이어서 하자");
        await page.keyboard.press("Enter");
        await answer("답: 이어서 하자").waitFor();
        await t.picture(page,"resumed");
        assert.equal(await page.getByText("No response requested.").count(),0);
    });
    await t.step("a copy with a session that runs is not removed, and one without is",async () => {
        // After the computer went off, the talk with Codex goes on too. That work is done.
        if (!await page.locator(".thread-side").isVisible()) { t.note("the session opened as a whole after the crash, not as a thread"); await project().click(); }
        const list = page.locator(".thread-side").getByRole("button",{name:"스레드 목록"}), row = page.locator(".thread-list").getByText("안녕",{exact:true}).first();
        await until(async () => await list.isVisible() || await row.isVisible(),"the threads");
        if (await list.isVisible()) await list.click();
        await page.locator(".thread-list").getByText("안녕",{exact:true}).first().click({button:"right"});
        await page.getByRole("menuitem",{name:/^(닫기|종료)$/}).click();
        await wholeGit();
        await merge("feature/discount");
        await menu("shop--feature-discount","제거");
        await sheet().locator(".ui-notice").first().waitFor();
        await t.picture(page,"refused");
        await sheet().getByRole("button",{name:"닫기"}).click();
        assert(existsSync(discount));
        // A closed session goes on unseen for 30 s, so that the user can bring it back.
        await until(async () => !/세션/.test(await line("shop--feature-dark-mode").innerText()),"the closed talk has ended",40000);
        await menu("shop--feature-dark-mode","제거");
        await sheet().getByRole("button",{name:"제거",exact:true}).click();
        await sheet().waitFor({state:"detached"});
        assert.deepEqual([existsSync(dark),t.git(shop,"branch","--list","feature/dark-mode").trim()],[false,"feature/dark-mode"]);
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
