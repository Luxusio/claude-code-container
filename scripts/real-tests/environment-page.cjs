// The environments panel inside the merged page of a built server, together with the styles of every other panel,
// and the dialog for a new session, which starts with the environment that was saved there.
// Project, defaults and page are real. Container states are stand-in answers, because this check starts no Docker;
// environment-container.mjs covers the real ones, also in this page.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/environment-page.cjs [picture folder]
const { pickFrom, valueOf } = require("./pick.cjs");
const assert = require("node:assert/strict");
const { mkdirSync, rmSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox, choose, section } = require("./web-support.cjs");
const { contrast, foreign } = require("./environment-look.cjs");
const pictures = process.argv[2];

sandbox(async t => {
    const server = await t.serve(t.folder("app"));
    const {browser} = await t.browser();
    const context = await browser.newContext({viewport:{width:1280,height:1000}});
    const page = await t.page(context,server.url);
    const id = "a".repeat(64), kept = {state:"running",id,kept:true,socket:false,outdated:false};
    const sessions = [{key:"3",title:"Antigravity",tool:"antigravity",from:"page",conversation:"lost"},
        {key:"1",title:"Shell",tool:"shell",from:"page",conversation:"lost"},{key:"2",tool:"claude",from:"terminal",conversation:"kept"}];
    const files = {total:3,moved:true,groups:[{path:"/home/ccc/.cache",count:2},{path:"/tmp",count:1}]};
    let state = {container:{state:"none"},sessions:[],operation:null,mise:"mise.toml",newSocket:false}, left = [], ready, review, broken = false, unlisted = false;
    await page.route(server.url + "/api",async route => {
        const {action} = route.request().postDataJSON(), answer = body => route.fulfill({json:body});
        if (action === "environmentState") return answer(state);
        if (action === "environmentOperation") return answer({operation:state.operation});
        if (action === "environmentList" && unlisted) return route.fulfill({status:502,json:{code:"unavailable",kind:"outside",message:""}});
        if (action === "environmentReview") await review;
        if (action === "environmentReview" && broken) return route.fulfill({status:502,json:{code:"engine-unavailable",kind:"outside",message:""}});
        if (action === "environmentReview") return answer({container:state.container,sessions:state.sessions,files});
        if (action === "environmentReplace") {
            replaced.push(route.request().postDataJSON());
            state = {...state,operation:{id:"r",action:"replace",state:"running",phase:"removing",at:Date.now()}};
            return answer({operation:"r"});
        }
        if (action === "environmentLeft") return answer({containers:left});
        if (action === "environmentReady" && ready) return answer(ready);
        return route.continue();
    });
    const replaced = [];
    const entry = name => page.locator(`.sections [data-section="${name}"]`), panel = page.locator(".section-panel:not([hidden])");
    const button = name => panel.getByRole("button",{name,exact:true});
    const refresh = async (next, more = []) => { state = {...state,sessions:[],operation:null,...next}; left = more; await button("새로 고침").click(); await page.waitForTimeout(150); };
    const question = page.locator("dialog"), answer = name => question.getByRole("button",{name,exact:true});
    async function look(name, at = ".section-panel:not([hidden])") {
        if (pictures) await page.screenshot({path:join(pictures,name + ".png")});
        assert.deepEqual(await contrast(page,at),[],name + " is hard to read");
    }

    // The saved environment and profile reach the dialog. Everything but the state of the container is real.
    const dialog = page.locator("dialog"), pick = name => dialog.locator(`.ui-select[name=${name}]`), saved = key => panel.locator(`[data-key="${key}"]`);
    const chosen = async () => [await valueOf(pick("environment")),await valueOf(pick("profile"))];
    const create = async () => { await t.newSession(page,"app"); await dialog.waitFor(); };
    const settings = async () => { await page.locator("#settings").click(); await section(page,"environments"); await saved("own-environment").waitFor(); };
    const [{id:project}] = (await server.api("projectList")).projects;
    // What is chosen already is no choice.
    const save = async (key, value) => { if (await valueOf(saved(key)) === value) return; const done = page.waitForResponse(r => r.request().postDataJSON()?.action === "environmentChoose"); await pickFrom(saved(key),value); await done; await t.delay(100); };
    mkdirSync(join(t.home,".ccc/profiles/work"),{recursive:true});
    await create();
    // Without a saved choice and without Docker the dialog chooses what works.
    await dialog.getByText("Docker가 설치되어 있지 않아 이 컴퓨터를 골랐습니다.").waitFor();
    assert.deepEqual(await chosen(),["local","default"]);
    await page.keyboard.press("Escape");
    await settings();
    // Only the place is chosen, so the login that new sessions use stays, also after a look at the other place.
    const picked = (key, value) => t.until(async () => await valueOf(saved(key)) === value,key + " shows " + value);
    await save("standard-profile","work");
    await save("own-environment","docker");
    // A profile that nobody picked for the project looks different from a picked one, so the one that applies now can be picked.
    const followed = () => saved("own-profile").textContent();
    const effective = async () => (await server.api("environmentList",{project})).effective;
    await picked("own-profile","");
    assert.equal(await followed(),"모든 프로젝트와 같게 (work)");
    assert.deepEqual(await effective(),{environment:"docker",profile:"work"});
    // With the keyboard, like a user: selectOption() reports a change even for the value that is already there.
    const picking = page.waitForResponse(r => r.request().postDataJSON()?.action === "environmentChoose",{timeout:5000});
    await saved("own-profile").focus();
    await page.keyboard.press("w");
    await picking;
    await picked("own-profile","work");
    await save("standard-profile","default");
    assert.deepEqual(await effective(),{environment:"docker",profile:"work"},"a picked profile stays when all projects change");
    await save("own-profile","");
    await t.until(async () => await followed() === "모든 프로젝트와 같게 (default)","the profile is open again");
    assert.deepEqual(await effective(),{environment:"docker",profile:"default"});
    await save("standard-profile","work");
    console.log("PASS a picked profile and one that follows all projects are told apart");
    await save("standard-environment","local");
    await save("standard-environment","docker");
    await picked("standard-profile","work");
    // While this computer is the usual place, for all projects or for this one, Docker still has its usual login.
    for (const [key,own] of [["standard-environment",""],["own-environment","local"]]) {
        await save("own-environment",own);
        if (key === "standard-environment") await save(key,"local");
        await create();
        assert.deepEqual(await chosen(),["local","default"]);
        await choose(page,{environment:"docker"});
        assert.deepEqual(await chosen(),["docker","work"],"choosing Docker uses another login than the settings say");
        await dialog.locator(".further summary").getByText("work").waitFor();
        await page.keyboard.press("Escape");
        await dialog.waitFor({state:"detached"});
        await settings();
        await save("standard-environment","docker");
    }
    await save("own-environment","docker");
    await save("standard-profile","default");
    await t.until(async () => await followed() === "모든 프로젝트와 같게 (default)","the project follows");
    console.log("PASS choosing only the place keeps the profile that applies");
    await save("own-profile","work");
    // The settings page names no project, so the first one is chosen there. Its container is the one that a new session would use.
    const second = await t.page(context,server.url), sent = [];
    await second.route(server.url + "/api",route => {
        const {action,project,profile} = route.request().postDataJSON();
        if (["environmentState","environmentPrepare"].includes(action)) sent.push([action,project,profile]);
        if (action === "environmentState") return route.fulfill({json:state});
        return action === "environmentPrepare" ? route.fulfill({json:{operation:"x"}}) : route.continue();
    });
    await second.locator("#settings").click();
    await section(second,"environments");
    await second.locator(".environments").getByRole("button",{name:"준비",exact:true}).click();
    await t.until(() => sent.some(([action]) => action === "environmentPrepare"),"the preparation");
    assert.deepEqual([...new Set(sent.map(s => s.join(" ")))],[`environmentState ${project} work`,`environmentPrepare ${project} work`]);
    assert.equal(await valueOf(second.locator('.environments [data-key="profile"]')),"work");
    await second.close();
    ready = {ready:false,reason:"none"};
    // Without the saved place there is nothing to start from. A default could be another login.
    unlisted = true;
    await create();
    await dialog.locator(".choices .ui-notice").waitFor();
    assert.equal(await pick("environment").count(),0);
    assert.equal(await dialog.locator("button[type=submit]").isDisabled(),true);
    unlisted = false;
    await dialog.getByRole("button",{name:"다시 시도"}).click();
    await pick("environment").waitFor({state:"attached"});
    assert.deepEqual(await chosen(),["docker","work"]);
    await dialog.getByText("처음 한 번 컨테이너를 준비합니다.").waitFor();
    if (pictures) await page.screenshot({path:join(pictures,"dialog.png")});
    assert.deepEqual(await contrast(page,"dialog"),[]);
    await choose(page,{environment:"local"});
    assert.deepEqual(await chosen(),["local","default"]);
    assert.equal(await dialog.getByRole("button",{name:"실행 환경 열기"}).isVisible(),false);
    await choose(page,{environment:"docker"});
    assert.deepEqual(await chosen(),["docker","work"],"looking at Local loses the saved profile");
    await choose(page,{runtime:"shell"});
    await dialog.getByRole("button",{name:"시작",exact:true}).click();
    await dialog.locator(".ui-notice").getByText(/사용할 수 없습니다/).waitFor();
    assert.deepEqual((await server.api("sessionList",{project})).sessions,[],"nothing starts on this computer instead");
    await dialog.locator(".ui-notice").getByRole("button",{name:"실행 환경 열기"}).click();
    await dialog.waitFor({state:"detached"});
    await panel.getByText("컨테이너 없음").waitFor();
    // The user looks at another container there. The dialog still leads to the one that it is about.
    await pickFrom(saved("profile"),"default");
    await create();
    ready = {ready:false,reason:"replace-needed"};
    await choose(page,{environment:"local"});
    await choose(page,{environment:"docker"});
    assert.deepEqual(await chosen(),["docker","work"]);
    // It is replaced without leaving the new session. The question is the one of the execution environments.
    const box = dialog.locator(".container-state"), above = page.getByRole("dialog",{name:"컨테이너를 교체할까요?"});
    await box.getByRole("button",{name:"컨테이너 교체"}).waitFor();
    assert.deepEqual(await box.getByRole("button").allInnerTexts(),["컨테이너 교체","다시 확인","이 컴퓨터에서 실행"]);
    await box.getByRole("button",{name:"컨테이너 교체"}).click();
    await above.getByText("app · 프로필 work").waitFor();
    if (pictures) await page.screenshot({path:join(pictures,"replace-here.png")});
    await above.getByRole("button",{name:"취소"}).click();
    await above.waitFor({state:"detached"});
    assert.deepEqual(await chosen(),["docker","work"],"the choices stay behind the question");
    assert.equal(replaced.length,0);
    await box.getByRole("button",{name:"컨테이너 교체"}).click();
    await above.getByRole("button",{name:/교체/}).click();
    await box.getByText(/컨테이너를 교체하는 중입니다/).waitFor();
    assert.deepEqual(replaced.map(({project:p,profile}) => [p,profile]),[[project,"work"]]);
    state = {...state,operation:{...state.operation,state:"done"}};
    ready = {ready:true};
    await box.getByText(/컨테이너를 교체하는 중입니다/).waitFor({state:"detached"});
    assert.equal(await dialog.getByRole("button",{name:"시작",exact:true}).getAttribute("aria-disabled"),null);
    state = {...state,operation:null};
    if (!await dialog.locator(".further").evaluate(d => d.open)) await dialog.locator(".further summary").click();
    const led = page.waitForRequest(r => r.postDataJSON()?.action === "environmentState");
    await dialog.locator('.further [data-action="environments"]').click();
    await dialog.waitFor({state:"detached"});
    assert.equal((await led).postDataJSON().profile,"work");
    assert.equal(await valueOf(saved("profile")),"work");
    ready = {ready:false,reason:"none"};
    rmSync(join(t.home,".ccc/profiles/work"),{recursive:true});
    await create();
    assert.deepEqual(await chosen(),["docker","work"],"a deleted profile is not replaced by another login");
    assert.equal(await pick("profile").textContent(),"work (사용할 수 없음)");
    assert.equal(await pick("profile").isVisible(),true,"an unusual profile is in view");
    await page.keyboard.press("Escape");
    await save("own-environment","local");
    await create();
    assert.deepEqual(await chosen(),["local","default"]);
    await page.keyboard.press("Escape");
    console.log("PASS a new session starts with the saved environment and profile, and leads to an environment that is not ready");

    // Styles of the other panels stay in the page after they were opened once.
    await page.locator("#settings").click();
    const names = await page.locator(".sections [data-section]").evaluateAll(all => all.map(b => b.dataset.section));
    for (const name of names) if (name !== "environments") { await section(page,name); await page.waitForTimeout(120); }
    await page.evaluate(() => { location.hash = "#v/graph"; });
    await page.locator(".graph").waitFor();
    for (const name of ["home","dashboard","inbox","automation"]) {
        await page.evaluate(to => { location.hash = to; },"#v/" + name); await page.waitForTimeout(200); }
    await page.locator("#settings").click();
    await section(page,"environments");
    await save("own-environment","docker");
    await panel.getByText("컨테이너 없음").waitFor();
    await look("none");
    await refresh({container:{...kept,outdated:true,socket:true},sessions,newSocket:true},[{name:"ccc-old",path:"/work/old",profile:"work",container:{...kept,id:"c".repeat(64)},sessions:[],operation:null}]);
    await panel.getByText("목록에 없는 폴더의 컨테이너").waitFor();
    await look("running");
    await refresh({container:{...kept,kept:false},sessions:[{key:"1",title:"Shell",tool:"shell",from:"page",conversation:"lost"}]});
    await panel.getByText("실행 중인 세션 1개").waitFor();
    // The last session ends. The container stops a moment later, and no event tells that.
    await refresh({container:{...kept,kept:false}});
    await panel.getByText("실행 중인 세션 0개").waitFor();
    state = {...state,container:{state:"stopped",id,outdated:false}};
    await panel.getByText("중지됨",{exact:true}).waitFor();
    const asked = () => page.calls.filter(c => c === "environmentState").length, settled = asked();
    await t.delay(2600);
    assert.equal(asked(),settled,"a stopped container is not asked about again");
    await refresh({container:{...kept,outdated:true,socket:true},sessions,newSocket:true});
    await button("교체").click();
    await question.getByText("컨테이너를 교체할까요?").waitFor();
    await question.getByText("Antigravity · 웹 · 다시 이어서 열 수 없습니다").waitFor();
    await question.getByText("Antigravity 대화 기록과 작업 파일은 먼저 이 프로필의 컨테이너가 함께 쓰는 ~/.gemini/ccc-kept로 옮깁니다.").waitFor();
    await question.getByText("사라지는 임시 파일 3개").waitFor();
    await look("replace","dialog");
    // Nobody chose a profile here. "work" is the one of the project in Docker, also while its sessions start on this computer.
    await question.getByText("app · 프로필 work",{exact:true}).waitFor();
    const confirm = answer("세션을 끝내고 교체");
    await confirm.hover();
    await look("replace-hover","dialog");
    await answer("취소").click();
    // The answer of Docker comes after the user opened another settings page.
    const late = Promise.withResolvers();
    review = late.promise;
    const arrived = page.waitForResponse(r => r.request().postDataJSON()?.action === "environmentReview");
    await button("중지").click();
    await section(page,"accounts");
    late.resolve();
    await arrived;
    await t.delay(200);
    assert.equal(await question.count(),0,"a question opens over another page");
    await section(page,"environments");
    // The user looks at another browser tab while Docker is slow.
    const reviewed = () => page.waitForResponse(r => r.request().postDataJSON()?.action === "environmentReview");
    const hold = () => { const held = Promise.withResolvers(); review = held.promise; return held.resolve; };
    let release = hold(), done = reviewed();
    await button("중지").click();
    await t.hidden(page,true);
    release();
    await done;
    await t.delay(200);
    await t.hidden(page,false);
    await question.getByText("컨테이너를 중지할까요?").waitFor();
    // The way back in the browser leaves the page and its question.
    await page.goBack();
    await question.waitFor({state:"detached"});
    assert.equal(await entry("accounts").getAttribute("aria-pressed"),"true");
    await section(page,"environments");
    // The user decides anew before the first answer.
    release = hold();
    await button("중지").click();
    done = reviewed();
    await button("교체").click();
    release();
    await done;
    await question.getByText("컨테이너를 교체할까요?").waitFor();
    await t.delay(300);
    assert.equal(await question.count(),1,"two questions lie on top of each other");
    await answer("취소").click();
    // The message stays while the user goes elsewhere. Trying again leads back.
    broken = true;
    await button("중지").click();
    const again = page.locator(".ui-toasts").getByRole("button",{name:"다시 시도"});
    await again.waitFor();
    await section(page,"accounts");
    broken = false;
    await again.click();
    await question.getByText("컨테이너를 중지할까요?").waitFor();
    assert.equal(await entry("environments").getAttribute("aria-pressed"),"true");
    await answer("취소").click();
    console.log("PASS a question survives a hidden tab, goes with its page, is the only one, and can be asked again from elsewhere");
    // A container that is left over has no project. Neither a hidden tab nor the end of the last project ends its question.
    const remaining = {name:"ccc-old",path:"/work/old",profile:"work",container:{...kept,id:"c".repeat(64)},sessions:[],operation:null};
    await refresh({container:{state:"none"}},[remaining]);
    const noProject = route => route.request().postDataJSON().action === "projectList" ? route.fulfill({json:{projects:[]}}) : route.fallback();
    const comesBack = async () => { await t.hidden(page,true); await t.hidden(page,false); await t.delay(400); };
    await panel.locator('[data-key="left-ccc-old"]').click();
    await question.getByText("/work/old",{exact:false}).waitFor();
    await page.route(server.url + "/api",noProject);
    await comesBack();
    assert.equal(await question.count(),1,"the project that ended is another one");
    await comesBack();
    assert.equal(await question.count(),1,"without a project the question stays too");
    await answer("취소").click();
    await page.unroute(server.url + "/api",noProject);
    // Another folder is at the path of the project now. The container still runs, so it can be stopped as well as prepared.
    await refresh({container:{...kept,empty:true},sessions:[]});
    await panel.getByText("지금 프로젝트 폴더가 컨테이너에 연결되어 있지 않습니다").waitFor();
    for (const name of ["준비","중지"]) assert.ok(await button(name).isVisible(),name);
    await refresh({container:kept,sessions:[]});
    // The question about the container of a project ends with this project.
    await button("중지").click();
    await question.waitFor();
    await page.route(server.url + "/api",noProject);
    await comesBack();
    await question.waitFor({state:"detached"});
    await page.unroute(server.url + "/api",noProject);
    console.log("PASS a question ends with the project it is about, and with no other one");
    await refresh({container:{state:"stopped",id,outdated:false},operation:{id:"x",action:"stop",state:"failed",phase:"stopping",at:1,code:"unconfirmed",message:"details"}});
    await look("stopped");
    assert.deepEqual(await foreign(page,".environments",["env","container-"]),[],"another panel styles the class names of this one");
    await page.setViewportSize({width:400,height:900});
    await look("narrow");
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= 400),"fits a narrow page");
    // Here the server answers itself: this sandbox really has no Docker, and the agent is a stand-in.
    await page.setViewportSize({width:1280,height:1000});
    t.program("claude",'process.stdout.write("asked: "+(process.argv.at(-1).includes("docker 명령을 찾지 못했습니다")?"no docker":"other")+"\\r\\n");setInterval(()=>{},1000);');
    await refresh({container:{state:"unavailable",reason:"engine-forbidden"}});
    await panel.getByText("sudo usermod").waitFor();
    await button("Docker 문제를 AI에게 맡기기").waitFor();
    await look("no-right");
    await page.setViewportSize({width:400,height:900});
    await look("no-right-narrow");
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= 400),"a cause with its remedy fits a narrow page");
    await page.setViewportSize({width:1280,height:1000});
    await refresh({container:{state:"unavailable",reason:"engine-missing"}});
    await look("no-docker");
    await button("Docker 문제를 AI에게 맡기기").click();
    await page.getByText("asked: no docker").first().waitFor();
    if (pictures) await page.screenshot({path:join(pictures,"repair.png")});
    console.log("PASS an agent is asked to get Docker to work, in a session that the user sees");
    console.log("PASS the panel is readable in the merged page, after every other panel was opened, also when hovering and in a narrow window");
},{without:["docker","podman"]});
