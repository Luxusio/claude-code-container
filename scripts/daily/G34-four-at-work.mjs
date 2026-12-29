// G34: four sessions work at the same time in one folder and in two copies of it, and the user reviews on the page what they did.
// Nothing may reach the wrong session, get lost, or be committed unasked.
import { strict as assert } from "node:assert";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitIn, gitOf } from "./git-page.mjs";
import { delay, task, until } from "./kit.mjs";

/** What reached each model, whole. A session is told apart by its first words. */
const asked = [];
const told = (who, words) => asked.filter(all => all.includes("안녕 " + who) && all.includes(words)).length;
/** The user tells it a command, and it asks before it runs that. */
const order = text => /시켜: (.+)/.exec(text)?.[1];
/** Chromium without a window shows no notices of the system, so the page writes them down. */
const notices = () => {
    window.told = [];
    window.Notification = class {
        static permission = "granted";
        static async requestPermission() { return "granted"; }
        constructor(title, {body}) { window.told.push({title,body,click:() => this.onclick?.()}); }
        close() { /* Nobody looks at it. */ }
    };
};
const claude = ({text,results,request,use}) => { asked.push(JSON.stringify(request.messages)); const command = order(text); return !results.length && command ? [use("Bash",{command,description:"맡은 일"})] : undefined; };
const codex = ({text,request,use}) => { asked.push(JSON.stringify(request.input)); const cmd = order(text); return cmd && request.input.at(-1).type !== "function_call_output" ? use("exec_command",{cmd,sandbox_permissions:"require_escalated",justification:"맡은 일"}) : undefined; };

