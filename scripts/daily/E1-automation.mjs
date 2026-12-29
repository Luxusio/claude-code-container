// E1: an automation from a sentence and one from blocks: tried, on, started by the clock once, also after CCC was off, and off again.
import { strict as assert } from "node:assert";
import { delay, task, until } from "./kit.mjs";

const clock = at => new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Seoul",hour:"2-digit",minute:"2-digit"}).format(at);

await task("E1","자동화 만들기",async t => {
    t.env.CCC_AUTOMATION = "1";
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}});
    t.settleClaude(project);
    let server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const {open} = await t.browser();
    let page = await open(server.url);
    const press = (name, where = page) => where.getByRole("button",{name,exact:typeof name === "string"}).first().click();
    const home = () => press(/^홈/), tile = name => page.getByRole("region",{name,exact:true});
    /** What the agents were told by automations. */
    const told = words => t.said.claude.filter(s => s.text.includes(words) && s.text.includes("comes from an automation")).length;

    await t.step("CCC works on this computer",async () => {
        await press("계정 및 설정");
        await page.getByText("고급",{exact:true}).first().click();
        await press("실행 환경");
        await page.getByRole("combobox",{name:"모든 프로젝트"}).click();
        await page.getByRole("option",{name:/이 컴퓨터/}).click();
    });
    await t.step("a sentence becomes an automation that is on",async () => {
        await home();
        await press("새 자동화",tile("자동화"));
        await page.getByRole("textbox",{name:"무엇을 자동으로 할까요?"}).fill("매일 아침 저장소의 변경을 요약해 줘");
        await press("만들기");
        await press("허용하고 계속");
        await until(async () => await page.getByRole("textbox",{name:"자동화 이름"}).inputValue({timeout:10_000}) === "매일 변경 요약","the new automation",10_000);
        await page.getByText("매일 09:00").waitFor();
        assert.equal(await page.getByRole("switch",{name:"켜짐"}).isChecked(),true);
        await t.picture(page,"made");
    });
    await t.step("a try runs once and its result stands on 홈",async () => {
        await press("한 번 실행해 보기");
        await press("실행",page.getByRole("dialog"));
        await home();
        await tile("확인 필요").getByText("맡은 일을 마쳤습니다.").waitFor();
        await t.picture(page,"result");
        await press("실행 보기",tile("확인 필요"));
        await page.getByRole("heading",{name:"매일 변경 요약"}).waitFor();
        await page.getByRole("tabpanel").locator("pre",{hasText:"맡은 일을 마쳤습니다."}).first().waitFor();
        assert.equal(told("어제 변경을 요약하세요"),1);
        await home();
        await tile("확인 필요").getByText("확인할 알림이 없습니다.").waitFor();
    });
    await t.step("it is switched off and its row stays in place",async () => {
        await tile("자동화").getByRole("switch",{name:"매일 변경 요약 켜기"}).click();
        await until(async () => !/다음/.test(await tile("자동화").innerText()),"no next time");
    });

    let time;
    await t.step("blocks make another one, for a time in a minute or two",async () => {
        await press("새 자동화",tile("자동화"));
        await press("빈 자동화로 직접 만들기");
        await page.getByRole("textbox",{name:"자동화 이름"}).fill("의존성 점검");
        await press("블록 추가");
        await page.getByRole("menuitem",{name:"나에게 물어보기"}).click();
        await page.getByRole("textbox",{name:/승인할 내용/}).fill("오늘도 점검할까요?");
        await press("확인");
        await press("블록 추가");
        await page.getByRole("menuitem",{name:"AI에게 맡기기"}).click();
        await page.getByText("채울 것: 할 일").waitFor();
        await page.getByRole("textbox",{name:"할 일"}).fill("의존성을 점검해 줘");
        await press("확인");
        await press(/직접 시작할 때/);
        await page.getByRole("combobox",{name:"시작 조건"}).click();
        await page.getByRole("option",{name:"일정"}).click();
        for (const day of ["일","토"]) await page.getByRole("checkbox",{name:day,exact:true}).check({force:true});
        // At least half a minute is left to switch it on.
        time = clock(Date.now() + 90_000);
        await page.getByRole("combobox",{name:"시각"}).fill(time);
        await page.keyboard.press("Tab");
        await page.getByRole("button",{name:"매일 " + time}).waitFor();
        await press("확인");
        await t.picture(page,"blocks");
        await press("켜기");
        await page.getByRole("switch",{name:"켜짐"}).waitFor();
    });
    await t.step("it starts at its time, asks on 홈 and goes on after the yes",async () => {
        await home();
        await until(() => clock(Date.now()) === time,"the time",120_000);
        await tile("확인 필요").getByText("오늘도 점검할까요?").waitFor({timeout:10_000});
        await t.picture(page,"asks");
        assert.equal(told("의존성을 점검해 줘"),0);
        await press("승인",tile("확인 필요"));
        await until(() => told("의존성을 점검해 줘") === 1,"the agent gets its work",10_000);
        await until(async () => /의존성 점검\s+완료/.test(await tile("자동화").innerText()),"the end of the run",10_000);
    });

    await t.step("a time that passed while CCC was off is made up for once",async () => {
        await press(/^의존성 점검/,tile("자동화"));
        await press(new RegExp("^매일 " + time));
        time = clock(Date.now() + 90_000);
        await page.getByRole("combobox",{name:"시각"}).fill(time);
        await page.keyboard.press("Tab");
        await press("확인");
        await press("변경 적용");
        await page.getByRole("button",{name:"변경 적용"}).waitFor({state:"detached"});
        await page.close();
        await server.stop();
        await until(() => clock(Date.now()) === time,"the time",120_000);
        await delay(2000);
        server = await t.serve(project);
        page = await open(server.url);
        await home();
        await tile("확인 필요").getByText("오늘도 점검할까요?").waitFor({timeout:10_000});
        await t.picture(page,"after-off");
        await press("거절",tile("확인 필요"));
        await press("모두 보기",tile("자동화"));
        await press("전체 기록");
        const runs = page.locator("main").getByRole("button").filter({hasText:"의존성 점검 · 일정"});
        await until(async () => await runs.count() === 2,"two runs in all, one for each time",5000);
        await t.picture(page,"runs");
        assert.equal(told("의존성을 점검해 줘"),1);
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
