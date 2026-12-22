// The integrations panel in the real page: each state in both themes, 1440 and 390 px wide. Measures contrast, smallest text and
// target, and that nothing is wider than the page. The answers about integrations are replaced, everything else is real.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/integration-look.cjs [picture folder]
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { mkdirSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox, small } = require("./web-support.cjs");
const { faint } = require("./theme-look.cjs");

const pictures = process.argv[2], jira = randomUUID(), forge = randomUUID(), rule = randomUUID(), project = randomUUID();
const forgeKind = "test.forge/work", now = Date.now();
const long = "로그인 화면에서 비밀번호를 여러 번 틀린 뒤 계정 잠금 안내가 두 번 나타나고 메일이 오지 않는 문제 https://example.com/" + "a".repeat(120);
const settings = [{key:"host",title:"호스트",type:"text",address:true},{key:"token",title:"토큰",type:"secret",description:"읽기 권한이 필요합니다."},
    {key:"board",title:"보드",type:"choice",choices:["A","B"],default:"A"},{key:"closed",title:"닫힌 이슈 포함",type:"boolean"}];
const solution = {id:rule,name:"TMF",match:["TMF 5.*","TMF-LTS"],project,
    repositories:[{repository:"app",mode:"fork",bases:[{cycle:"정기",branch:"develop"},{branch:"hotfix"}]}]};
const mapping = {solutionField:"fixVersions",cycleField:"Release Cycle",runtime:"claude",profile:"default",environment:"local",prompt:"",solutions:[solution]};
const plan = {solution:rule,project,repositories:[{repository:"app",mode:"fork",base:"develop"}],runtime:"claude",profile:"default",environment:"local"};
const base = {connections:[],kinds:[],watches:[],limit:3,mapping:{...mapping,solutions:[]},revision:0,records:[]};
const own = {id:jira,kind:"jira-server",name:"Jira",baseUrl:"https://jira.example.com",token:true,tracks:true};
const added = {id:forge,kind:forgeKind,name:"Forge",baseUrl:"",place:'[["host","one.example"]]',settings:{host:"one.example"},token:true,saved:[],tracks:true};
const watch = {id:randomUUID(),connection:jira,query:"assignee = currentUser()",everySeconds:300,enabled:true,autoStart:true};
const states = [["limit",{state:"waiting",text:"동시에 개발할 수 있는 이슈가 모두 찼습니다."}],["mapping",{state:"waiting",text:"이 값에 연결된 솔루션이 없습니다: fixVersions \"QMS 2\"."}],
    ["copy",{state:"waiting",text:"매핑이 바뀌어 기존 작업과 다릅니다. 이어서 할지 새로 만들지 고르세요."}],["service",{state:"waiting",text:"Jira의 토큰이 거부되었습니다."}],
    [undefined,{state:"started",main:"running",session:randomUUID()}],[undefined,{state:"started",main:"ended",session:randomUUID()}],
    [undefined,{state:"failed",text:"브랜치를 만들지 못했습니다. ".repeat(4)}],["unconfirmed",{state:"starting",text:"세션이 열렸는지 확인하지 못했습니다."}]];
const many = Array.from({length:40},(_,i) => {
    const [reason,rest] = states[i % states.length];
    return {id:"r" + i,connection:jira,key:"AB-" + (i + 1),title:i % 5 ? "이슈 " + (i + 1) : long,origin:"auto",at:now - i,...(reason ? {reason} : {}),plan,
        checkouts:i % 3 ? [] : [{repository:"app",checkout:"gone",branch:"feature/AB-" + (i + 1),base:"develop"}],...rest};
});
const issues = many.slice(0,20).map(r => ({id:r.id,key:r.key,title:r.title,url:"https://jira.example.com/browse/" + r.key,status:"진행 중",
    fields:{fixVersions:["TMF 5.1"]},decision:{state:"ready",plan,explanation:["모든 값 → 기준 브랜치 develop"]}}));
