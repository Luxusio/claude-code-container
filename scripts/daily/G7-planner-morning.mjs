// G7: the morning of somebody who plans events and writes no programs: a folder with office files, no Git, no Docker, two questions at once.
import { strict as assert } from "node:assert";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { delay, task, until } from "./kit.mjs";

await task("G7","기획자의 오전",async t => {
    const name = "2026 여름 행사", project = t.folder(name,{files:{"회의 메모.txt":"7/2 회의\n- 경품은 커피 쿠폰으로\n"}});
    // An office file is packed, so it is no text. What is in it does not matter here.
    const table = Buffer.from([0x50,0x4b,3,4,0,0,0xff,0xfe,0,0]);
    writeFileSync(join(project,"예산안_2026.xlsx"),table);
    // This Claude was used before, but never in this folder. Git knows no name, and Docker does not run.
    t.settleClaude(t.folder("다른 일"));
    writeFileSync(join(t.home,".gitconfig"),"");
    t.env.DOCKER_HOST = "tcp://127.0.0.1:9";
    let server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const {open} = await t.browser();
    let page = await open(server.url);
    const press = label => page.getByRole("button",{name:label,exact:true}).filter({visible:true}).first().click();
    const say = async (field, text) => { await field.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
    const field = () => page.getByLabel("세션에 할 말").filter({visible:true}).first(), sees = (text, more) => page.getByText(text,more).filter({visible:true}).first().waitFor({timeout:30000});

    await t.step("without Docker the page says so, and leaves the message to the user",async () => {
        await page.locator(".tree .project").filter({hasText:name}).first().click();
        await say(field(),"안녕");
        await page.locator(".thread-prepare").getByText(/Docker/).first().waitFor();
        await t.picture(page,"no-docker");
        await press("보내지 않기");
        await sees("보내지 않았습니다.",{exact:true});
        assert.equal(await page.getByText("내부 오류").count(),0);
        await t.picture(page,"not-sent");
    });
    await t.step("sent again on this computer, Claude first asks about the folder",async () => {
        await press("다시 보내기");
        await press("이 컴퓨터에서 실행");
        await page.getByRole("button",{name:"터미널에서 답하기"}).filter({visible:true}).click({timeout:60000});
        await t.sees(page,"trust");
        // The input belongs to the only window there is.
        await delay(1000);
        assert.equal(await page.getByText("보기만 합니다").filter({visible:true}).count(),0);
        await t.picture(page,"trust");
        const chosen = async () => (await t.screen(page)).split("\n").find(l => /^\s*[❯>] /.test(l)) ?? "";
        for (let i = 0; i < 3 && !/yes/i.test(await chosen()); i++) { await page.keyboard.press("ArrowDown"); await delay(300); }
        assert.match(await chosen(),/yes/i);
        await page.keyboard.press("Enter");
    });
    await t.step("the first message is answered once",async () => {
        await until(async () => { const back = page.getByRole("button",{name:"대화로 보기"}).filter({visible:true}); if (await back.count()) await back.first().click(); return page.getByText("답: 안녕").filter({visible:true}).count(); },"the answer",60000);
        assert.equal(await page.getByText("답: 안녕").filter({visible:true}).count(),1);
        assert.equal(await page.getByText("시작하기 전에 답할 것이").filter({visible:true}).count(),0);
        await t.picture(page,"answer");
    });
    await t.step("an Excel file says why it does not open, and a text file does",async () => {
        await press("파일");
        await page.locator(".files").getByText("예산안_2026.xlsx").click();
        await sees("‘예산안_2026.xlsx’ 파일을 여기서 열지 못했습니다");
        await t.picture(page,"excel");
        await page.locator(".files").getByText("회의 메모.txt").click();
        await page.locator(".editor .cm-content").click();
        assert.equal(await page.getByText("여기서 열지 못했습니다").count(),0);
        await page.keyboard.press("ControlOrMeta+End");
        await page.keyboard.insertText("- 예산은 다음 주에\n");
        await page.keyboard.press("ControlOrMeta+s");
        await until(() => readFileSync(join(project,"회의 메모.txt"),"utf8") === "7/2 회의\n- 경품은 커피 쿠폰으로\n- 예산은 다음 주에\n","the saved text on the disk");
        await sees("저장하고 디스크 내용을 확인했습니다.");
        await t.picture(page,"saved");
        assert.deepEqual(readFileSync(join(project,"예산안_2026.xlsx")),table);
    });
    await t.step("the changes are kept without knowing Git, after a name was asked for",async () => {
        await page.getByRole("button",{name:/^변경: /}).first().click();
        await press("변경 기록 시작");
        await page.locator('[data-panel="git"], .dock-panel').getByText(/작업 중인 변경 2개/).first().click();
        await page.getByPlaceholder("무엇을 바꿨는지 적어 두세요").filter({visible:true}).fill("회의 메모 정리");
        await press("변경 저장");
        const sheet = page.locator("dialog[open]");
        // The Git of a Mac takes the name of the account and does not ask.
        const kept = () => t.git(project,"log","--all","--format=%an %s"), named = sheet.getByLabel("이름",{exact:true});
        await until(async () => await named.isVisible() || process.platform === "darwin" && kept(),"the question for a name");
        if (await named.isVisible()) {
            await named.fill("김기획");
            await sheet.getByLabel("이메일").fill("plan@example.com");
            await t.picture(page,"author");
            await press("이름 저장하고 계속");
            await sheet.getByRole("button",{name:"저장",exact:true}).click();
            await until(() => kept() === "김기획 회의 메모 정리","the kept changes");
        } else { assert.match(kept(),/^\S.* 회의 메모 정리$/); t.note("Git made up the author from the account: " + t.git(project,"log","--all","--format=%an")); }
        assert.equal(t.git(project,"status","--porcelain"),"");
        await t.picture(page,"kept");
    });
    await t.step("a new session takes the keyboard, and asks before it runs a command",async () => {
        await t.session(page,name,"claude");
        await field().waitFor({timeout:60000});
        await until(() => page.evaluate(() => document.activeElement?.getAttribute("aria-label") === "세션에 할 말" || document.activeElement?.ariaLabel === "세션에 할 말"),"the keyboard in the message box",5000);
        await page.keyboard.insertText("명령 하나 실행해 줘");
        await page.keyboard.press("Enter");
        await page.getByRole("button",{name:/^허락/}).filter({visible:true}).first().click({timeout:30000});
        await until(() => existsSync(join(project,"made-by-claude")),"the file of the command");
        await t.picture(page,"allowed");
    });
    await t.step("two sessions work at the same time, also while the browser is closed",async () => {
        await say(field(),"오래 걸리는 조사");
        await sees("오래 걸리는 조사");
        await t.session(page,name,"claude");
        await field().waitFor({timeout:60000});
        await say(field(),"짧은 질문");
        await sees("답: 짧은 질문");
        assert.equal(await page.getByText("답: 오래 걸리는 조사").filter({visible:true}).count(),0);
        await page.close({runBeforeUnload:false});
        // Lunch.
        await delay(9000);
    });
    const threads = async () => {
        page = await open(server.url);
        await page.locator(".tree .project").filter({hasText:name}).first().click();
        await sees("답: 안녕");
        return page.locator(".thread-list");
    };
    await t.step("after lunch the conversations are there with their answers",async () => {
        const list = await threads();
        await t.picture(page,"after-lunch");
        // Beside the open tools there is no room for the list.
        await page.getByRole("button",{name:/^스레드 2/}).filter({visible:true}).click();
        await list.getByText("명령 하나 실행해 줘").first().click();
        await sees("답: 오래 걸리는 조사");
        await t.picture(page,"long-answer");
    });
    await t.step("the next day the search finds yesterday's conversation, and it goes on",async () => {
        await page.close();
        await server.stop();
        server = await t.serve(project);
        await threads();
        await page.keyboard.press("ControlOrMeta+k");
        await page.keyboard.insertText("짧은 질문");
        await t.picture(page,"search");
        await page.keyboard.press("Enter");
        await sees("답: 짧은 질문");
        await say(field(),"하나 더");
        await sees("답: 하나 더");
        await t.picture(page,"next-day");
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
