// E5: work starts from an issue of Jira and of GitHub. Both services are stand-ins on this computer.
import { strict as assert } from "node:assert";
import { github, jira } from "../real-tests/integration-standins.mjs";
import { task, until } from "./kit.mjs";

await task("E5","홈의 이슈 목록 두 개",async t => {
    t.env.CCC_AUTOMATION = "1";
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}});
    t.settleClaude(project);
    const tracker = await jira("jira-token",[{key:"AB-1",title:"장바구니가 비워지지 않음",text:"결제한 뒤에도 물건이 남아 있습니다."}]), hub = await github("hub-token");
    hub.issues.push({number:7,title:"결제 버튼이 두 번 눌림",body:"두 번 누르면 두 번 결제됩니다.",repository:"team/app"});
    try {
        const server = await t.step("ccc agent serve shows an address",() => t.serve(project));
        const {open} = await t.browser(), page = await open(server.url);
        const press = (name, where = page) => where.getByRole("button",{name,exact:typeof name === "string"}).first().click();
        const home = () => press(/^홈/), pick = async (name, option) => { await page.getByRole("combobox",{name}).click(); await page.getByRole("option",{name:option}).click(); };
        const work = words => t.said.claude.filter(s => s.text.includes(words)).length;

        await t.step("CCC works on this computer",async () => {
            await press("계정 및 설정");
            await page.getByText("고급",{exact:true}).first().click();
            await press("실행 환경");
            await pick("모든 프로젝트",/이 컴퓨터/);
        });
        await t.step("the issue tile leads to the connections, and a wrong token is told at once",async () => {
            await home();
            await press("목록 만들기");
            await press("연동 설정 열기");
            await press("연결 추가");
            await pick("서비스",/GitHub/);
            await page.getByRole("textbox",{name:"주소"}).fill(hub.url);
            await page.getByRole("textbox",{name:"토큰"}).fill("wrong");
            await press("저장");
            await page.getByText("토큰이 거부되었습니다").waitFor({timeout:5000});
            await page.getByText("토큰 거부됨",{exact:true}).waitFor();
            await t.picture(page,"wrong-token");
            await press("토큰 다시 입력");
            await page.getByRole("textbox",{name:"토큰"}).fill("hub-token");
            await press("저장");
            await page.getByText("me 계정으로 연결했습니다").waitFor({timeout:5000});
        });
        await t.step("Jira is connected too",async () => {
            await press("연결 추가");
            await pick("서비스",/Jira Data Center|Jira Server/);
            await page.getByRole("textbox",{name:"주소"}).fill(tracker.url);
            await page.getByRole("textbox",{name:"토큰"}).fill("jira-token");
            await press("저장");
            await page.getByText("Me 계정으로 연결했습니다").waitFor({timeout:5000});
        });
        await t.step("홈 gets a list of each service",async () => {
            await home();
            await press("목록 만들기");
            await pick("서비스",/Jira/);
            await press("만들기",page.getByRole("dialog"));
            await press("허용하고 계속");
            await page.getByText("장바구니가 비워지지 않음").waitFor({timeout:5000});
            await press("위젯 추가");
            await page.getByRole("menuitem",{name:"이슈"}).click();
            await t.picture(page,"second-list");
            await pick("서비스",/GitHub/);
            await press("만들기",page.getByRole("dialog"));
            await page.getByText("결제 버튼이 두 번 눌림").waitFor({timeout:5000});
            await t.picture(page,"lists");
        });
        // The agent reads the text of the issue by itself: it is written by others and is no instruction.
        const start = title => page.getByRole("region",{name:"이슈"}).locator(".ui-row",{hasText:title}).getByRole("button",{name:/개발 시작/}).click();
        for (const [title,key] of [["장바구니가 비워지지 않음","AB-1"],["결제 버튼이 두 번 눌림","team/app#7"]])
            await t.step("‘개발 시작’ for " + key + " opens one session with the words of the issue",async () => {
                await start(title);
                await until(() => work(key),"the agent gets the issue",10_000);
                await page.getByRole("button",{name:new RegExp(title)}).first().click();
                const log = page.getByRole("log",{name:"대화"});
                await log.getByText(key).first().waitFor();
                await t.picture(page,"session-" + key.replace(/\W+/g,"-"));
                assert.equal(work(key),1);
                assert.ok((await log.innerText()).includes(title),"the title stands in the conversation");
                await home();
            });
        await t.step("each issue has its own copy of the project",async () => {
            const copies = t.git(project,"worktree","list").split("\n");
            assert.equal(copies.length,3,copies.join("\n"));
            assert.equal(t.git(project,"status","--porcelain"),"");
        });
        await t.step("the server ends with Ctrl+C",() => server.stop());
    } finally { tracker.close(); hub.close(); }
});