const refused = {status:502,body:{code:"login",kind:"outside",message:"Jira의 토큰이 거부되었습니다. 토큰을 확인하세요."}};
/** Name, state of the server, tab, and what the user does there. */
const views = [
    ["none",base,"연결"],["none-issues",base,"이슈"],["none-mapping",base,"솔루션 매핑"],
    ["first",base,"연결",async p => { await p.getByRole("button",{name:"연결 추가"}).click(); }],
    ["first-refused",base,"연결",async p => {
        await p.getByRole("button",{name:"연결 추가"}).click();
        await p.getByLabel("주소").fill("https://bob:pw@jira.example.com");
        await p.getByRole("button",{name:"저장"}).click();
        await p.getByText("주소에 로그인 정보").waitFor();
    }],
    ["failing",{...base,connections:[own,{...own,id:randomUUID(),name:"GitLab",kind:"gitlab",token:false}],
        watches:[{...watch,status:{at:now,error:refused.body.message,nextAt:now + 60000}}]},"연결",async p => {
        await p.getByRole("button",{name:"연결 확인"}).first().click();
        await p.locator(".ui-notice:visible").waitFor();
    }],
    ["failing-watch",{...base,connections:[own],watches:[{...watch,status:{at:now,error:refused.body.message,nextAt:now + 60000}}]},"이슈"],
    ["extension",{...base,kinds:[{kind:forgeKind,title:"Forge",settings}],
        connections:[added,{...added,id:randomUUID(),name:long.slice(0,120),saved:["token"]}]},"연결",
        async p => { await p.getByRole("button",{name:"수정"}).first().click(); }],
    ["extension-off",{...base,connections:[{...added,token:false}]},"연결"],
    ["login",{...base,kinds:[{kind:forgeKind,title:"Forge",settings}],connections:[{...added,saved:["token"],login:["settings.host"]}]},"연결",
        async p => { await p.getByRole("button",{name:"수정"}).click(); }],
    ["login-refused",{...base,kinds:[{kind:forgeKind,title:"Forge",settings}],connections:[added,{...added,id:randomUUID(),name:"Forge 2",saved:["token"],
        login:["settings.host"],problem:"이 주소의 같은 이슈를 다른 연결에서 이미 시작했습니다. 그 연결을 사용하세요."}]},"연결",
        async p => { await p.getByText("이 연결은 삭제하세요").waitFor(); }],
    ["issues",{...base,connections:[own],watches:[{...watch,status:{at:now,count:20,complete:true}}],records:many,mapping},"이슈",
        async p => { await p.getByText("이슈 20").first().waitFor(); }],
    ["mapping",{...base,kinds:[{kind:forgeKind,title:"Forge",settings}],connections:[own,added],watches:[watch],mapping},"솔루션 매핑"],
];
sandbox(async t => {
    const server = await t.serve(t.folder("app")), {browser} = await t.browser(), found = [];
    for (const [width,height] of [[1440,900],[390,844]]) {
        const context = await browser.newContext({viewport:{width,height},colorScheme:"light"}), page = await t.page(context,server.url);
        let state = base;
        await page.route("**/api",async route => {
            const {action} = route.request().postDataJSON() ?? {};
            const answer = {integrationState:() => ({body:state}),integrationConnectionTest:() => refused,
                integrationIssues:() => state.records.length ? {body:{issues,complete:true}} : refused,
                integrationRepositories:() => ({body:{fork:true,repositories:[{id:"app",name:"app",checkouts:[]}]}})}[action]?.();
            return answer ? route.fulfill({status:answer.status ?? 200,contentType:"application/json",body:JSON.stringify(answer.body)}) : route.fallback();
        });
        for (const [name,next,tab,act] of views) {
            state = next;
            await page.goto("about:blank");
            await page.goto(server.url);
            await page.locator("#settings").evaluate(e => e.click());
            await page.locator('[data-section="integrations"]').click();
            const panel = page.locator(".ccc-integrations");
            await panel.getByRole("tab",{name:tab,exact:true}).click();
            await act?.(panel);
            assert.equal(await page.locator(".ui-notice.defect").count(),0,name + " draws without an error of the page");
            for (const theme of ["light","dark"]) {
                await page.emulateMedia({colorScheme:theme});
                await t.until(() => page.evaluate(v => document.documentElement.dataset.theme === v,theme),"theme " + theme);
                if (pictures) { mkdirSync(pictures,{recursive:true}); await page.screenshot({path:join(pictures,`${name}-${width}-${theme}.png`)}); }
            }
            const wide = await panel.evaluate(e => [e,...e.querySelectorAll("*")].filter(x => x.checkVisibility() && x.scrollWidth > x.clientWidth + 1
                && !["visible","clip"].includes(getComputedStyle(x).overflowX) && !x.matches("input,textarea,select,.ui-clip"))
                .map(x => "wide " + x.className));
            const out = await panel.evaluate(e => { const {right} = e.getBoundingClientRect(); return [...e.querySelectorAll("*")]
                .filter(x => x.checkVisibility() && x.getBoundingClientRect().right > right + 1).map(x => "outside " + x.tagName + "." + x.className); });
            for (const line of [...wide,...out,...await small(panel),...await faint(page)]) found.push(name + " " + width + ": " + line);
        }
        await context.close();
    }
    assert.deepEqual([...new Set(found)],[]);
    console.log("PASS the integrations panel in " + views.length + " states, two themes and two widths");
});
