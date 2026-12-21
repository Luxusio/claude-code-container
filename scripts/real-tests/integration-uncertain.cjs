// The question about a merge request without an answer, in the real page of a built server in a temporary HOME: after a corrected address,
// and after another run went on with new work. Stand-ins: two GitHub servers. Env: PW (playwright-core), BIN (Chromium), SHOTS (folder for pictures).
const assert = require("node:assert/strict");
const { join } = require("node:path");
const { sandbox } = require("./web-support.cjs");

sandbox(async t => {
    const {github} = await import("./integration-standins.mjs"), token = "tok-" + crypto.randomUUID(), one = await github(token), two = await github(token);
    try {
        const server = await t.serve(t.folder("app")), {api} = server, project = (await api("projectList")).projects[0].id;
        const {id:connection} = await api("integrationConnectionSave",{kind:"github",name:"GitHub",baseUrl:one.url});
        await api("integrationTokenSet",{id:connection,token,baseUrl:one.url});
        const start = async (name, source) => {
            const {id,revision} = await api("automationCreate",{requestId:crypto.randomUUID(),name,project,draft:{trigger:{type:"manual",settings:{}},limit:3,
                steps:[{id:"merge",type:"merge-request.create",input:{repository:"team/app",source,target:"develop",title:"t",connection}}]}});
            await api("automationActivate",{rule:id,revision});
            const {run} = await api("automationStart",{rule:id,requestId:crypto.randomUUID()});
            return () => api("automationRun",{run});
        };
        const reaches = (run, status) => t.until(async () => { const r = await run(); return r.status === status && r; },"run " + status,20000);
        const made = run => run.steps[0].activity.output;
        const pull = (number, state, source) => ({number,state,source,target:"develop"}), posts = hub => hub.requests.filter(r => r.method === "POST").length;

        one.faults.push({match:"POST",status:502});
        const moved = await start("옮긴 서버","feature/1");
        await reaches(moved,"unconfirmed");
        await api("integrationConnectionSave",{id:connection,kind:"github",name:"GitHub",baseUrl:two.url});
        await api("integrationTokenSet",{id:connection,token,baseUrl:two.url});
        two.merges.push(pull(3,"closed","feature/1"));

        const {browser} = await t.browser(), page = await t.page(await browser.newContext({viewport:{width:1280,height:860}}),server.url), main = page.locator(".auto-main");
        const shot = name => process.env.SHOTS ? page.screenshot({path:join(process.env.SHOTS,"uncertain-" + name + ".png")}) : undefined;
        const open = async name => {
            await page.locator(".auto-rule",{hasText:name}).click();
            await page.getByRole("tab",{name:"실행 기록",exact:true}).click();
            await page.locator(".auto-runs button").first().click();
        };
        const recheck = () => main.getByRole("button",{name:"다시 확인",exact:true}).click();
        await page.locator('[data-key="v:automation"]').click();
        await open("옮긴 서버");
        const asked = (await moved()).wait.id;
        await recheck();
        await t.until(async () => { const r = await moved(); return r.status === "unconfirmed" && r.wait.id !== asked; },"the same question again",20000);
        await main.getByRole("button",{name:"다시 확인",exact:true}).waitFor();
        await shot("asked");
        two.merges.push(pull(7,"open","feature/1"));
        await recheck();
        assert.equal(made(await reaches(moved,"done")).id,"7");
        await page.locator(".auto-bar .auto-state[data-state=done]").waitFor();
        assert.deepEqual([posts(one),posts(two)],[1,0]);

        two.faults.push({match:"POST",status:502});
        const first = await start("먼저 보냄","feature/2");
        await reaches(first,"unconfirmed");
        two.merges.push(pull(8,"closed","feature/2"));
        two.faults.push({match:"POST",status:422});
        const second = await start("나중에 시작","feature/2");
        await reaches(second,"failed");
        await open("먼저 보냄");
        await recheck();
        const {id,state} = made(await reaches(first,"done"));
        assert.deepEqual([id,state,posts(two)],["8","closed",2]);
        await page.locator(".auto-bar .auto-state[data-state=done]").waitFor();
        await shot("found");
        console.log("PASS the question about an uncertain merge request in the page");
    } finally { one.close(); two.close(); }
});