await task("G34","네 세션이 한 일 살펴보기",async t => {
    const lines = Array.from({length:40},(_,i) => `차림표 ${i + 1}`), text = all => all.join("\n") + "\n";
    const shop = t.folder("가게",{git:true,files:{"메뉴.md":text(lines),"가격.md":"김밥 3000\n라면 4000\n","주소.md":"서울\n"}});
    const one = join(t.home,"가게--하나"), two = join(t.home,"가게--둘");
    t.settleClaude(shop,one,two); t.settleCodex(shop,one,two);
    const git = (...args) => t.git(shop,"-c","core.quotePath=false",...args), last = () => git("log","-1","--format=%s"), read = name => readFileSync(join(shop,name),"utf8").replaceAll("\r\n","\n"), put = (name, words, where = shop) => writeFileSync(join(where,name),words);
    const server = await t.step("ccc agent serve shows an address",() => t.serve(shop)), user = await t.browser({width:1500,height:950}), page = await (await user.context.addInitScript(notices),user.open(server.url));
    let shots = 0;
    const shot = async (name, of = page) => { await delay(400); await t.picture(of,String(++shots).padStart(2,"0") + "-" + name); };
    const its = {}, view = gitIn(page), {panel} = view, message = panel.locator(".git-commit textarea"), review = panel.locator(".git-review");
    const field = page.locator(".term").getByLabel("세션에 할 말"), log = page.locator(".term").getByRole("log",{name:"대화"});
    const say = async words => { await field.click(); await page.keyboard.insertText(words); await page.keyboard.press("Enter"); };
    const press = (name, where = panel) => where.getByRole("button",{name,exact:true}).filter({visible:true}).first().click();
    const listed = name => panel.getByRole("listbox",{name:"변경된 파일"}).locator("[role=option]").filter({hasText:name}).first();
    /** The list of changed files, in one of the two views. */
    const work = async full => {
        const [to,from] = full ? ["간단히","Git 전체 보기"] : ["Git 전체 보기","간단히"], button = name => panel.getByRole("button",{name,exact:true});
        await button(to).or(button(from)).first().waitFor(); if (await button(from).isVisible()) await button(from).click();
        await button(to).waitFor(); await delay(500); if (!await panel.getByRole("listbox",{name:"변경된 파일"}).isVisible()) await view.changes();
    };
    /** The user goes to a session by its name in the list of the project. */
    const show = async who => { await t.moves.show(page,its[who]); await field.waitFor(); };
    const allow = log.getByRole("button",{name:"허락",exact:true}), refuse = log.getByRole("button",{name:"거절",exact:true});

    await t.step("two copies of the folder",async () => {
        await gitOf(page,"가게");
        for (const branch of ["하나","둘"]) { await view.menu("가게","새 작업 사본"); await view.sheet.locator("input").first().fill(branch); await view.press("만들기").click(); await view.done(); await view.row("가게--" + branch).waitFor(); }
        await press("간단히"); await page.locator('[data-tool="git"]').filter({visible:true}).click();
    });
    await t.step("two Claude, one Codex and one shell, in the folder and in two copies",async () => {
        for (const [who,tool,folder] of [["가격","claude"],["메뉴","claude",one],["코덱스","codex"]]) {
            await t.session(page,"가게",tool,"local",folder); await field.waitFor(); await say("안녕 " + who); await log.getByText("답: 안녕 " + who).waitFor(); its[who] = page.url().split("/").at(-1);
        }
        await t.session(page,"가게","shell","local",two); await t.sees(page,/[$#%>]\s*$/); its["셸"] = page.url().split("/").at(-1);
        await shot("four");
    });
    await t.also("three ask at once, and each answer reaches the session that asked",async () => {
        for (const who of ["가격","메뉴","코덱스"]) { await show(who); await say(`시켜: echo ${who} >> 답-${who}.md`); await allow.waitFor(); }
        await shot("asks");
        for (const [who,yes] of [["메뉴",false],["코덱스",true],["가격",true]]) {
            await show(who); await log.getByText(`echo ${who} >> 답-${who}.md`).last().waitFor();
            assert.equal(await allow.count(),1); await (yes ? allow : refuse).click(); await allow.waitFor({state:"detached"});
        }
        await until(() => existsSync(join(shop,"답-가격.md")) && existsSync(join(shop,"답-코덱스.md")),"both files");
        await delay(1000);
        for (const folder of [shop,one,two]) assert.equal(existsSync(join(folder,"답-메뉴.md")),false,folder);
        assert.equal(existsSync(join(one,"답-가격.md")) || existsSync(join(one,"답-코덱스.md")),false);
    });
    await t.also("sessions get other names",async () => {
        for (const [who,name] of [["가격","가격 담당"],["메뉴","메뉴 담당"],["코덱스","코덱스 담당"]]) {
            await show(who); await page.getByRole("button",{name:"더보기"}).last().click(); await page.locator("[popover]:popover-open").getByText("이름 변경",{exact:true}).click(); await page.locator("dialog[open]").waitFor();
            await page.keyboard.press("ControlOrMeta+A"); await page.keyboard.insertText(name); await page.keyboard.press("Enter"); await page.locator("header").getByText(name).waitFor();
        }
        await shot("renamed");
    });
    await t.also("three ask while the window is covered: each notice has the new name and leads to its own session",async () => {
        const cover = value => page.evaluate(v => { Object.defineProperty(document,"hidden",{configurable:true,get:() => v}); document.dispatchEvent(new Event("visibilitychange")); },value);
        await page.locator("[data-action=notices]").click(); await page.locator("[data-action=notices][aria-pressed=true]").waitFor();
        for (const who of ["가격","메뉴","코덱스"]) { await show(who); await say(`오래 시켜: echo ${who} >> 알림-${who}.md`); }
        await page.locator('[data-key="v:home"]').click(); await cover(true);
        await until(async () => (await page.evaluate(() => window.told.map(n => n.body).join())).split("답변 필요").length === 4,"three notices",25000); await cover(false); await shot("notices");
        t.note("notices: " + JSON.stringify(await page.evaluate(() => window.told.map(n => n.title + " | " + n.body))));
        for (const who of ["메뉴","코덱스","가격"]) {
            await page.evaluate(name => window.told.findLast(n => (n.title + n.body).includes(name)).click(),who + " 담당");
            await until(() => page.url().endsWith("/" + its[who]),"the session of the notice",5000); await log.getByText(`echo ${who} >> 알림-${who}.md`).last().waitFor(); await (who === "가격" ? refuse : allow).click(); await allow.waitFor({state:"detached"}); await log.getByText("결과를 받았습니다").nth(1).waitFor();
        }
        await until(() => existsSync(join(one,"알림-메뉴.md")) && existsSync(join(shop,"알림-코덱스.md")),"the files"); assert.equal(existsSync(join(shop,"알림-가격.md")),false);
        rmSync(join(shop,"알림-코덱스.md")); rmSync(join(one,"알림-메뉴.md"));
    });
    await t.step("the changes are open beside the session",async () => {
        await show("가격");
        put("메뉴.md",text(lines.with(1,"차림표 2 김밥").with(2,"차림표 3 떡볶이").with(30,"차림표 31 라면"))); put("가격.md","김밥 3500\n라면 4000\n");
        await page.locator('[data-tool="git"]').filter({visible:true}).click();
        await panel.getByText("작업 중인 변경 4개").waitFor(); await view.changes(); await listed("메뉴.md").waitFor(); await shot("changes");
    });
    const remark = async (line, words) => { await panel.locator(".git-code .cell",{hasText:line}).last().locator(".gutter").click(); await review.getByLabel("의견",{exact:true}).fill(words); };
    await t.also("a comment on a line outlives a change of the file and a reload",async () => {
        await listed("메뉴.md").click(); await remark("차림표 3 떡볶이","떡볶이는 빼 주세요");
        put("메뉴.md",text(["새 첫 줄",...lines.with(1,"차림표 2 김밥").with(2,"차림표 3 떡볶이").with(30,"차림표 31 라면")]));
        await panel.getByText("파일이 바뀌어 다시 읽었습니다").waitFor({timeout:10000}); await shot("remark-changed");
        assert.equal(await review.getByLabel("의견",{exact:true}).inputValue(),"떡볶이는 빼 주세요");
        await press("의견 추가"); await remark("차림표 31 라면","쓰다 만 의견");
        // Nobody reaches the key for it within a tenth of a second. So long the page may take to keep the words, and it asks before it is left then.
        await delay(300); await page.reload(); await review.waitFor(); await shot("remark-reloaded");
        await until(async () => (await review.innerText()).includes("떡볶이는 빼 주세요") && await review.getByLabel("의견",{exact:true}).inputValue() === "쓰다 만 의견","both remarks");
        await press("취소",review);
    });
    await t.also("the comment goes to the session that the user chose, and to no other",async () => {
        const target = review.locator(".ui-select"); t.note("receivers: " + await target.evaluate(e => e.offered.map(o => o.label).join(", ")));
        await target.click(); await page.locator('.ui-menu[role="listbox"]:popover-open').getByText("코덱스 담당",{exact:true}).click();
        await press("수정 요청 보내기"); await panel.getByText("‘코덱스 담당’에 수정 요청을 보냈습니다").waitFor(); await shot("sent");
        for (const who of ["가격","메뉴","코덱스"]) { await show(who); await say("확인 " + who); await log.getByText("답: 확인 " + who).waitFor(); }
        await until(() => told("코덱스","떡볶이는 빼 주세요"),"Codex reads it",10000).catch(e => t.note(String(e)));
        t.note(["가격","메뉴","코덱스"].map(who => who + " " + told(who,"떡볶이는 빼 주세요")).join(", "));
        assert.equal(told("가격","떡볶이는 빼") + told("메뉴","떡볶이는 빼"),0); assert.ok(told("코덱스","떡볶이는 빼 주세요"));
    });
    await t.also("one place and single lines are staged while an agent writes the same file",async () => {
        await show("가격"); await press("Git 전체 보기"); await view.changes(); await listed("메뉴.md").click();
        await panel.locator(".git-code .cell.plus",{hasText:"차림표 2 김밥"}).locator(".gutter").click(); await shot("line-chosen");
        put("메뉴.md",read("메뉴.md") + "에이전트가 더 씀\n");
        await panel.getByRole("button",{name:/^선택한 1줄 스테이징/}).click({timeout:3000}).catch(() => t.note("the choice was dropped when the file changed"));
        await delay(2500); await shot("line-staged"); t.note("staged: " + git("diff","--cached","-U0").split("\n").filter(l => /^[+-][^+-]/.test(l)).join(" / "));
        assert.ok(!git("diff","--cached").includes("에이전트가 더 씀"));
        if (!git("diff","--cached")) { await panel.locator(".git-code .cell.plus",{hasText:"차림표 2 김밥"}).locator(".gutter").click(); await panel.getByRole("button",{name:/^선택한 1줄 스테이징/}).click(); }
        await until(() => git("diff","--cached").includes("김밥"),"staged",10000);
        assert.deepEqual(git("diff","--cached","-U0").split("\n").filter(l => /^[+-][^+-]/.test(l)),["+차림표 2 김밥"]);
    });
    await t.also("an agent commits in its terminal while the user writes the message",async () => {
        await view.rest(); await message.click(); await page.keyboard.insertText("김밥을 넣"); 
        git("commit","-qm","에이전트의 커밋","--only","답-가격.md".replace("답-가격.md","가격.md"));
        await panel.getByText("에이전트의 커밋").first().waitFor({timeout:10000}); await page.keyboard.insertText("는다"); await shot("message");
        assert.equal(await message.inputValue(),"김밥을 넣는다");
        await press("파일 1개 커밋"); await until(() => last() === "김밥을 넣는다","the commit",10000);
        assert.deepEqual(git("show","-U0","--format=").split("\n").filter(l => /^[+-][^+-]/.test(l)),["+차림표 2 김밥"]);
        assert.ok(read("메뉴.md").includes("에이전트가 더 씀"));
    });
    await t.also("an agent stages its own file just before the user commits: that is not committed unasked",async () => {
        await view.rest(); await view.changes(); await message.fill("메뉴만"); await listed("메뉴.md").hover(); await listed("메뉴.md").getByRole("button",{name:"스테이징",exact:true}).click(); await panel.getByRole("button",{name:"파일 1개 커밋"}).waitFor();
        put("비밀.md","아직\n"); git("add","비밀.md"); await press("파일 1개 커밋"); await delay(2500); await shot("index-changed");
        t.note("last: " + last() + ", files " + git("show","--name-only","--format=").replaceAll("\n"," "));
        assert.ok(!git("show","--name-only","--format=").includes("비밀.md"));
        assert.ok(last() === "메뉴만" || await message.inputValue() === "메뉴만");
    });
    await t.also("one change of three is taken back, and the others stay",async () => {
        await page.keyboard.press("Escape"); put("주소.md","부산\n"); put("가격.md","김밥 9000\n"); await listed("주소.md").waitFor(); await listed("주소.md").click({button:"right"});
        await page.getByRole("menuitem",{name:"변경 되돌리기",exact:true}).click(); await shot("take-back"); await delay(1500);
        const box = page.locator("dialog[open]"); if (await box.count()) { t.note("asks: " + (await box.innerText()).replaceAll("\n"," / ")); await box.locator("button").last().click(); }
        await until(() => read("주소.md") === "서울\n","taken back",10000); assert.equal(read("가격.md"),"김밥 9000\n"); assert.ok(existsSync(join(shop,"답-코덱스.md")));
    });
    await t.also("a session is ended while its question is open: the command never runs, and the other question stays",async () => {
        for (const who of ["메뉴","코덱스"]) { await show(who); await say(`시켜: echo x > 끝-${who}.md`); await allow.waitFor(); }
        await show("메뉴"); await page.getByRole("button",{name:"더보기"}).last().click(); await page.locator("[popover]:popover-open").getByText("닫기",{exact:true}).click(); await delay(700); await shot("end-asks");
        const box = page.locator("dialog[open]"); if (await box.count()) await box.getByRole("button",{name:"닫기",exact:true}).last().click();
        await show("코덱스"); await allow.click(); await until(() => existsSync(join(shop,"끝-코덱스.md")),"the other command",10000); await shot("other-goes-on");
        await press("되살리기",page); await delay(1000); await show("메뉴"); await shot("alive-again"); assert.equal(existsSync(join(one,"끝-메뉴.md")),false); await refuse.click(); await refuse.waitFor({state:"detached"}); await show("가격");
    });
    await t.also("a second window shows the same, and a message in one is not lost by the other",async () => {
        const other = await user.open(page.url()), its2 = gitIn(other), words = its2.panel.locator(".git-commit textarea"); await delay(3000); await shot("second",other);
        if (!await its2.panel.isVisible()) await other.locator('[data-tool="git"]').filter({visible:true}).click();
        await message.fill("첫 창의 메시지"); await words.fill("둘째 창의 메시지"); await delay(1500);
        assert.equal(await message.inputValue(),"첫 창의 메시지"); await other.close(); await delay(1500); await shot("after-second"); t.note("message after the other window closed: " + JSON.stringify(await message.inputValue()));
        assert.ok((await message.inputValue()).includes("첫 창의 메시지"));
        await page.reload(); await message.waitFor(); await delay(1500); t.note("after a reload: " + JSON.stringify(await message.inputValue())); await shot("reloaded"); assert.ok((await message.inputValue()).includes("첫 창의 메시지") && (await message.inputValue()).includes("둘째 창의 메시지"));
    });
    const chosenName = () => review.locator(".ui-select").innerText(), closeSession = async (where, id) => {
        await t.moves.show(where,id); await where.getByRole("button",{name:"더보기"}).last().click(); await where.locator("[popover]:popover-open").getByText("닫기",{exact:true}).click();
        const box = where.locator("dialog[open]"); await box.waitFor({timeout:1500}).catch(() => undefined); if (await box.count()) await box.getByRole("button",{name:"닫기",exact:true}).last().click();
    };
    await t.also("while a comment waits, its session gets another name, and then ends: the comment stays and goes to nobody else by itself",async () => {
        await show("가격"); await work(false); await listed("메뉴.md").click(); await remark("차림표 31 라면","라면은 5000원"); await press("의견 추가");
        const target = review.locator(".ui-select"); await target.click(); await page.locator('.ui-menu[role="listbox"]:popover-open').getByText("메뉴 담당",{exact:true}).click();
        const other = await user.open(server.url); await t.moves.show(other,its["메뉴"]); await other.getByRole("button",{name:"더보기"}).last().click(); await other.locator("[popover]:popover-open").getByText("이름 변경",{exact:true}).click(); await other.locator("dialog[open]").waitFor();
        await other.keyboard.press("ControlOrMeta+A"); await other.keyboard.insertText("메뉴판 담당"); await other.keyboard.press("Enter"); await other.locator("header").getByText("메뉴판 담당").waitFor(); await delay(2000);
        await shot("target-renamed"); assert.equal((await chosenName()).trim(),"메뉴판 담당");
        await closeSession(other,its["메뉴"]); const from = Date.now(); while (Date.now() - from < 40000 && (await chosenName()).includes("메뉴")) await delay(500);
        await delay(1000); await shot("target-gone"); t.note("after it ended the page says: " + await chosenName() + " | " + (await review.innerText()).replaceAll("\n"," / ")); await other.close();
        assert.ok((await review.innerText()).includes("라면은 5000원"));
        assert.match(await chosenName(),/메뉴판 담당.*받을 수 없음/s); await review.getByRole("button",{name:"수정 요청 보내기"}).click({force:true}); await delay(1500); assert.ok((await review.innerText()).includes("라면은 5000원"),"sent although its session is gone");
        await target.click(); await page.locator('.ui-menu[role="listbox"]:popover-open').getByText("코덱스 담당",{exact:true}).click(); await press("수정 요청 보내기"); await panel.getByText("‘코덱스 담당’에 수정 요청을 보냈습니다").waitFor();
        await until(() => told("코덱스","라면은 5000원"),"Codex reads it",10000); assert.equal(told("가격","라면은 5000원"),0);
    });
    await t.also("while agents write other files all the time, a place is staged and committed, and one file is taken back",async () => {
        await show("가격"); await work(true); git("reset","-q"); await panel.getByText("스테이징됨 0").waitFor({timeout:10000}); put("가격.md","김밥 9000\n라면 9000\n"); await listed("메뉴.md").click(); await panel.getByRole("button",{name:"이 부분 스테이징",exact:true}).first().waitFor();
        let writes = true, n = 0; const writer = (async () => { for (; writes; await delay(60)) { put("일지.md",++n + "\n"); put("부스러기-" + n % 5 + ".md",n + "\n"); } })();
        try {
            await delay(1000); await panel.getByRole("button",{name:"이 부분 스테이징",exact:true}).last().click({timeout:10000}); await delay(2000); await shot("busy-staged"); t.note("busy, staged: " + git("diff","--cached","-U0").split("\n").filter(l => /^[+-][^+-]/.test(l)).join(" / "));
            await until(() => git("diff","--cached").includes("에이전트가 더 씀") && !git("diff","--cached").includes("떡볶이"),"only the last place is staged",3000);
            await message.fill("바쁜 중의 커밋"); await panel.getByRole("button",{name:/^파일 \d개 커밋$/}).click({timeout:10000}); await until(() => last() === "바쁜 중의 커밋","the commit",10000); await shot("busy-committed");
            await listed("가격.md").click({button:"right",timeout:10000}); await page.getByRole("menuitem",{name:"변경 되돌리기",exact:true}).click({timeout:10000}); await until(() => read("가격.md") === "김밥 3500\n라면 4000\n","taken back",10000);
        } finally { writes = false; await writer; }
        await shot("busy-end"); await work(false); assert.deepEqual(git("show","--name-only","--format=").split("\n"),["메뉴.md"]);
    });
    await t.also("a comment half written stays with its copy while the user looks at another session",async () => {
        await show("가격"); await work(false); await listed("메뉴.md").click(); await panel.locator(".git-code .cell.plus").first().locator(".gutter").click(); await review.getByLabel("의견",{exact:true}).fill("반쯤 쓴 의견");
        await t.moves.show(page,its["셸"]); await delay(1500); await shot("other-copy"); t.note("in the other copy: " + (await review.isVisible() ? await review.innerText() : "nothing"));
        await show("가격"); await delay(1500); await shot("copy-back"); const all = await review.innerText() + " " + await review.getByLabel("의견",{exact:true}).inputValue(); assert.ok(all.includes("반쯤 쓴 의견"),all);
    });
    await t.also("simple saving while an agent goes on either saves or keeps the message",async () => {
        let writes = true, n = 0; const writer = (async () => { for (; writes; await delay(60)) put("일지.md",++n + "\n"); })();
        try { await work(false); await message.fill("한 번에 저장"); await press("변경 저장"); await delay(4000); await shot("simple-saved"); t.note("simple: " + last() + " | " + await message.inputValue()); assert.ok(last() === "한 번에 저장" || await message.inputValue() === "한 번에 저장"); }
        finally { writes = false; await writer; }
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
},{claude,codex});
