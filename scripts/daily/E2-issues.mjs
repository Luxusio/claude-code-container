// E2: from the issues of Jira, GitHub and GitLab to a session and a merge request. The three services are stand-ins on this computer.
import { strict as assert } from "node:assert";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { github, gitlab, jira } from "../real-tests/integration-standins.mjs";
import { task, until } from "./kit.mjs";

const {pickFrom} = createRequire(import.meta.url)("../real-tests/pick.cjs");
const token = "tok-" + Math.random().toString(36).slice(2), wrong = "tok-wrong";

await task("E2","이슈에서 개발 시작",async t => {
    const long = "장바구니에서 수량을 바꾸고 바로 결제를 누르면 이전 수량으로 주문되는 문제 (모바일, 태블릿, 데스크톱 모두)";
    const tracker = await jira(token,[{key:"SHOP-1",title:"로그인 버튼이 눌리지 않음"},{key:"SHOP-2",title:long},{key:"SHOP-3",title:"영수증 내려받기"}]);
    const hub = await github(token), lab = await gitlab(token);
    hub.issues.push({number:7,title:"검색이 느림",repository:"team/app"});
    lab.issues.push({iid:4,id:104,title:"쿠폰 기간 오류",state:"opened",references:{full:"group/sub/app#4"},web_url:"https://gitlab.example.com/group/sub/app/-/issues/4"});
    // What is pushed to GitLab arrives in a folder.
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}}), remote = join(t.home,"remote.git"), address = lab.url + "/group/sub/app.git";
    mkdirSync(remote);
    t.git(remote,"init","-q","--bare","-b","main");
    t.git(t.home,"config","--global",`url.${remote.replaceAll("\\","/")}.pushInsteadOf`,address);
    t.git(project,"remote","add","origin",address);
    t.git(project,"push","-q","origin","main");
    t.settleClaude(project);
    const copies = () => t.git(project,"worktree","list").split("\n").length - 1;

    // Lists of issues are switched off for users so far.
    const server = await t.step("ccc agent serve shows an address",() => t.serve(project,{env:{CCC_AUTOMATION:"1"}}));
    const {open} = await t.browser(), page = await open(server.url), box = page.locator("dialog[open]").last(), log = page.getByRole("log",{name:"대화"});
    const part = page.locator(".tile[data-part=issues]"), list = page.locator('.tile[data-part^="widget:issues"]'), row = key => list.locator(`.ui-row:has([data-issue="${key}"])`);
    const panel = page.locator(".ccc-integrations section:not([hidden])"), item = text => panel.locator(".ig-item").filter({hasText:text}).first();
    const press = (where, name) => where.getByRole("button",{name,exact:true}).first().click();
    const home = () => page.getByText("홈",{exact:true}).first().click(), tab = name => page.getByRole("tab",{name,exact:true}).click();
    const start = key => row(key).getByRole("button",{name:"개발 시작"});
    async function settings(section) {
        await page.getByText("계정 및 설정").first().click();
        const entry = page.locator(`.sections [data-section="${section}"]`);
        await entry.waitFor({state:"attached"});
        if (!await entry.isVisible()) await page.locator(".sections summary").click();
        await entry.click();
    }
    async function refresh() {
        await list.getByRole("button",{name:"목록 메뉴"}).click();
        await page.getByRole("menuitem",{name:"새로 읽기"}).click();
    }
    async function fill(entries) { for (const [name,value] of Object.entries(entries)) await panel.getByLabel(new RegExp("^" + name)).fill(value); await press(panel,"저장"); }
    async function correct(name, entries) { await press(item(name),"수정"); await fill(entries); await panel.getByLabel(/^주소/).waitFor({state:"detached"}); }
    async function works(name) { await press(item(name),"연결 확인"); await page.getByText(name + ": Me 계정으로 연결했습니다.").or(page.getByText(name + ": me 계정으로 연결했습니다.")).first().waitFor(); }

    await t.step("new sessions run on this computer",async () => {
        await settings("environments");
        await pickFrom(page.locator('[data-key="own-environment"]'),"local");
        await page.getByText("컨테이너 없이 내 계정 권한으로").waitFor();
    });
    await t.step("without a connection a list leads to the settings",async () => {
        await home();
        await press(part,"목록 만들기");
        await box.getByText("먼저 연결해야").waitFor();
        await press(box,"연동 설정 열기");
        await panel.getByRole("button",{name:"연결 추가"}).waitFor();
    });
    await t.step("a wrong address is named at its field, and one that nobody answers says so",async () => {
        await press(panel,"연결 추가");
        await pickFrom(panel.getByLabel(/^서비스/),"jira-server");
        await fill({이름:"회사 Jira",주소:"jira.example.com",토큰:wrong});
        await panel.getByText("https://로 시작하는 주소를 입력하세요.").waitFor();
        await t.picture(page,"address");
        await fill({주소:"http://127.0.0.1:9"});
        await press(item("회사 Jira"),"연결 확인");
        await item("회사 Jira").getByText("회사 Jira에 연결할 수 없습니다. 연결의 주소와 네트워크를 확인하세요.").waitFor();
        await t.picture(page,"nobody");
    });
    await t.step("a wrong token is refused in plain words, and the right one works",async () => {
        await correct("회사 Jira",{주소:tracker.url,토큰:wrong});
        await press(item("회사 Jira"),"연결 확인");
        await item("회사 Jira").getByText("회사 Jira의 토큰이 거부되었습니다. 토큰을 확인하세요.").waitFor();
        await t.picture(page,"token");
        await correct("회사 Jira",{토큰:token});
        await works("회사 Jira");
    });
    await t.step("GitHub and GitLab are connected",async () => {
        for (const [kind,name,url] of [["github","GitHub",hub.url],["gitlab","GitLab",lab.url]]) {
            await press(panel,"연결 추가");
            await pickFrom(panel.getByLabel(/^서비스/),kind);
            await fill({이름:name,주소:url,토큰:token});
            await item(name).waitFor();
            await works(name);
        }
        await t.picture(page,"connected");
    });
    await t.step("a list of the own issues, after the project is allowed",async () => {
        await home();
        await press(part,"목록 만들기");
        await box.getByLabel("보여 줄 이슈").waitFor();
        await press(box,"만들기");
        await box.getByText("자동화를 허용할까요?").waitFor();
        await press(box,"허용하고 계속");
        for (const key of ["SHOP-1","SHOP-2","SHOP-3"]) await start(key).waitFor();
        await t.picture(page,"list");
    });
    await t.step("two presses start one session, and it knows the issue",async () => {
        await start("SHOP-1").dblclick();
        await row("SHOP-1").getByText("진행 중").waitFor();
        await until(() => t.said.claude.length,"Claude gets its first message");
        await row("SHOP-1").locator(".ui-row-main").click();
        await log.getByText("이슈 SHOP-1의 개발을 맡아 주세요.").waitFor();
        await log.getByText(/^답: /).waitFor();
        await t.picture(page,"session");
        assert.equal(t.said.claude.length,1);
        assert.ok(t.said.claude[0].text.includes("로그인 버튼이 눌리지 않음") && t.said.claude[0].text.includes(tracker.url + "/browse/SHOP-1"));
        assert.equal(copies(),1);
    });
    await t.step("an issue with a session leads to it and starts nothing new",async () => {
        const at = page.url();
        await home();
        assert.equal(await row("SHOP-1").getByRole("button",{name:"개발 시작"}).count(),0);
        await page.reload();
        await row("SHOP-1").locator(".ui-row-main").click();
        await log.getByText("이슈 SHOP-1의 개발을 맡아 주세요.").waitFor();
        assert.equal(page.url(),at);
        assert.equal(copies(),1);
    });
    await t.step("a slow service: the button shows it, another press starts nothing twice, and it begins in the end",async () => {
        await home();
        tracker.faults.push({match:"/issue/SHOP-2",delay:8000});
        await start("SHOP-2").click();
        await row("SHOP-2").locator("button[aria-busy=true]").waitFor({timeout:1000});
        await row("SHOP-2").locator("button[aria-busy=true]").click({force:true});
        await t.picture(page,"slow");
        await row("SHOP-2").getByText("진행 중").waitFor();
        await until(() => t.said.claude.length === 2,"the second session");
        assert.equal(copies(),2);
    });
    await t.step("a token that is not valid any more: the list stays and leads to the settings",async () => {
        tracker.stranger = "silent";
        await refresh();
        await list.getByText("회사 Jira의 토큰이 거부되었습니다. 토큰을 확인하세요.").waitFor();
        await start("SHOP-3").waitFor();
        await t.picture(page,"expired");
        await press(list,"연동 설정 열기");
        await tab("연결");
        tracker.stranger = undefined;
        await correct("회사 Jira",{토큰:token});
        await home();
        await list.getByText("토큰이 거부되었습니다").waitFor({state:"detached"});
    });
    await t.step("a service that is away: nothing starts, and the next press works when it is back",async () => {
        const {port} = tracker.server.address();
        const closed = new Promise(done => tracker.server.close(done));
        tracker.server.closeAllConnections();
        await closed;
        await start("SHOP-3").click();
        await page.getByText("회사 Jira에 연결할 수 없습니다.").first().waitFor();
        await t.picture(page,"away");
        assert.equal(copies(),2);
        await new Promise(done => tracker.server.listen(port,"127.0.0.1",done));
        await start("SHOP-3").click();
        await row("SHOP-3").getByText("진행 중").waitFor();
        await until(() => t.said.claude.length === 3,"the third session");
        assert.equal(copies(),3);
    });
    await t.step("an issue of GitLab is led to the project by a mapping",async () => {
        await settings("integrations");
        await tab("솔루션 매핑");
        await press(panel,"GitLab 따로 정하기");
        await panel.getByLabel("GitLab 솔루션 필드").fill("repository");
        await panel.getByLabel(/^시작 명령/).first().fill("{{issue.key}} 개발을 시작해 줘");
        await press(panel,"솔루션 추가");
        const card = page.locator(".ccc-integrations section:not([hidden]) > .ig-card").last();
        await card.getByLabel("솔루션",{exact:true}).fill("가게");
        await card.getByLabel(/ 값/).first().fill("group/sub/app");
        await pickFrom(card.getByLabel(/^프로젝트/),{label:"가게 shop"});
        await press(card,"저장소 추가");
        await pickFrom(card.getByLabel(/^저장소/),{label:"가게 shop"});
        await card.getByLabel("기준 브랜치",{exact:true}).fill("main");
        await press(panel,"매핑 저장");
        await page.getByText(/매핑을 저장했습니다/).waitFor();
        await tab("이슈");
        await pickFrom(panel.getByLabel("연결",{exact:true}),{label:"GitLab"});
        await press(panel,"조회");
        await item("쿠폰").getByText("열림").waitFor();
        await item("쿠폰").getByRole("button",{name:"시작",exact:true}).dblclick();
        await log.getByText("group/sub/app#4 개발을 시작해 줘",{exact:true}).waitFor();
        await t.picture(page,"gitlab-session");
        assert.equal(copies(),4);
    });
    await t.step("its work becomes one merge request, also when the answer comes late",async () => {
        const folder = t.git(project,"worktree","list","--porcelain").split("\n").filter(l => l.startsWith("worktree ")).map(l => l.slice(9)).find(f => f.includes("app-4"));
        writeFileSync(join(folder,"쿠폰.txt"),"끝나는 날까지\n");
        t.git(folder,"add","-A");
        t.git(folder,"commit","-qm","쿠폰 기간 고침");
        t.git(folder,"push","-q","origin","HEAD");
        await settings("integrations");
        await press(item("쿠폰"),"병합 요청");
        await item("쿠폰").getByText(/새로 만들기 \(/).click();
        assert.equal(await item("쿠폰").getByLabel("대상 브랜치").inputValue(),"main");
        await t.picture(page,"merge-form");
        lab.faults.push({match:"POST /api/v4/projects",delay:3000});
        await item("쿠폰").getByRole("button",{name:"MR 만들기"}).dblclick();
        await item("쿠폰").getByText("MR !1").waitFor();
        await t.picture(page,"merged");
        assert.deepEqual(lab.merges.map(m => [m.state,m.target,m.title]),[["opened","main","group/sub/app#4 쿠폰 기간 오류"]]);
        assert.equal(t.git(remote,"show",lab.merges[0].source + ":쿠폰.txt"),"끝나는 날까지");
    });
    await t.step("an issue that 홈 works on is not started again from the settings, but leads to its session",async () => {
        await pickFrom(panel.getByLabel("연결",{exact:true}),{label:"회사 Jira"});
        await press(panel,"조회");
        const known = item("로그인 버튼이 눌리지 않음");
        await known.getByText("홈에서 시작한 작업이 진행 중입니다.").waitFor();
        assert.equal(await known.getByRole("button",{name:"시작",exact:true}).count(),0);
        await t.picture(page,"known");
        await press(known,"세션 열기");
        await log.getByText("이슈 SHOP-1의 개발을 맡아 주세요.").waitFor();
        assert.equal(copies(),4);
    });
    await t.step("no token is in the terminal, and the server ends with Ctrl+C",async () => {
        assert.ok(![token,wrong].some(secret => server.terminal.raw().includes(secret)));
        await server.stop();
    });
    for (const service of [tracker,hub,lab]) service.close();
});
