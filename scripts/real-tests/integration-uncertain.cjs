// The question about a merge request without an answer, in the real page of a built server in a temporary HOME: after a corrected address,
// also one in the settings of an extension, and after another run went on with new work or sent the request again. Stand-ins: two GitHub servers, and two files behind an extension. Env: PW (playwright-core), BIN (Chromium), SHOTS (folder for pictures).
const assert = require("node:assert/strict");
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox } = require("./web-support.cjs");

sandbox(async t => {
    const {github} = await import("./integration-standins.mjs"), token = "tok-" + crypto.randomUUID(), one = await github(token), two = await github(token);
    try {
        const server = await t.serve(t.folder("app")), {api} = server, project = (await api("projectList")).projects[0].id;
        const {id:connection} = await api("integrationConnectionSave",{kind:"github",name:"GitHub",baseUrl:one.url});
        await api("integrationTokenSet",{id:connection,token,baseUrl:one.url});
        const start = async (name, source, at = connection) => {
            const {id,revision} = await api("automationCreate",{requestId:crypto.randomUUID(),name,project,draft:{trigger:{type:"manual",settings:{}},limit:3,
                steps:[{id:"merge",type:"merge-request.create",input:{repository:"team/app",source,target:"develop",title:"t",connection:at}}]}});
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
        await page.evaluate(() => { location.hash = "#v/automation"; });
        await open("옮긴 서버");
        const asked = (await moved()).wait.id;
        await recheck();
        await t.until(async () => { const r = await moved(); return r.status === "unconfirmed" && r.wait.id !== asked; },"the same question again",20000);
        await main.getByRole("button",{name:"다시 확인",exact:true}).waitFor();
        await shot("asked");
        two.merges.push(pull(7,"open","feature/1"));
        await recheck();
        assert.equal(made(await reaches(moved,"done")).id,"7");
        await page.locator(".auto-bar .ui-badge[data-state=done]").waitFor();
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
        await page.locator(".auto-bar .ui-badge[data-state=done]").waitFor();
        await shot("found");

        const place = name => join(t.home,name + ".json"), read = name => JSON.parse(readFileSync(place(name),"utf8")), write = (name, value) => writeFileSync(place(name),JSON.stringify(value));
        const older = {id:"5",state:"merged",source:"feature/3",target:"develop"}, forge = t.folder("forge");
        write("old",{sent:0,lose:true,merges:[]});
        write("new",{sent:0,lose:true,merges:[older]});
        writeFileSync(join(forge,"ccc-extension.json"),JSON.stringify({manifest:1,id:"test.forge",name:"Forge",version:"1.0.0",sdk:"1.0",main:"main.mjs",capabilities:["repositoryProviders","settings"],permissions:[]}));
        writeFileSync(join(forge,"main.mjs"),`import { readFileSync, writeFileSync } from "node:fs";
            const settings = [{key:"address",title:"주소",type:"text"}], file = s => ${JSON.stringify(t.home)} + new URL(s.address).pathname + ".json", read = s => JSON.parse(readFileSync(file(s),"utf8"));
            export function activate(context) {
                context.register("settings",settings[0]);
                context.register("repositoryProviders",{id:"work",title:"Forge",settings,search:async () => [],
                    findMergeRequest:async (s,repository,source) => read(s).merges.filter(m => m.source === source).at(-1),
                    createMergeRequest:async (s,{source,target}) => { const now = read(s), made = {id:"n" + ++now.sent,state:"open",source,target}; if (!now.lose) now.merges.push(made); writeFileSync(file(s),JSON.stringify(now)); if (now.lose) throw new TypeError("fetch failed"); return made; }});
            }`);
        const {extensions:[{waiting}]} = await api("extensionConnect",{path:forge});
        await api("extensionApprove",{extension:"test.forge",revision:waiting.revision,permissions:waiting.permissions});
        await api("extensionSettings",{extension:"test.forge",values:{address:"https://forge.example/old"},secrets:{}});
        const {id:added} = await api("integrationConnectionSave",{kind:"test.forge/work",name:"Forge",settings:{}});
        /** Presses the button of the open question and gives the state after it. */
        const press = async (run, label) => {
            const before = (await run()).wait.id;
            await main.getByRole("button",{name:label,exact:true}).click();
            return (await t.until(async () => { const r = await run(); return (r.status === "done" || r.status === "unconfirmed" && r.wait.id !== before) && r; },label,20000)).status;
        }, repeat = "실행 안 됨. 다시 실행";
        const third = await start("확장 하나","feature/3",added);
        await reaches(third,"unconfirmed");
        const fourth = await start("확장 둘","feature/3",added);
        await reaches(fourth,"unconfirmed");
        await page.locator("#settings").click();
        await page.locator('[data-section="extensions"]').click();
        await page.locator('input[name="test.forge/address"]').fill("https://forge.example/new");
        await page.getByRole("button",{name:"설정 저장",exact:true}).click();
        await page.getByText("설정을 저장했습니다.").first().waitFor();
        await page.evaluate(() => { location.hash = "#v/automation"; });
        await open("확장 하나");
        // The merged one at the corrected address is older than this work.
        assert.equal(await press(third,"다시 확인"),"unconfirmed");
        assert.equal(await press(third,repeat),"unconfirmed");
        assert.deepEqual([read("old").sent,read("new").sent],[1,1]);
        await open("확장 둘");
        assert.equal(await press(fourth,repeat),"unconfirmed");
        assert.equal(read("new").sent,1);
        await main.getByText("다른 실행이나 화면에서 먼저 보냈고").first().waitFor();
        await shot("extension");
        write("new",{...read("new"),merges:[older,{id:"9",state:"open",source:"feature/3",target:"develop"}]});
        assert.equal(await press(fourth,"다시 확인"),"done");
        await open("확장 하나");
        assert.equal(await press(third,"다시 확인"),"done");
        assert.deepEqual([made(await third()).id,made(await fourth()).id,read("new").sent],["9","9",1]);
        console.log("PASS the question about an uncertain merge request in the page");
    } finally { one.close(); two.close(); }
});
