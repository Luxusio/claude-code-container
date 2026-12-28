// B1: a folder with Korean letters, spaces and signs in its name, a new project, and a folder that is not there.
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { task, until } from "./kit.mjs";

await task("B1","프로젝트 열기",async t => {
    const name = "주문 & 배송 (2026) 100%", project = t.folder(join("가게 관리",name),{git:true,files:{"읽어 보기.md":"# 가게\n"}});
    const server = await t.step("ccc agent serve shows an address",() => t.serve());
    const {open} = await t.browser(), page = await open(server.url), dialog = page.locator("dialog[open]");
    const listed = text => page.locator(".tree .project").filter({hasText:text});
    const shell = async (project, where) => {
        await t.session(page,project,"shell");
        // The prompt names the folder.
        await until(async () => (await t.screen(page)).trim(),"a prompt");
        await page.waitForTimeout(1500);
        await page.keyboard.type(t.windows ? "(Get-Location).Path; 'x' > made.txt" : "pwd; echo x > made.txt"); await page.keyboard.press("Enter");
        await until(() => existsSync(join(where,"made.txt")),"a file made in the folder");
    };
    await t.step("the folder is found by clicking through the list",async () => {
        await page.getByRole("button",{name:"가게 관리"}).click();
        await page.getByRole("button",{name}).click();
        await page.getByRole("button",{name:name + "에서 시작"}).click();
        await listed(name).waitFor();
        await dialog.locator("button[type=submit]:enabled").waitFor();
        await t.picture(page,"first");
        await page.keyboard.press("Escape");
        await dialog.waitFor({state:"detached"});
    });
    await t.step("a shell works in it",async () => {
        await shell(name,project);
        assert.ok((await t.screen(page)).replaceAll("\n","").includes(name),await t.screen(page));
        await t.picture(page,"shell");
    });
    await t.step("its changes are seen",async () => {
        await page.getByRole("button",{name:/^변경/}).first().click();
        await page.getByText("작업 중인 변경 1개").waitFor();
        await t.picture(page,"changes");
        await page.getByRole("button",{name:/^파일/}).first().click();
        await page.getByText("읽어 보기.md").first().waitFor();
    });
    await t.step("a new project needs a name only",async () => {
        await page.getByRole("complementary").getByRole("button",{name:"프로젝트 만들기"}).click();
        await dialog.getByLabel("프로젝트 이름").fill("새 가게: 2호점?");
        await dialog.getByRole("button",{name:"프로젝트 만들기"}).click();
        await dialog.getByText("이 이름으로는 폴더를 만들 수 없습니다.").waitFor();
        await dialog.getByLabel("프로젝트 이름").fill("새 가게 2호점");
        await dialog.getByRole("button",{name:"프로젝트 만들기"}).click();
        await listed("새 가게 2호점").waitFor();
        await dialog.getByText("새 가게 2호점에 새 세션").waitFor();
        await t.picture(page,"new");
        await page.keyboard.press("Escape");
        await dialog.waitFor({state:"detached"});
    });
    const typed = async path => {
        await page.getByRole("complementary").getByRole("button",{name:"프로젝트 만들기"}).click();
        await dialog.getByRole("button",{name:"추가"}).click();
        await dialog.getByLabel("폴더의 전체 경로").fill(path);
        await page.waitForTimeout(1200);
    };
    await t.step("a folder that is not there says so, and nothing is made",async () => {
        await typed(join(t.home,"없는 폴더"));
        await dialog.getByText("이 경로에는 폴더가 없습니다.").waitFor();
        await t.picture(page,"missing");
        await dialog.getByRole("button",{name:"이 폴더 사용"}).click();
        await dialog.getByRole("button",{name:"프로젝트 만들기"}).click();
        await dialog.getByText("이 경로에는 폴더가 없습니다.").waitFor();
        assert.equal(await listed("없는 폴더").count(),0);
        assert.equal(existsSync(join(t.home,"없는 폴더")),false);
    });
    await t.step("a typed path with quotes, as Explorer copies it, opens the project that is there already",async () => {
        await dialog.getByRole("button",{name:"취소"}).click();
        await dialog.waitFor({state:"detached"});
        await typed(`"${project}"`);
        await dialog.getByRole("button",{name:"이 폴더 사용"}).click();
        await dialog.getByRole("button",{name:"프로젝트 만들기"}).click();
        await page.waitForTimeout(1500);
        assert.equal(await listed(name).count(),1);
        await t.picture(page,"again");
    });
    await t.step("after a new start of the server everything is listed",async () => {
        await server.stop();
        const next = await t.serve(), again = await open(next.url);
        for (const text of [name,"새 가게 2호점"]) await again.locator(".tree .project").filter({hasText:text}).waitFor();
        await next.stop();
    });
});
