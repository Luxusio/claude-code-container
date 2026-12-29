// Docker in the new-session dialog: what a new user is told without Docker, the way to the execution environments while
// no container runs, and an agent that joins a running container although the image of this CCC is not there.
// A stand-in answers for docker.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/web-docker.cjs
const { pickFrom, valueOf } = require("./pick.cjs");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox, center, staysOpen, choose, chosen, unfold, section } = require("./web-support.cjs");

sandbox(async t => {
    const one = t.folder("one"), two = t.folder("two");
    // Whoever chose Docker by name without having it is told the same.
    {
        const server = await t.serve(one,{CCC_RUNTIME:"docker"}), {browser} = await t.browser();
        const page = await t.page(await browser.newContext(),server.url);
        await t.newSession(page,"one");
        await page.locator("dialog .why").getByText("Docker가 설치되어 있지 않아 이 컴퓨터를 골랐습니다.").waitFor();
        await server.end("SIGTERM");
        await browser.close();
    }
    // A computer without Docker, and then with Docker switched off.
    {
        const server = await t.serve(one), {browser} = await t.browser();
        const page = await t.page(await browser.newContext({viewport:{width:1360,height:860}}),server.url), l = s => page.locator(s), box = l("dialog .container-state");
        const picture = async name => { if (process.env.SHOTS) await page.screenshot({path:join(process.env.SHOTS,name + ".png")}); };
        const [{id:project}] = (await server.api("projectList")).projects;
        const refused = runtime => server.api("sessionStart",{project,environment:"docker",runtime,profile:"default",client:randomUUID(),requestId:randomUUID(),cols:80,rows:24}).then(() => "started",error => error.code);
        await t.newSession(page,"one");
        // The first choice works: this computer, and one line that says why.
        await l("dialog .why").getByText("Docker가 설치되어 있지 않아 이 컴퓨터를 골랐습니다.").waitFor();
        assert.equal(await chosen(page,"environment"),"local");
        assert.equal(await l("dialog button[type=submit]").isEnabled(),true);
        await picture("dialog-instead");
        // Who wants Docker anyway sees what is missing, and cannot press a button that does nothing.
        await choose(page,{environment:"docker"});
        await box.getByText("Docker가 설치되어 있지 않습니다.").waitFor();
        await picture("dialog-no-docker");
        assert.equal(await l("dialog .ui-select[name=environment]").textContent(),"Docker 컨테이너 (지금 사용할 수 없음)");
        for (const runtime of ["shell","claude"]) assert.equal(await refused(runtime),"engine-missing");
        assert.equal(await l("dialog button[type=submit]").isDisabled(),true);
        assert.equal(await l("dialog button[type=submit]").getAttribute("aria-description"),"Docker 컨테이너를 사용할 수 없습니다.");
        t.program("docker",`const a=process.argv.slice(2);while(a.length>1&&a[0].startsWith("--"))a.splice(0,a[0].includes("=")?1:2);
if(a[0]==="--version")console.log("Docker version 27.0.0");
else if(a.join(" ").includes("context inspect"))console.log(JSON.stringify({Name:"default",Endpoints:{docker:{Host:"unix:///none"}}}));
else{console.error("Cannot connect to the Docker daemon at unix:///none. Is the docker daemon running?");process.exit(1)}`);
        await box.locator('[data-action="check"]').click();
        await box.getByText("Docker가 꺼져 있거나 응답하지 않습니다.").waitFor();
        for (const runtime of ["shell","claude"]) assert.equal(await refused(runtime),"engine-unavailable");
        assert.deepEqual((await server.api("sessionList",{project})).sessions,[]);
        // The other way works at once and needs one click.
        await choose(page,{runtime:"shell"});
        await box.locator('[data-action="local"]').click();
        assert.equal(await chosen(page,"environment"),"local");
        assert.equal(await box.isVisible(),false);
        await picture("dialog-local");
        await l("dialog button[type=submit]").click();
        await l(center + " .stage[data-owner=true]").waitFor();
        await server.end("SIGTERM");
        await browser.close();
        console.log("PASS without Docker the dialog says why, the start has a code of its own, and one click chooses this computer");
    }
    // Knows the container of `two` once container.json is there. Its image is from an old CCC, and nothing can be downloaded.
    t.program("docker",`const fs=require("node:fs"),a=process.argv.slice(2),home=process.env.HOME;
while(a.length>1&&a[0].startsWith("--"))a.splice(0,a[0].includes("=")?1:2);
const all=a.join(" ");fs.appendFileSync(home+"/docker.log",all+"\\n");
let c;try{c=JSON.parse(fs.readFileSync(home+"/container.json","utf8"))}catch{}
if(a[0]==="--version")console.log("Docker version 27.0.0");
else if(all.includes("context inspect"))console.log(JSON.stringify({Name:"default",Endpoints:{docker:{Host:"unix:///none"}}}));
else if(a[0]==="info")console.log(JSON.stringify({ServerVersion:"27.0.0"}));
else if(a[0]==="ps")console.log(c?c.Id:"");
else if(a[0]==="images")console.log("sha256:"+"1".repeat(64));
else if(a[0]==="inspect"&&all.includes("cli.version"))console.log("0.0.1");
else if(c&&all.startsWith("container inspect"))console.log(JSON.stringify([c]));
else if(a[0]==="inspect"&&c&&(a.includes(c.Id)||a.includes(c.Name)))console.log(all.includes("{{json .}}")?JSON.stringify(c):[c.Id,"true",c.Image].slice(0,all.split("|").length).join("|"));
else if(a[0]==="inspect"&&a[1]==="ccc")console.log("sha256:"+"1".repeat(64));
else if(a[0]==="exec"&&c)process.exit(0);
else{console.error("Error: No such object");process.exit(1)}`);
    t.folder(".ccc/profiles/work/claude");
    const server = await t.serve(one);
    await server.api("projectOpen",{path:two});
    const {projects} = await server.api("projectList"), project = projects.find(p => p.name === "two");
    const {browser} = await t.browser();
    const page = await t.page(await browser.newContext({viewport:{width:1360,height:860}}),server.url), l = (...how) => page.locator(...how);
    const dialog = async () => { await t.newSession(page,"two"); await choose(page,{runtime:"codex",environment:"docker"}); };
    /** A container that can be used needs no words of its own. It is said beside the place that was chosen. */
    const containerReady = () => l("dialog .ui-select[name=environment]",{hasText:"Docker 컨테이너 (바로 시작 가능)"}).waitFor({state:"attached"});
    const projectThere = () => l('.environments .ui-select[data-key="project"]').textContent();
    const shown = () => valueOf(l('.environments .ui-select[data-key="profile"]'));
    const answered = () => /^container inspect a{64}$/m.test(t.content("docker.log"));

    for (let round = 0; round < 2; round++) {
        await dialog();
        await l("dialog .container-state").getByText(/처음 한 번 컨테이너를 준비합니다/).waitFor();
        assert.equal(await l("dialog .ui-select[name=environment]").textContent(),"Docker 컨테이너 (준비 필요)");
        if (process.env.SHOTS && !round) await page.screenshot({path:join(process.env.SHOTS,"dialog-docker.png")});
        await l("dialog button[type=submit]").getByText("시작",{exact:true}).waitFor();
        await unfold(page);
        await l('dialog [data-action="environments"]').click();
        await l("dialog").waitFor({state:"detached"});
        await t.until(async () => await projectThere() === "two","the environments of the project",8000);
        // Another project chosen there by hand does not survive the next request.
        await pickFrom(l('.environments .ui-select[data-key="project"]'),{label:"one"});
        await t.until(async () => await projectThere() === "one","the own choice");
        if (!round) await section(page,"general");
    }
    // The container of the chosen profile, first in a panel that shows another one, then in a new page.
    for (const fresh of [false,true]) {
        if (fresh) { await section(page,"general"); await page.reload(); await l("footer .line[hidden]").waitFor({state:"attached"}); }
        await dialog();
        await unfold(page);
        await choose(page,{profile:"work"});
        await l("dialog button[type=submit]:not([aria-disabled=true])").getByText("시작",{exact:true}).waitFor();
        const asked = page.waitForRequest(r => { const body = r.method() === "POST" && r.url().endsWith("/api") && r.postDataJSON(); return body?.action === "environmentState"; });
        await l('dialog [data-action="environments"]').click();
        await l("dialog").waitFor({state:"detached"});
        assert.equal((await asked).postDataJSON().profile,"work");
        await t.until(async () => await projectThere() === "two" && await shown() === "work","the environments of the profile",8000);
        await l('.environments [data-key="prepare"]').waitFor();
    }
    // It stopped after it was looked at. The refused start looks again.
    let early = true;
    await page.route("**/api",route => route.request().postDataJSON()?.action === "environmentReady" && early ? (early = false,route.fulfill({json:{environment:"docker",profile:"default",ready:true}})) : route.continue());
    await dialog();
    await containerReady();
    assert.equal(await l("dialog .container-state button").count(),0);
    await l("dialog button[type=submit]").click();
    await l("dialog .ui-notice").getByText(/컨테이너가 실행 중이 아닙니다/).waitFor();
    await l("dialog button[type=submit]").getByText("시작",{exact:true}).waitFor();
    // Its next step leads to the environments of this project, not of the one that was chosen there last.
    await page.keyboard.press("Escape");
    await pickFrom(l('.environments .ui-select[data-key="project"]'),{label:"one"});
    await t.until(async () => await projectThere() === "one","the own choice");
    early = true;
    await dialog();
    await l("dialog button[type=submit]:not([aria-disabled=true])").click();
    await l("dialog .ui-notice").getByRole("button",{name:"실행 환경 열기"}).click();
    await t.until(async () => await projectThere() === "two","the environments of the refused start",8000);
    await l("dialog").waitFor({state:"detached"});
    await dialog();
    // Preparing happens here. The dialog follows it, also when it was closed meanwhile. Only the work itself is a stand-in.
    let operation = null;
    const wanted = [];
    let starts = 0;
    await page.unroute("**/api");
    await page.route("**/api",route => {
        const {action,requestId,...target} = route.request().postDataJSON() ?? {};
        if (action === "environmentPrepare") { wanted.push([requestId,target]); operation = {id:requestId,action:"prepare",state:"running",phase:"image",at:1}; return route.fulfill({json:{operation:requestId}}); }
        if (action === "sessionStart") { starts++; return route.fulfill({status:409,json:{code:"account-limit",message:"limit"}}); }
        if (action === "environmentOperation") return route.fulfill({json:{operation}});
        if (action === "environmentReady" && operation) return route.fulfill({json:{environment:"docker",profile:"default",...(operation.state === "done" ? {ready:true} : {ready:false,reason:operation.state === "running" ? "busy" : "none"})}});
        return route.continue();
    });
    const box = l("dialog .container-state");
    const prepare = () => l("dialog button[type=submit]:not([aria-disabled=true])").getByText("시작",{exact:true}).click();
    await prepare();
    await box.getByText(/컨테이너를 준비하는 중입니다\. 이미지 준비 중/).waitFor();
    if (process.env.SHOTS) await page.screenshot({path:join(process.env.SHOTS,"dialog-preparing.png")});
    // It says that the dialog can be closed, and that is true for its button and for Escape.
    await box.getByText(/이 창을 닫으면 준비만 계속하고 세션은 시작하지 않습니다/).waitFor();
    assert.equal(await l("dialog").getByRole("button",{name:"취소"}).getAttribute("aria-disabled"),null);
    await page.keyboard.press("Escape");
    await l("dialog").waitFor({state:"detached"});
    await dialog();
    await box.getByText(/컨테이너를 준비하는 중입니다\. 이미지 준비 중/).waitFor();
    operation = {...operation,state:"failed",code:"replace-needed"};
    await box.getByText(/계속하려면 교체하세요/).waitFor();
    await box.locator('[data-action="check"]').click();
    await prepare();
    await box.getByText(/이미지 준비 중/).waitFor();
    // Closing the first dialog gave up its session. Only the one that waited to the end starts one.
    assert.equal(starts,0);
    operation = {...operation,state:"done"};
    await l("dialog .ui-notice").waitFor();
    await containerReady();
    assert.equal(starts,1);
    assert.equal(wanted.length,2);
    assert.notEqual(wanted[0][0],wanted[1][0]);
    assert.deepEqual(wanted[0][1],{project:project.id,checkout:project.checkouts[0].id,profile:"default"});
    await page.unroute("**/api");
    await page.keyboard.press("Escape");
    // The container was found to control Docker only at the start. The dialog looks again and does not go on calling it ready.
    let seen = false;
    await page.route("**/api",route => {
        const {action} = route.request().postDataJSON() ?? {};
        if (action === "sessionStart") { seen = true; return route.fulfill({status:409,json:{code:"replace-needed",kind:"state",message:"The container can control Docker."}}); }
        if (action === "environmentReady") return route.fulfill({json:{environment:"docker",profile:"default",...(seen ? {ready:false,reason:"replace-needed"} : {ready:true})}});
        return route.continue();
    });
    await dialog();
    await containerReady();
    await l("dialog button[type=submit]").click();
    await l("dialog .ui-notice").getByText(/실행 환경에서 교체하세요/).waitFor();
    await box.getByText(/계속하려면 교체하세요/).waitFor();
    await page.unroute("**/api");
    await page.keyboard.press("Escape");
    await l("dialog").waitFor({state:"detached"});
    console.log("PASS the dialog prepares the container or leads to the execution environments of its project and profile");

    // A refusal is seen, whichever request is refused. The dialog may be left while the container is prepared, and the page tells it then.
    let held, answer, ready = false;
    const refuse = code => { answer({status:409,json:{code,message:"refused"}}); };
    await page.route("**/api",async route => {
        const {action} = route.request().postDataJSON() ?? {};
        if (action === held) return route.fulfill(await new Promise(done => { answer = done; }));
        if (action === "environmentOperation") return route.fulfill({json:{operation:null}});
        if (action === "environmentReady") return route.fulfill({json:{environment:"docker",profile:"default",...(ready ? {ready} : {ready,reason:"none"})}});
        return route.continue();
    });
    held = "environmentPrepare";
    await dialog();
    await prepare();
    await t.until(() => answer,"the preparation is asked for");
    await page.keyboard.press("Escape");
    await l("dialog").waitFor({state:"detached"});
    refuse("engine-unavailable");
    const told = l(".ui-toast").filter({hasText:/컨테이너 준비/});
    await told.waitFor();
    await told.getByRole("button",{name:"메시지 닫기"}).click();
    await told.waitFor({state:"detached"});
    // The dialog stays open, but the part that would show the refusal is hidden once this computer is chosen.
    answer = undefined;
    await dialog();
    await prepare();
    await t.until(() => answer,"the preparation is asked for again");
    await box.locator('[data-action="local"]').click();
    await box.waitFor({state:"hidden"});
    refuse("restart-needed");
    await told.waitFor();
    assert.equal(await l("dialog").evaluate(d => d.open),true);
    // What the message leads to is behind the dialog.
    await told.getByRole("button",{name:"서버 설정 열기"}).click();
    await l("dialog").waitFor({state:"detached"});
    await l(".sys-panel").waitFor();
    await told.waitFor({state:"detached"});

    held = "sessionStart";
    ready = true;
    await dialog();
    await l("dialog button[type=submit]:not([aria-disabled=true])").click();
    await staysOpen(page);
    await unfold(page);
    await l('dialog .further [data-action="environments"]').click();
    await l(".ui-tip:popover-open").getByText("처리가 끝날 때까지 닫을 수 없습니다.",{exact:true}).waitFor();
    assert.equal(await l("dialog").evaluate(d => d.open),true);
    refuse("account-limit");
    await l("dialog .ui-notice").waitFor();
    // Now that the answer is there the same button leads on.
    await l('dialog .further [data-action="environments"]').click();
    await l("dialog").waitFor({state:"detached"});
    await page.unroute("**/api");
    console.log("PASS a refused preparation and a refused start are shown, also after the dialog was left");

    const {captureBindMountSourceIdentity,bindMountSourceIdentityDigest} = await import(join(process.cwd(),"dist/container/adapters/container-mount-observations.js"));
    const names = t.content("docker.log").match(/ccc-two-[a-z0-9]+/);
    writeFileSync(join(t.home,"container.json"),JSON.stringify({Id:"a".repeat(64),Name:names[0],Image:"sha256:" + "3".repeat(64),State:{Running:true,Status:"running"},Mounts:[],HostConfig:{},
        Config:{Env:[],Labels:{"ccc.managed":"true","ccc.project.path":two,"ccc.project.mount-identity":bindMountSourceIdentityDigest(captureBindMountSourceIdentity(two))}}}));
    writeFileSync(join(t.home,"docker.log"),"");
    await dialog();
    await t.until(answered,"the container was looked at");
    await containerReady();
    await l("dialog button[type=submit]").click();
    await l("dialog").waitFor({state:"detached"});
    const session = await t.until(async () => (await server.api("sessionList",{project:project.id})).sessions.find(s => s.state === "exited"),"the stand-in cannot run an agent",30000);
    assert.equal(session.refs.environment,"docker");
    const log = t.content("docker.log");
    // It got as far as joining the container.
    assert.match(log,/^exec a{64} /m);
    // Only the helper that looks at its folders runs beside it, from the image that is there.
    assert.doesNotMatch(log,/^(pull|tag|build|create|start|stop|rm|rmi) |^run (?!--rm --pull never )/m);
    assert.doesNotMatch(await t.screen(page,center),/Pulling|mismatch \(have/);
    console.log("PASS an agent joins a running container without downloading an image");

    // Its conversation goes on in a new session, also when the container has stopped meanwhile. Only the starts are a stand-in.
    const opened = [], asked = [];
    let runs = true, preparing = null;
    await page.route("**/api",async route => {
        const {action,...params} = route.request().postDataJSON() ?? {};
        if (action === "sessionList" && params.project === project.id) {
            const response = await route.fetch(), answer = await response.json();
            answer.sessions = [...answer.sessions.map(s => ({...s,resumable:true,fork:"ready"})),...opened];
            return route.fulfill({response,json:answer});
        }
        if (action === "sessionStart") {
            asked.push(params);
            if (!runs) return route.fulfill({status:409,json:{code:"environment-not-ready",kind:"state",message:"The container is not running."}});
            opened.push({...session,id:randomUUID(),title:"went on " + opened.length,state:"exited"});
            return route.fulfill({json:opened.at(-1)});
        }
        if (action === "environmentPrepare") { preparing = {id:params.requestId,action:"prepare",state:"running",phase:"image",at:1}; return route.fulfill({json:{operation:params.requestId}}); }
        if (action === "environmentOperation") return route.fulfill({json:{operation:preparing}});
        if (action === "environmentReady") return route.fulfill({json:{environment:"docker",profile:"default",...(runs ? {ready:true} : {ready:false,reason:preparing?.state === "running" ? "busy" : "stopped"})}});
        return route.continue();
    });
    await page.reload();
    const at = async id => { await t.until(() => page.url().includes(id),"the page shows " + id); }, again = l(center + " [data-action=resume]");
    const old = page.url();
    assert.ok(old.includes(session.id),"the ended session is on the screen: " + old);
    await again.click();
    await t.until(() => opened.length === 1,"it goes on");
    await at(opened[0].id);
    assert.equal(asked[0].resumeOf,session.id);
    // Stopped, for example because the computer was started again.
    await page.goto(old);
    [runs,preparing] = [false,null];
    await again.click();
    await box.getByText(/컨테이너를 준비하는 중입니다/).waitFor();
    if (process.env.SHOTS) await page.screenshot({path:join(process.env.SHOTS,"resume-preparing.png")});
    assert.equal(opened.length,1);
    [runs,preparing] = [true,{...preparing,state:"done"}];
    await t.until(() => opened.length === 2,"it goes on after the preparation");
    await at(opened[1].id);
    assert.equal(await l("dialog").count(),0);
    assert.equal(asked.at(-1).resumeOf,session.id);
    // Whoever closes the dialog stays where they are.
    await page.goto(old);
    [runs,preparing] = [false,null];
    await again.click();
    await box.getByText(/컨테이너를 준비하는 중입니다/).waitFor();
    await page.keyboard.press("Escape");
    await l("dialog").waitFor({state:"detached"});
    [runs,preparing] = [true,{...preparing,state:"done"}];
    await again.waitFor();
    assert.equal(page.url(),old);
    assert.equal(opened.length,2);
    // A copy of the conversation prepares it as well.
    [runs,preparing] = [false,null];
    await t.inMenu(page,"fork").click();
    await l("dialog button[type=submit]:not([aria-disabled=true])").click();
    await box.getByText(/컨테이너를 준비하는 중입니다/).waitFor();
    [runs,preparing] = [true,{...preparing,state:"done"}];
    await at((await t.until(() => opened[2],"the copy is opened")).id);
    assert.equal(asked.at(-1).forkOf,session.id);
    console.log("PASS a conversation in a container goes on, and its stopped container is prepared first");
},{without:["docker","podman"]});
