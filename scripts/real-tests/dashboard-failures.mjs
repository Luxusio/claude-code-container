// What goes wrong around the dashboard, graph and inbox: crashes, conflicts, slow answers and hostile files.
// Real server, terminals, Git and Chromium in a temporary HOME. The page shell and the agent CLI are stand-ins.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/dashboard-failures.mjs   (after a build)
import { pickFrom } from "./pick.cjs";
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { alive, api, browse, end, env, finish, home, ownerPid, pass, serve, until } from "./dashboard-support.mjs";

const folder = join(home,"app"), git = (...args) => execFileSync("git",["-c","user.name=T","-c","user.email=t@example.org",...args],{cwd:folder,env,stdio:"pipe"}).toString();
const client = randomUUID();
let project, failure;
const start = more => api("sessionStart",{project,environment:"local",client,requestId:randomUUID(),cols:80,rows:24,runtime:"claude",...more});
/** Types into a session of the stand-in CLI and waits for its answer. */
async function terminal(more) {
    const session = await start(more);
    let cursor = 0, output = "";
    const read = wanted => until(async () => { const p = await api("sessionRead",{project,id:session.id,client,after:cursor,wait:200}); cursor = p.cursor; output += p.data; return output.includes(wanted); },wanted);
    await read("READY"); await api("sessionClaim",{project,id:session.id,client});
    return {id:session.id,read,type:line => api("sessionInput",{project,id:session.id,client,data:line + "\r"}),stop:() => api("sessionStop",{project,id:session.id,client})};
}
const notices = async () => (await api("inboxList")).notices;
const widgets = (n, rect = i => [i % 12,Math.floor(i / 12),1,1]) => Array.from({length:n},(_,i) => ({id:"w" + i,type:"acme.board",rect:rect(i),settings:{note:"설정 ".repeat(8) + i}}));
try {
    await serve();
    ({projects:[{id:project}]} = await api("projectList"));
    const {page,problems,open,shot,by,more} = await browse();

    // --- a question exists as soon as the agent hears "sent", however the server ends
    const agent = await terminal();
    for (const signal of ["SIGKILL","SIGTERM"]) {
        await agent.type("ask " + signal + "?"); await agent.read("ASKED");
        await end(signal); await serve();
        await until(async () => (await notices()).some(n => n.text === signal + "?" && n.answerable),"question after " + signal);
        await api("sessionClaim",{project,id:agent.id,client});
        await delay(300);
    }
    pass("a question survives a server that is killed or stopped right after it");

    // --- crashed, stopped and failed sessions
    const crash = await terminal(), stopped = await terminal();
    await stopped.stop();
    await crash.type("crash");
    const told = await until(async () => (await notices()).find(n => n.session === crash.id),"crash notice");
    assert.equal(told.kind,"failed"); assert.match(told.title,/오류로 종료됨 \(코드 3\)/);
    await agent.type("delegate"); await agent.read("SPAWNED");
    const job = await until(async () => (await notices()).find(n => n.kind === "failed" && ![crash.id,stopped.id].includes(n.session)),"failed job");
    const child = await terminal({parent:agent.id});
    await agent.type("tell " + child.id); await agent.read("TOLD");
    assert.equal((await notices()).some(n => n.session === stopped.id),false);
    await open("graph",{project});
    await page.getByLabel("끝난 세션 표시").check();
    const label = id => page.locator('.node[data-id="' + id + '"]').getAttribute("aria-label");
    await page.waitForSelector('.node[data-id="' + job.session + '"]');
    assert.match(await label(crash.id),/오류로 종료됨/);
    assert.match(await label(job.session),/실패 · 보조 1개 종료/);
    assert.equal(await page.locator(".edge.talks:not(.silent)").count(),1);
    await page.locator('.node[data-id="' + child.id + '"]').click(); await page.getByText("메시지를 주고받은 세션").waitFor();
    await shot("graph-failures");
    await open("dashboard",{project}); await page.locator('.dash-widget[data-id="recent"]').getByText(/오류로 종료됨/).waitFor();
    await page.locator('.dash-widget[data-id="recent"]').getByText(/^실패/).waitFor();
    pass("a crash, a failed job and a message look the same in Graph, widget and Inbox, and stopping is no failure");

    // --- a conflict of another Git program
    writeFileSync(join(folder,"f"),"base\n"); git("add","-A"); git("commit","-qm","base"); const main = git("branch","--show-current").trim();
    git("switch","-qc","side"); writeFileSync(join(folder,"f"),"side\n"); git("commit","-qam","side"); git("switch","-q",main); writeFileSync(join(folder,"f"),"main\n"); git("commit","-qam","main");
    assert.throws(() => git("merge","side"));
    await open("inbox",{project});
    await page.getByText("app: 병합 중 충돌이 생겼습니다").waitFor({timeout:25000});
    await shot("inbox-conflict");
    await by("변경 열기").click();
    const opened = await page.evaluate(() => window.opened.at(-1)); assert.deepEqual([opened[1],opened[2].project],["git",project]); assert.ok(opened[2].checkout);
    git("merge","--abort");
    await until(async () => (await notices()).find(n => n.kind === "conflict").state === "closed","conflict closed",25000);
    pass("a merge that stops at a conflict is told and taken back");

    // --- the saved preference decides how the inbox starts
    const settings = await api("settingsRead"); await api("settingsApply",{general:{change:{inbox:{...settings.inbox,showRead:true}},expected:settings},documents:[]});
    await open("inbox",{project}); await page.waitForFunction(() => document.querySelector(".ui-select").value === "all");
    pass("the preference for read notices is used");

    // --- everything died with the computer
    await end("SIGKILL"); const owner = ownerPid(); process.kill(owner,"SIGKILL"); await until(() => !alive(owner),"owner gone");
    await serve();
    const lost = async () => (await notices()).filter(n => n.session === child.id && n.kind === "unknown").length;
    await until(lost,"lost session"); assert.equal(await lost(),1);
    await end("SIGTERM"); await serve(); await delay(500); assert.equal(await lost(),1);
    pass("sessions lost while no server ran are told once");

    // --- name of a dashboard: one click, and typing survives an unrelated event
    await open("dashboard",{project}); await page.waitForSelector(".dash-grid"); await by("편집").click();
    const name = page.getByLabel("이름",{exact:true}); await name.click(); await page.keyboard.press("End"); await page.keyboard.type(" 하나");
    await api("dashboardSelect",{kind:"layout",id:"default"}); await delay(400);
    await page.keyboard.type("둘");
    assert.equal(await name.inputValue(),"기본 대시보드 하나둘");
    const save = await by("변경 검토").boundingBox(); await page.mouse.move(save.x + 10,save.y + 10); await page.mouse.down(); await delay(60); await page.mouse.up();
    await page.getByRole("dialog").getByText("title",{exact:true}).waitFor({timeout:2000});
    await by("계속 편집").click(); await by("실행 취소").click(); assert.equal(await name.inputValue(),"기본 대시보드");
    await by("다시 실행").click(); assert.equal(await name.inputValue(),"기본 대시보드 하나둘");

    // --- changes made while a save is on its way
    await page.route("**/api",async route => { if (route.request().postData()?.includes('"dashboardSave"')) await delay(1500); await route.continue(); });
    await by("변경 검토").click(); await by("저장").click(); await by("저장하는 중…").waitFor();
    await page.locator('.dash-widget[data-id="changes"]').focus(); await page.keyboard.press("Shift+ArrowDown");
    await page.waitForFunction(() => window.said.some(s => s[0].includes("아직 저장하지 않았습니다")));
    const saved = async () => (await api("dashboardList",{kind:"dashboard"})).items.find(i => i.id === "default").doc;
    assert.deepEqual([(await saved()).title,(await saved()).widgets.at(-1).rect],["기본 대시보드 하나둘",[0,9,12,3]]);
    assert.equal(await page.locator(".dash-edit").count(),1);
    await by("변경 검토").click(); await by("저장").click();
    await page.waitForFunction(() => !document.querySelector(".dash-edit") && document.querySelector(".dash-grid"));
    assert.deepEqual((await saved()).widgets.at(-1).rect,[0,9,12,4]);
    await page.unroute("**/api");
    // The event of the save starts a slow reading. What can be edited next is the saved version, not the one before.
    await by("편집").click(); await name.fill("기본 대시보드 셋");
    await page.route("**/api",async route => { if (route.request().postData()?.includes('"dashboardList"')) await delay(1500); await route.continue(); });
    await by("변경 검토").click(); await by("저장").click(); await by("편집").click();
    assert.equal(await name.inputValue(),"기본 대시보드 셋");
    await by("편집 끝내기").click(); await page.waitForFunction(() => !document.querySelector(".dash-edit") && document.querySelector(".dash-grid"));
    await page.unroute("**/api");
    // The same after an import and a removal: nobody can open what was there before.
    const hold = async () => { let open; const gate = new Promise(done => { open = done; }); await page.route("**/api",async route => { if (route.request().postData()?.includes('"dashboardList"')) await gate; await route.continue(); }); return async () => { open(); await by("편집").click(); }; };
    const imported = JSON.stringify({version:2,dashboards:[{schemaVersion:1,id:"default",title:"가져온 것",columns:12,widgets:[]}]});
    const chosen = page.waitForEvent("filechooser"); await more("가져오기"); await (await chosen).setFiles({name:"x.json",mimeType:"application/json",buffer:Buffer.from(imported)});
    await pickFrom(page.getByLabel(/가져오기 방법/),"use"); const show = await hold(); await by("적용").click(); await page.getByRole("dialog").waitFor({state:"detached"}); await delay(200);
    assert.equal(await by("편집").isEnabled(),false,"nothing old to edit after an import"); await show(); assert.equal(await name.inputValue(),"가져온 것"); await by("편집 끝내기").click(); await page.unroute("**/api");
    await more("복제"); await name.fill("지울 것"); await by("변경 검토").click(); await by("저장").click(); await page.waitForFunction(() => document.querySelector(".dash-grid:not(.dash-edit)")); 
    const rest = await hold(); await more("삭제"); await until(async () => (await api("dashboardList",{kind:"dashboard"})).items.length === 1,"removed"); await delay(200); assert.equal(await by("편집").isEnabled(),false,"nothing old to edit after a removal");
    await rest(); assert.equal(await name.inputValue(),"가져온 것"); await by("편집 끝내기").click(); await page.unroute("**/api");
    // Between the dashboard and the arrangement: until the other list is there, nobody can edit the one before as if it were the other kind.
    const arrange = await hold();
    await by("화면 배치").click();
    await delay(200);
    for (const action of ["편집","코드"]) assert.equal(await by(action).isEnabled(),false,action + " of the dashboard while the arrangement is read");
    await arrange();
    await page.waitForSelector(".dash-scheme");
    await by("편집 끝내기").click();
    await page.unroute("**/api");
    await by("대시보드").click();
    // It has no widgets, so its grid has no height.
    await page.waitForSelector(".dash-grid",{state:"attached"});
    pass("typing, the first click and edits during a save are kept, and an import, a removal or a change to the arrangement leaves nothing old to edit");

    // --- the real automation feature behind a button and a list
    const rule = await api("automationCreate",{requestId:randomUUID(),name:"검토 시작",draft:{trigger:{type:"manual",settings:{}},steps:[{id:"note",type:"transform",input:{a:1}}],limit:1}});
    await api("automationActivate",{rule:rule.id,revision:rule.revision});
    const act = {schemaVersion:1,id:"act",columns:12,widgets:[{id:"go",type:"ccc.action",rect:[0,0,4,2]},{id:"runs",type:"ccc.automationRuns",rect:[0,2,8,3]}]};
    await api("dashboardSave",{kind:"dashboard",id:"act",base:0,doc:act}); await api("dashboardSelect",{kind:"dashboard",id:"act"});
    await open("dashboard",{project}); await page.getByText("실행한 기록이 없습니다.").waitFor(); await by("편집").click();
    await page.locator('.dash-widget[data-id="go"]').getByRole("button",{name:"설정"}).click();
    await pickFrom(page.getByLabel("실행할 자동화"),{label:"검토 시작"}); await by("적용").click(); await by("변경 검토").click(); await by("저장").click();
    await by("검토 시작").click(); await page.locator('.dash-widget[data-id="runs"]').getByText(/^완료/).waitFor();
    await shot("automation-widgets");
    pass("the action button and the run list work with the real automation feature");

    // --- a large export comes back, a hostile file does not hurt
    for (let i = 0; i < 14; i++) await api("dashboardSave",{kind:"dashboard",id:"big-" + i,base:0,doc:{schemaVersion:1,id:"big-" + i,columns:12,widgets:widgets(60)}});
    await open("settings");
    const download = page.waitForEvent("download"); await by("파일로 내보내기").click();
    const file = readFileSync(await (await download).path());
    assert.ok(file.length > 131072,"export of " + file.length + " bytes");
    const content = JSON.parse(file);
    content.dashboards.push({...content.dashboards.find(d => d.id === "act"),id:"team",title:"팀 화면"});
    content.layouts.push({schemaVersion:1,id:"wide",title:"넓은 배치",root:{split:"row",children:[{tabs:["session"]},{tabs:["git","acme/x"]}]}});
    const choose = async buffer => { const chooser = page.waitForEvent("filechooser"); await by("파일 가져오기").click(); await (await chooser).setFiles({name:"x.json",mimeType:"application/json",buffer}); };
    await choose(Buffer.from(JSON.stringify(content,null,2)));
    const box = page.getByRole("dialog"); await box.getByText("가져올 내용 확인").waitFor();
    await box.getByText(/실행 버튼 · 실행할 자동화: 검토 시작/).waitFor(); await box.getByText("패널: 변경").waitFor(); await box.getByText("패널: acme/x (이 컴퓨터에 없음)").waitFor();
    await box.locator("details summary").last().click(); await box.locator(".dash-scheme").last().waitFor();
    await shot("import-new");
    await by("적용").click(); await page.waitForFunction(() => window.said.some(s => s[0].startsWith("설정을 적용했습니다.") && s[0].includes("고르세요"))); // the file names no arrangement that was in use
    assert.ok((await api("dashboardList",{kind:"dashboard"})).items.some(i => i.id === "team")); assert.ok((await api("dashboardList",{kind:"layout"})).items.some(i => i.id === "wide"));
    const hostile = {version:2,dashboards:[{schemaVersion:1,id:"evil",columns:1,widgets:Array.from({length:120000},(_,i) => ({id:"w" + i,type:"t",rect:[0,0,1,1]}))}]}, before = Date.now();
    const answer = await api("settingsReview",{file:hostile});
    assert.deepEqual(answer.documents[0].problems.map(p => p.level),["error"]); assert.ok(Date.now() - before < 3000);
    await choose(Buffer.from(JSON.stringify(hostile))); await box.getByText(/설정이 너무 큽니다/).waitFor(); for (const list of await box.locator(".ui-select").all()) assert.ok(!(await list.evaluate(e => e.offered.map(o => o.value))).includes("use")); await by("취소").click();
    await choose(Buffer.from('{"version":2,"dashboards":[{"n":12345678901234567890}]}')); await page.waitForFunction(() => window.said.at(-1)[0].includes("숫자"));
    console.log("export of " + file.length + " bytes imported, " + JSON.stringify(hostile).length + " hostile characters answered in " + (Date.now() - before) + " ms");
    pass("a large export is imported again, new content is listed, a hostile file gets a short answer");
    assert.deepEqual(problems,[]);
} catch (error) { failure = error; throw error; }
finally { await finish(failure); }
