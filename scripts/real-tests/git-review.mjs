// The history as the first view of "변경": choose a commit, read it, comment on lines, and send that to the agent as one request.
// Real page, server, Git and terminal in a temporary home. The provider CLI is a stand-in.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/git-review.mjs [folder for pictures]
import { offeredBy } from "./pick.cjs";
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { sandbox, terminals, until } from "./messages-support.mjs";
import { trialHome } from "./trial-home.cjs";

const {chromium} = createRequire(import.meta.url)(process.env.PW ?? "playwright-core"), pictures = process.argv[2];
await sandbox(async ({serve,home,root}) => {
    writeFileSync(join(home,".gitconfig"),"[user]\n\tname = 김 기획\n\temail = plan@example.org\n[init]\n\tdefaultBranch = main\n");
    const folder = root ?? join(home,"work/app"), env = {...trialHome(home),PATH:process.env.PATH,GIT_CONFIG_NOSYSTEM:"1"};
    let day = 1;
    const git = (...args) => execFileSync("git",args,{cwd:folder,env:{...env,GIT_AUTHOR_DATE:`2026-12-0${day} 10:00`,GIT_COMMITTER_DATE:`2026-12-0${day} 10:00`},encoding:"utf8"}).trim();
    const put = (name,text) => { mkdirSync(dirname(join(folder,name)),{recursive:true}); writeFileSync(join(folder,name),text); };
    const commit = (subject,body) => { git("add","-A"); git("commit","-qm",subject,...(body ? ["-m",body] : [])); day++; return git("rev-parse","HEAD"); };
    git("init","-q");
    put("src/price.js","export const fee = 3000;\nexport function total(items) {\n    return items.reduce((sum,i) => sum + i.price,0) + fee;\n}\n");
    put("안내문.md","# 배송 안내\n\n주문 후 3일 안에 도착합니다.\n");
    commit("가격 계산과 배송 안내");
    git("switch","-qc","coupon");
    put("src/coupon.js","export const off = (sum,rate) => sum - sum * rate;\n");
    commit("할인 쿠폰 계산 추가");
    git("switch","-q","main");
    put("안내문.md","# 배송 안내\n\n주문 후 2일 안에 도착합니다.\n제주는 하루 더 걸립니다.\n");
    commit("배송 기간을 2일로 안내");
    git("merge","-q","--no-ff","-m","할인 쿠폰 합치기","coupon"); day++;
    put("src/price.js","export const fee = 3000, freeFrom = 50000;\nexport function total(items) {\n    const sum = items.reduce((all,i) => all + i.price * i.count,0);\n    return sum > freeFrom ? sum : sum + fee;\n}\n");
    const free = commit("5만 원 이상 무료 배송","수량을 곱하지 않던 합계도 함께 고쳤습니다.");
    put("안내문.md","# 배송 안내\n\n주문 후 2일 안에 도착합니다.\n제주는 하루 더 걸립니다.\n5만 원 이상은 무료입니다.\n");
    const head = git("rev-parse","HEAD");

    const server = await serve(), project = (await server.api("projectList")).projects[0].id;
    const {open} = terminals(() => server,project), shell = await open("shell"), agent = await open("claude");
    const browser = await chromium.launch({executablePath:process.env.BIN,headless:true});
    try {
        const context = await browser.newContext({viewport:{width:1440,height:900},deviceScaleFactor:Number(process.env.SCALE ?? 1),colorScheme:process.env.THEME ?? "light"});
        context.setDefaultTimeout(10000);
        const page = await context.newPage(), errors = [], sent = [];
        page.on("pageerror",e => errors.push(e.message));
        page.on("request",r => { if (r.url().endsWith("/api")) { const {action,text} = r.postDataJSON(); if (action === "messageSend") sent.push(text); } });
        const shot = name => pictures ? page.screenshot({path:join(pictures,name + ".png")}) : undefined;
        await page.goto(server.url + `#p/${project}/${agent.id}`);
        const panel = page.locator('[data-panel="git"]'), graph = panel.locator(".git-graph"), rows = graph.locator(".git-row"), files = panel.locator(".git-chosen .git-list .git-row");
        const button = name => panel.getByRole("button",{name,exact:true}), code = panel.locator(".git-code"), review = panel.locator(".git-review");
        await page.getByRole("button",{name:"여기서 입력하기"}).click();
        await page.locator('[data-tool="git"]').click();

        // The history comes first. Nothing else is in view, also not the form for saving.
        await rows.filter({hasText:"5만 원 이상 무료 배송"}).waitFor();
        await rows.first().getByText("작업 중인 변경 1개").waitFor();
        assert.equal(await panel.locator(".git-work").isVisible(),false);
        assert.equal(await panel.locator(".git-chosen").isVisible(),false);
        assert.equal(await review.isVisible(),false);
        assert.equal(await rows.count(),6);
        await shot("graph");

        // A commit, with what was said about it, its files and the lines of one.
        await rows.filter({hasText:"5만 원 이상 무료 배송"}).click();
        await panel.locator(".git-chosen").getByText("수량을 곱하지 않던 합계도 함께 고쳤습니다.").waitFor();
        await shot("commit");
        await files.filter({hasText:"price.js"}).click();
        const line = text => code.locator(".cell",{hasText:text});
        await line("sum > freeFrom").waitFor();
        for (const part of [graph,files.first(),code]) assert(await part.isVisible());
        // A comment on a new line and one on a line that was removed.
        await line("sum > freeFrom").locator(".gutter").click();
        const box = review.locator("textarea");
        await box.fill("딱 5만 원일 때도 무료여야 해요.");
        // Turning to another line keeps what was typed.
        await line("i.price,0) + fee").locator(".gutter").click();
        assert.equal(await box.inputValue(),"");
        await box.fill("이 줄을 지운 이유를 설명해 주세요.");
        await box.press("ControlOrMeta+Enter");
        assert.equal(await review.locator("li").count(),2);
        assert.equal(await code.locator(".said").count(),2);
        await until(async () => await review.locator(".ui-select").isVisible(),"who can get it");
        // The shell cannot get a message.
        assert.equal((await offeredBy(review.locator(".ui-select"))).length,1);
        await shot("review");
        // They stay while the user looks at something else, and closing the page would lose them.
        await rows.first().click();
        await panel.locator(".git-work .git-row",{hasText:"안내문.md"}).click();
        await code.getByText("5만 원 이상은 무료입니다.").waitFor();
        // The message can be written with the lines in view, see git-simple.cjs for a low window.
        assert.equal(await panel.locator(".git-commit").isVisible(),true);
        await shot("working");
        assert.equal(await review.locator("li").count(),2);
        assert.equal(await code.locator(".said").count(),0);
        await code.focus();
        await page.keyboard.press("End"); await page.keyboard.press("Enter");
        await box.fill("필요 없는 의견"); await button("의견 추가").click();
        await review.locator("li",{hasText:"필요 없는 의견"}).getByRole("button",{name:"의견 지우기"}).click();
        assert.equal(sent.length,0);
        // The answer to the first attempt is lost. The comments stay, and sending again does not deliver them twice.
        let lost = false;
        await page.route("**/api",async route => {
            if (lost || route.request().postDataJSON().action !== "messageSend") return route.fallback();
            lost = true;
            await route.fetch();
            await route.abort();
        });
        await button("수정 요청 보내기").click();
        await until(() => lost,"the first attempt");
        await until(async () => await button("수정 요청 보내기").getAttribute("aria-busy") !== "true","its end");
        assert.equal(await review.locator("li").count(),2);
        await button("수정 요청 보내기").click();
        await panel.getByText("수정 요청을 보냈습니다.",{exact:false}).waitFor();
        assert.equal(await review.isVisible(),false);
        assert.equal(sent.length,2);
        const {messages} = await server.api("messageList",{project,session:agent.id});
        assert.equal(messages.length,1);
        for (const part of [free.slice(0,8),"5만 원 이상 무료 배송","src/price.js 4행","딱 5만 원일 때도 무료여야 해요.","src/price.js 3행 (지운 줄)","이 줄을 지운 이유를 설명해 주세요."]) assert(messages[0].text.includes(part),part + " in " + messages[0].text);
        assert(!messages[0].text.includes("필요 없는"));
        // Reading and commenting changed nothing in the repository.
        assert.equal(git("rev-parse","HEAD"),head);
        assert.equal(git("status","--porcelain"),"M " + git("diff","--name-only"));

        // Back to the history alone. The menu of a commit has nothing that changes it.
        await button("작업 중인 변경 닫기").click();
        await until(async () => !await panel.locator(".git-work").isVisible(),"only the history");
        await rows.filter({hasText:"배송 기간을 2일로"}).click({button:"right"});
        assert.deepEqual(await page.locator("[role=menuitem]").allTextContents(),["커밋 ID 복사"]);
        await page.keyboard.press("Escape");
        // A commit made by the agent appears by itself.
        git("add","-A"); git("commit","-qm","무료 배송 안내");
        await rows.filter({hasText:"무료 배송 안내"}).waitFor();

        // Beside a shell the request can go to the agent as well. In a narrow window everything is within reach.
        await page.goto(server.url + `#p/${project}/${shell.id}`);
        await page.setViewportSize({width:390,height:760});
        // There the session takes the whole window.
        await panel.waitFor({state:"hidden"});
        await page.locator('[data-tool="git"]').click();
        await rows.filter({hasText:"무료 배송 안내"}).click();
        await shot("narrow-commit");
        await files.first().click();
        await line("5만 원 이상은").locator(".gutter").click();
        await box.fill("문장을 짧게"); await button("의견 추가").click();
        await until(async () => await review.locator(".ui-select").isVisible(),"the agent is offered");
        await shot("narrow");
        const wide = await panel.evaluate(e => [...e.querySelectorAll("button:not([aria-hidden=true])")].filter(b => b.checkVisibility() && b.getBoundingClientRect().right > innerWidth + 1).map(b => b.ariaLabel || b.textContent));
        assert.deepEqual(wide,[]);
        assert.deepEqual(errors,[]);
        console.log("PASS history, commit, comments, one request to the agent");
    } finally { await browser.close(); }
});
