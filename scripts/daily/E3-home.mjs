// E3: 홈 is made to one's own liking, and a session that waits for an answer is found and answered from there.
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { task, until } from "./kit.mjs";

await task("E3","홈과 알림",async t => {
    t.env.CCC_AUTOMATION = "1";
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}});
    t.settleClaude(project);
    const server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const {open} = await t.browser(), page = await open(server.url);
    const press = (name, where = page) => where.getByRole("button",{name,exact:typeof name === "string"}).first().click();
    const home = () => press(/^홈/), tile = name => page.getByRole("region",{name,exact:true});
    const field = page.locator(".term").getByLabel("세션에 할 말"), log = page.getByRole("log",{name:"대화"});
    const say = async text => { await field.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };

    await t.step("two sessions work, and one of them asks",async () => {
        await t.session(page,"가게 shop","claude");
        await field.waitFor();
        await say("안녕");
        await log.getByText("답: 안녕").waitFor();
        await t.session(page,"가게 shop","claude");
        await until(async () => !(await log.innerText()).includes("답: 안녕"),"the second session");
        await field.waitFor();
        await say("명령 하나 실행해 줘");
        await log.locator("pre").getByText("touch made-by-claude").waitFor();
    });
    await t.step("홈 names the session that waits and leads to it",async () => {
        await home();
        await tile("확인 필요").getByRole("button",{name:"세션 열기"}).waitFor({timeout:5000});
        await t.picture(page,"waits");
        assert.equal(await tile("확인 필요").getByRole("button",{name:"세션 열기"}).count(),1);
        await press("세션 열기",tile("확인 필요"));
        await log.locator("pre").getByText("touch made-by-claude").waitFor();
        assert.equal(existsSync(join(project,"made-by-claude")),false);
        await press(/^허[용락]/);
        await until(() => existsSync(join(project,"made-by-claude")),"the file of the command",10_000);
        await home();
        await tile("확인 필요").getByText("확인할 알림이 없습니다.").waitFor({timeout:5000});
    });
    await t.step("a tile comes, another goes, and both stay so",async () => {
        await press("위젯 추가");
        await page.getByRole("menuitem",{name:"최근 세션"}).click();
        await tile("최근 세션").getByText("명령 하나 실행해 줘").waitFor();
        await page.getByRole("button",{name:/^(?:내 )?홈$/}).last().click();
        await page.getByRole("menuitem",{name:"이 홈 편집"}).click();
        await press("리뷰 요청 빼기");
        await press("완료");
        await t.picture(page,"changed");
        await page.reload();
        await tile("최근 세션").getByText("명령 하나 실행해 줘").waitFor();
        assert.equal(await tile("리뷰 요청").count(),0);
    });
    await t.step("a second 홈 has its own name and tiles",async () => {
        await page.getByRole("button",{name:/^(?:내 )?홈$/}).last().click();
        await page.getByRole("menuitem",{name:"새 홈"}).click();
        await page.getByRole("dialog").getByRole("textbox",{name:"이름"}).fill("집");
        await press("만들기",page.getByRole("dialog"));
        await page.getByRole("button",{name:"집",exact:true}).waitFor();
        assert.equal(await tile("최근 세션").count(),0);
        await t.picture(page,"second");
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
