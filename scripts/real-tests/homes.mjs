// Several 홈: made, switched, each with its own tiles and its own projects. The issue list, answers right there, reviews,
// things to do later, and the page of a task with what the agent put on it.
// Real server, page, terminal owner and Git. Jira, GitLab and the Claude CLI are stand-ins.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/homes.mjs [screenshot folder]
import { pickFrom } from "./pick.cjs";
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { gitlab, jira } from "./integration-standins.mjs";
import { sandbox, terminals, until } from "./messages-support.mjs";

const {chromium} = createRequire(import.meta.url)(process.env.PW ?? "playwright-core");
await sandbox(async ({serve,home,root,env}) => {
    const git = (cwd, ...args) => execFileSync("git",args,{cwd,encoding:"utf8",env:{...env,GIT_AUTHOR_NAME:"T",GIT_AUTHOR_EMAIL:"t@example.invalid",GIT_COMMITTER_NAME:"T",GIT_COMMITTER_EMAIL:"t@example.invalid"}});
    const token = "tok-SECRET-homes", tracker = await jira(token,[{key:"SHOP-142",title:"장바구니 수량이 두 번 더해지는 문제"},{key:"SHOP-138",title:"주문 내역에서 영수증 내려받기"},
        {key:"SHOP-131",title:"검색 결과가 느리게 열리는 문제 개선"},{key:"SHOP-129",title:"쿠폰 사용 기간이 하루 일찍 끝나는 문제"}]), lab = await gitlab(token);
    lab.reviews.push({number:318,title:"배송지 저장 방식 변경",repository:"team/shop-api",author:"kim",files:9});
    const start = cwd => { mkdirSync(cwd,{recursive:true}); git(cwd,"init","-q","-b","main"); writeFileSync(join(cwd,"a.txt"),"a\n"); git(cwd,"add","."); git(cwd,"commit","-qm","first"); };
    const shop = join(home,"code/shop-api"), blog = join(home,"code/blog");
    start(root); start(shop); start(blog);
    git(shop,"remote","add","origin",lab.url + "/team/shop-api.git");
    const server = await serve(), api = server.api;
    const work = await api("projectOpen",{path:shop,name:"shop-api"}), own = await api("projectOpen",{path:blog,name:"blog"});
    const ids = {shop:work.project?.id ?? work.id,blog:own.project?.id ?? own.id}, first = (await api("projectList")).projects.find(p => !Object.values(ids).includes(p.id));
    await api("projectArchive",{project:first.id,archived:true});
    await api("projectTrust",{project:ids.shop,trusted:true});
    for (const project of Object.values(ids)) await api("environmentChoose",{project,choice:{environment:"local",profile:"default"}});
    for (const [kind,name,baseUrl] of [["jira-server","회사 Jira",tracker.url],["gitlab","GitLab",lab.url]]) {
        const {id} = await api("integrationConnectionSave",{kind,name,baseUrl});
        await api("integrationTokenSet",{id,token,baseUrl});
    }
    const browser = await chromium.launch({executablePath:process.env.BIN,headless:true});
    let page;
    try {
        page = await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:Number(process.env.SCALE ?? 1)});
        const errors = [];
        page.setDefaultTimeout(20000);
        page.on("pageerror",e => errors.push(e.message));
        const shot = async name => { if (process.argv[2]) await page.screenshot({path:join(process.argv[2],name + ".png")}); };
        const part = id => page.locator(id === "stage" ? '.tile[data-part^="widget:issues"]' : `[data-part="${id}"]`), box = page.locator("dialog[open]"), menu = page.locator(".ui-menu:popover-open");
        const name = page.locator(".home-switch > button").first(), row = key => part("stage").locator(`.ui-row:has([data-issue="${key}"])`), group = title => part("stage").locator(".board-group",{hasText:title});
        const make = async (title, projects) => {
            await name.click();
            await menu.getByText("새 홈").click();
            await box.getByLabel("이름").fill(title);
            await pickFrom(box.getByLabel("프로젝트",{exact:true}),"some");
            for (const p of projects) await box.getByLabel(p,{exact:true}).check();
            await shot("new-home-" + title);
            await box.getByRole("button",{name:"만들기"}).click();
        };
        await page.goto(server.url + "#v/home");
        await name.getByText("홈",{exact:true}).waitFor();
        await part("assistant").getByPlaceholder("할 일을 말해 주세요").waitFor();
        await shot("first");
        await make("집",["blog"]);
        await name.getByText("집").waitFor();
        await page.locator(".tree").getByText("blog").waitFor();
        console.log("PASS a home is made with its own projects");

        await make("회사",["shop-api"]);
        await name.getByText("회사").waitFor();
        await part("issues").getByRole("button",{name:"목록 만들기"}).click();
        await box.getByLabel("보여 줄 이슈").waitFor();
        await shot("list-form");
        await box.getByRole("button",{name:"만들기"}).click();
        await group("할 일").getByText("4").waitFor();
        assert.equal(await page.locator(".tree").getByText("blog").count(),0,"a project of the other home is not in the list");
        await part("assistant").getByPlaceholder("할 일을 말해 주세요").waitFor();
        await shot("work-todo");
        console.log("PASS another home has the issue list first and hides what belongs elsewhere");

        await row("SHOP-138").getByRole("button",{name:"개발 시작"}).click();
        await row("SHOP-142").getByRole("button",{name:"개발 시작"}).click();
        await group("진행 중").getByText("2").waitFor();
        const progress = async key => (await api("boardProgress",{connection:"회사 Jira",keys:[key]})).progress[key];
        const talk = async key => { const at = await until(async () => (await progress(key))?.session,"the session of " + key); const t = await terminals(() => server,ids.shop).attach(at.session,"claude"); await t.wait(/<<ready \w+>>/); return t; };
        const receipt = await talk("SHOP-138"), cart = await talk("SHOP-142"), task = async title => (await api("taskList",{project:ids.shop})).tasks.find(t => t.title === title);
        await receipt.tool("task_add",{title:"영수증 내려받기",steps:["원인 찾기","고치기","테스트 작성","화면 비교","병합 요청"]});
        const one = await task("영수증 내려받기");
        await receipt.tool("task_update",{id:one.id,revision:one.revision,finished_steps:["s1","s2"]});
        await row("SHOP-138").getByText("테스트 작성 · 2/5 단계").waitFor();
        await cart.tool("ask_user",{question:"수량을 0으로 바꾸면 상품을 어떻게 할까요?",choices:["장바구니에서 빼기","0개로 남기기"]});
        const ask = part("stage").locator(".inbox-card");
        await ask.getByText("수량을 0으로 바꾸면").waitFor();
        await ask.getByText("장바구니 수량이 두 번").waitFor();
        await group("확인 필요").getByText("1").waitFor();
        await part("work").getByText("진행 중인 일이 없습니다.").waitFor();
        await api("taskAdd",{project:ids.shop,title:"배포 문서 정리",requestId:crypto.randomUUID()});
        await part("todo").getByText("배포 문서 정리").waitFor();
        await part("reviews").locator(".tile-figure").getByText("1",{exact:true}).waitFor();
        await shot("work");
        await part("reviews").getByRole("button",{name:"리뷰 요청 펼치기"}).click();
        await part("reviews").getByText("shop-api !318 · 변경 파일 9개").waitFor();
        await ask.getByRole("button",{name:"다르게"}).click();
        await shot("work-other");
        await ask.getByRole("button",{name:"장바구니에서 빼기"}).click();
        await ask.waitFor({state:"detached"});
        console.log("PASS issues stand by what is to be done, and a question about one is answered in the list");

        await part("reviews").getByRole("button",{name:"리뷰 시작"}).dblclick();
        await part("reviews").getByText("진행 중").waitFor();
        await part("todo").getByRole("button",{name:"맡기기"}).click();
        await part("todo").getByText("적어 둔 일이 없습니다").waitFor();
        const now = (await api("sessionList",{project:ids.shop})).sessions.length;
        assert.equal(now,4,"two issues, one review, one thing to do");
        await part("work").locator(".home-job",{hasText:"배포 문서 정리"}).waitFor();
        assert.equal(await part("work").locator(".home-job").count(),1,"what the list and the reviews show is not told twice");
        await shot("work-more");
        console.log("PASS a review and something from the list are each given to one session");

        const files = {folder:(await api("sessionList",{project:ids.shop})).sessions.find(s => s.id === one.session)};
        assert.ok(files.folder);
        const later = await task("영수증 내려받기");
        await receipt.tool("task_show",{id:one.id,revision:later.revision,pieces:[{type:"text",text:"버튼의 너비가 **390px**로 고정되어 있어 좁은 화면에서 글자가 잘렸습니다."},
            {type:"chart",title:"화면을 여는 시간",unit:"ms",bars:[{label:"고치기 전",value:840},{label:"고친 후",value:210}]},{type:"table",title:"비교",columns:["너비","결과"],rows:[["320","통과"],["390","통과"]]},
            {type:"checks",title:"확인한 것",items:[{text:"너비 320, 390px 화면",ok:true},{text:"실제 기기에서는 확인하지 못함",ok:false}]}]});
        await row("SHOP-138").locator(".ui-row-main").click();
        const item = page.locator(".item");
        await item.getByRole("heading",{name:"영수증 내려받기"}).waitFor();
        await item.getByText("SHOP-138 · shop-api · Claude · 버튼으로 시작").waitFor();
        await item.getByText("실제 기기에서는 확인하지 못함").waitFor();
        await item.getByText("2/5",{exact:true}).waitFor();
        await shot("item");
        await item.getByPlaceholder("이 작업에 대해 말하기").fill("테스트도 돌려 줘");
        await item.getByRole("button",{name:"보내기"}).click();
        await until(async () => await item.locator(".item-write textarea").inputValue() === "","the message is taken");
        await name.getByText("회사").click();
        await menu.locator("[data-home]",{hasText:/^집/}).waitFor();
        await page.waitForTimeout(600);
        await shot("switcher");
        await menu.locator("[data-home]",{hasText:/^집/}).click();
        await part("assistant").getByPlaceholder("할 일을 말해 주세요").waitFor();
        await page.locator(".tree").getByText("blog").waitFor();
        await shot("own");
        await page.reload();
        await name.getByText("집").waitFor();
        console.log("PASS the page of a task shows what the agent wrote, and this device stays with the home that was chosen");

        await name.click();
        await menu.getByText("이 홈 편집").click();
        await page.locator(".tiles-bar").waitFor();
        await shot("edit");
        await page.locator(".tiles-bar").getByRole("button",{name:"홈 설정"}).click();
        await box.getByLabel("이름").fill("우리 집");
        await box.getByRole("button",{name:"적용"}).click();
        await page.locator(".tiles-bar").getByRole("button",{name:"완료"}).click();
        await name.getByText("우리 집").waitFor();
        await name.click();
        await menu.getByText("이 홈 편집").click();
        await page.locator(".tiles-bar").getByRole("button",{name:"삭제"}).click();
        await box.getByRole("button",{name:"삭제"}).click();
        await page.locator(".tiles-bar").waitFor({state:"detached"});
        assert.equal((await api("dashboardList",{kind:"dashboard"})).items.filter(i => !i.builtin).length,2,"the first one and the one for work");
        console.log("PASS a home gets another name, and can be removed");
        assert.deepEqual(errors,[]);
    } catch (error) {
        if (process.argv[2]) await page?.screenshot({path:join(process.argv[2],"failed.png")});
        throw error;
    } finally { await browser.close(); tracker.close(); lab.close(); }
});
