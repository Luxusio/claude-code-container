// What the user asked to be changed goes on when its panel is left, and its end is told where they are then, with the name of the
// object. Answers are slow or get lost. Real page, server, Git and shells in a temporary HOME. Every part runs, also after another
// one failed.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/panel-late.cjs
// Env: SHOTS (folder for pictures), ONLY (a part of the names).
const { pickFrom } = require("./pick.cjs");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { existsSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox, center, section } = require("./web-support.cjs");
const { trialHome } = require("./trial-home.cjs");

sandbox(async t => {
    const {home} = t, at = (...parts) => join(home,...parts);
    const git = (cwd, ...args) => execFileSync("git",args,{cwd,env:{...trialHome(home),PATH:"/usr/bin:/bin",GIT_CONFIG_NOSYSTEM:"1"},encoding:"utf8"}).trim();
    writeFileSync(at(".gitconfig"),"[user]\n name = T\n email = t@example.invalid\n[init]\n defaultBranch = main\n[commit]\n gpgSign = false\n");
    for (const name of ["one","two","origin"]) {
        t.folder(name);
        git(at(name),"init","-q");
        writeFileSync(at(name,"a.txt"),"one\n");
        git(at(name),"add",".");
        git(at(name),"commit","-qm","first");
    }
    for (const name of ["slow","closed"]) git(home,"clone","-q","--bare",at("origin"),at(name + ".git"));
    const server = await t.serve(at("one")), {api} = server;
    await api("projectOpen",{path:at("two")});
    const {projects} = await api("projectList"), id = name => projects.find(p => p.name === name).id;
    const list = name => api("repositoryList",{project:id(name)});
    const {browser} = await t.browser();
    const page = await t.page(await browser.newContext({viewport:{width:1360,height:900}}),server.url);
    page.setDefaultTimeout(40000);
    const panel = page.locator(".repos"), footer = page.locator("#status"), toasts = page.locator(".ui-toast"), dialog = page.locator("dialog[open]");
    const shot = name => process.env.SHOTS ? page.screenshot({path:join(process.env.SHOTS,"late-" + name + ".png")}) : undefined;
    const select = async name => {
        await page.locator(`.tree [data-key="p:${id(name)}"]`).click();
        await page.locator(".tree .project button[aria-current]").getByText(name,{exact:true}).waitFor();
    };
    async function repositories(name) {
        await select(name);
        if (!await panel.isVisible()) await t.tool(page,"repositories");
        await panel.locator("section h3").getByText(name,{exact:true}).waitFor();
    }
    const closePanel = async () => {
        await page.locator('.dv-default-tab[data-tab="repositories"] button').click();
        // An open form asks first.
        const sure = dialog.getByRole("button",{name:"변경을 버리고 닫기"});
        await t.until(async () => await sure.isVisible() || !await panel.count(),"the question or the end");
        if (await sure.isVisible()) await sure.click();
        await panel.waitFor({state:"detached"});
    };
    const press = name => panel.getByRole("button",{name,exact:true}).first().click();
    const said = text => t.until(async () => (await footer.textContent()).includes(text),"the footer says " + text,60000);
    const told = text => toasts.filter({hasText:text}).waitFor();
    const go = page_ => page_ === "settings" ? page.locator("#settings").click() : page.evaluate(to => { location.hash = to; },"#v/" + page_);
    /** Holds the next request of this kind. `release` lets it go on. With "lost" the server does it, and nobody hears about it. */
    async function hold(action) {
        let release, used = false;
        const released = new Promise(done => { release = done; });
        const arrived = new Promise(done => {
            void page.route("**/api",async route => {
                if (used || route.request().postDataJSON()?.action !== action) return route.fallback();
                used = true;
                done();
                const how = await released;
                if (how === "lost") {
                    await route.fetch();
                    await route.abort("connectionreset");
                } else if (how === "cut") await route.abort("connectionreset");
                else await route.fallback();
            });
        });
        return {arrived,release};
    }
    const unsure = "처리됐는지 확인하지 못했습니다";
    async function add(name) {
        await panel.getByRole("button",{name:"원격 저장소 추가"}).click();
        await panel.getByLabel("저장소 주소").fill("file://" + at(name + ".git"));
        const held = await hold("repositoryAdd");
        await press("추가");
        await held.arrived;
        return held;
    }
    async function copy(name) {
        await press("작업 사본 만들기");
        await panel.getByLabel("새 브랜치 이름").fill(name);
        await press("만들기");
    }
    const folder = text => panel.locator(".repos-folder").filter({hasText:text});
    const anySession = async () => (await api("sessionList",{project:id("one")})).sessions.find(s => s.source === "ccc");
    const parts = {
        "a slow clone is told in the other project, with its address and its project": async () => {
            await repositories("one");
            const {release} = await add("slow");
            await select("two");
            release();
            await said("slow.git 저장소 추가 (프로젝트 one): slow 저장소를 추가했습니다.");
            await shot("clone");
            assert.ok((await list("one")).folders.some(f => f.path.includes("slow")));
        },
        "a clone goes on and is told after its panel was closed, also if its answer is lost": async () => {
            await repositories("one");
            const {release} = await add("closed");
            await closePanel();
            release("lost");
            await told("closed.git 저장소 추가 (프로젝트 one)");
            assert.match(await toasts.textContent(),new RegExp(unsure));
            await shot("lost-clone");
            assert.ok((await list("one")).folders.some(f => f.path.includes("closed")),"the server did it");
        },
        "a failed copy is told once, at its own panel": async () => {
            await repositories("one");
            const {arrived,release} = await hold("repositoryFork");
            await copy("here");
            await arrived;
            release("cut");
            await panel.locator(".repos-status").getByText(unsure,{exact:false}).waitFor();
            assert.equal(await toasts.count(),0);
            await panel.getByRole("button",{name:"취소"}).first().click();
        },
        "a copy whose answer is lost is told in the other project": async () => {
            await repositories("one");
            const {arrived,release} = await hold("repositoryFork");
            await copy("away");
            await arrived;
            await select("two");
            release("lost");
            await told("one away 작업 사본 만들기 (프로젝트 one)");
            assert.equal(await panel.locator(".repos-status").textContent(),"","nothing about it in the other project");
        },
        "a merge opens its folder only in its own project": async () => {
            await repositories("two");
            await copy("feature");
            await folder("feature").waitFor();
            const path = (await list("two")).folders.find(f => f.branch === "feature").path;
            writeFileSync(join(path,"b.txt"),"two\n");
            git(path,"add",".");
            git(path,"commit","-qm","more");
            await press("새로고침");
            const {arrived,release} = await hold("repositoryTarget");
            await folder("feature").getByRole("button",{name:"로컬에서 합치기"}).click();
            await arrived;
            await select("one");
            release();
            await said("합치기 (프로젝트 two): main 폴더를 찾았습니다.");
            assert.equal(await page.locator('.dv-default-tab[data-tab="git"]').count(),0,"Git stays closed");
        },
        "a question about a copy never opens over another project, and a cleanup is told there": async () => {
            await repositories("two");
            await copy("gone");
            await folder("gone").getByRole("button",{name:"정리"}).waitFor();
            const path = (await list("two")).folders.find(f => f.branch === "gone").path;
            let held = await hold("repositoryInspect");
            await folder("gone").getByRole("button",{name:"정리"}).click();
            await held.arrived;
            await select("one");
            held.release();
            await said("gone 작업 사본 (프로젝트 two): 정리하지 않았습니다.");
            assert.equal(await dialog.count(),0);
            assert.equal(existsSync(path),true);
            await repositories("two");
            held = await hold("repositoryClean");
            await folder("gone").getByRole("button",{name:"정리"}).click();
            await dialog.locator(".ui-button.danger").click();
            await held.arrived;
            await closePanel();
            held.release();
            await said("gone 작업 사본 (프로젝트 two): 작업 사본을 정리했습니다.");
            assert.equal(existsSync(path),false);
        },
        "a failed or late claim of the input names its session and does not take the keyboard": async () => {
            await t.start(page,"one");
            const {sessions} = await api("sessionList",{project:id("one")}), {title} = sessions.find(s => s.source === "ccc" && s.state === "running");
            const stage = page.locator(center + " .stage"), claim = page.locator(center + " [data-action=claim]"), search = page.locator(".filter input");
            /** Another window has the input. */
            const lose = async () => {
                await api("sessionClaim",{project:id("one"),id:sessions.find(s => s.title === title).id,client:crypto.randomUUID()});
                await page.keyboard.insertText("x");
                await claim.waitFor();
            };
            await page.locator(center + " .xterm-helper-textarea").focus();
            await lose();
            let held = await hold("sessionClaim");
            await claim.click();
            await held.arrived;
            await search.click();
            held.release();
            await page.locator(center + " .stage[data-owner=true]").waitFor();
            assert.equal(await search.evaluate(e => e === document.activeElement),true,"the user went on in the search");
            await page.locator(center + " .xterm-helper-textarea").focus();
            await lose();
            await t.claim(page,center);
            assert.equal(await stage.evaluate(e => e.contains(document.activeElement)),true,"who stayed can type");
            await lose();
            held = await hold("sessionClaim");
            await claim.click();
            await held.arrived;
            await select("two");
            held.release("cut");
            await told("‘" + title + "’ 세션에 입력하기");
            await shot("claim");
        },
        "a conversation that stays closed says why, also in the other project": async () => {
            await t.start(page,"one");
            const reason = "이 대화는 다른 세션에서 이미 열려 있습니다. 그 세션을 사용하거나 먼저 종료하세요.";
            const refusal = {code:"conversation-open",message:"This conversation is still open in a running session.",kind:"state"};
            // A shell has no conversation, so the list and the refusal of the server are made up here.
            let refuse;
            await page.route("**/api",async route => {
                const {action} = route.request().postDataJSON() ?? {};
                if (action === "sessionList") {
                    const response = await route.fetch(), list = await response.json();
                    return route.fulfill({response,json:{...list,sessions:list.sessions.map(s => ({...s,state:"lost",resumable:true}))}});
                }
                if (action !== "sessionStart") return route.fallback();
                await new Promise(done => { refuse = done; });
                return route.fulfill({status:409,json:refusal});
            });
            await page.reload();
            const {title,id:session} = await anySession();
            const resume = async () => {
                refuse = undefined;
                await t.show(page,session);
                await page.locator(center + " [data-action=resume]").click();
                await t.until(() => refuse,"the request");
            };
            await resume();
            refuse();
            await page.locator(".ui-toast .ui-notice").getByText(reason).waitFor();
            await resume();
            await select("two");
            refuse();
            await told("‘" + title + "’ 세션의 대화 이어가기 (프로젝트 one): " + reason);
            await shot("resume");
        },
        "a folder that is disconnected in the overview is named to who opened a session of the project": async () => {
            await t.start(page,"one");
            const session = await anySession();
            const connect = async name => {
                const path = t.folder(name);
                await api("checkoutConnect",{project:id("one"),path});
                return path;
            };
            for (const [name,how] of [["extra-lost","lost"],["extra-done",undefined]]) {
                const path = await connect(name);
                await select("one");
                await page.getByRole("tab",{name:"정보",exact:true}).click();
                const line = page.locator(".overview .checkout").filter({hasText:path});
                const {arrived,release} = await hold("checkoutDisconnect");
                await line.getByRole("button",{name:"연결 해제"}).click();
                await dialog.getByRole("button",{name:"연결 해제"}).click();
                await arrived;
                await t.show(page,session.id);
                await page.locator(center + " .stage").waitFor();
                release(how);
                const about = path + " 폴더 (프로젝트 one):";
                await (how ? told(about) : said(about + " 연결을 해제했습니다."));
            }
            await shot("overview");
        },
        "a page that was left tells what became of its change": async () => {
            await go("settings");
            await section(page,"accounts");
            await page.locator(".acct > details > summary").click();
            await page.getByRole("button",{name:"프로필 만들기"}).click();
            await dialog.getByLabel("이름").fill("late");
            await dialog.getByRole("button",{name:"계속"}).click();
            const held = await hold("accountApply");
            await dialog.getByRole("button",{name:"만들기"}).click();
            await held.arrived;
            held.release("lost");
            await toasts.filter({hasText:unsure}).waitFor();
            assert.equal(await toasts.count(),1,"told once");
            await t.until(async () => (await api("accountList")).profiles.some(p => p.name === "late"),"the profile");
        },
        "a setting that is saved while its page is left is stored, and a lost one is told by its name": async () => {
            await go("settings");
            await page.getByRole("tab",{name:/기본 설정|일반/}).or(page.getByRole("button",{name:/기본 설정|일반/})).first().click();
            await page.locator(".general summary").click();
            const box = page.getByLabel("확인한 알림도 목록에 표시"), before = await box.isChecked();
            let held = await hold("pageSettingsApply");
            await box.click();
            await held.arrived;
            await select("one");
            held.release();
            await said("설정 ‘확인한 알림’");
            assert.equal((await api("pageSettings")).inbox.showRead,!before);
            await go("settings");
            await t.until(async () => await box.isChecked() === !before,"the stored value");
            held = await hold("pageSettingsApply");
            await box.click();
            await held.arrived;
            await select("one");
            held.release("lost");
            await told("설정 ‘확인한 알림’");
        },
        "an arrangement of the dashboard is saved after its page was left": async () => {
            await go("dashboard");
            await page.getByRole("button",{name:"편집",exact:true}).click();
            await pickFrom(page.locator(".ui-select").filter({hasText:/추가/}).first(),{index:1});
            await page.getByRole("button",{name:/검토/}).first().click();
            const held = await hold("dashboardSave");
            await dialog.getByRole("button",{name:"저장",exact:true}).click();
            await held.arrived;
            await select("one");
            held.release();
            await said("대시보드 ‘");
            await shot("dashboard");
        },
    };
    const failed = [];
    for (const [name,part] of Object.entries(parts).filter(([name]) => name.includes(process.env.ONLY ?? ""))) {
        await page.unrouteAll({behavior:"ignoreErrors"});
        await page.goto("about:blank");
        await page.goto(server.url);
        await page.locator(`.tree [data-key="p:${id("one")}"]`).waitFor();
        // What another part said or left open does not count.
        for (const close of await toasts.getByRole("button",{name:"닫기"}).all()) await close.click();
        try { await part(); console.log("ok   " + name); }
        catch (error) {
            failed.push(name);
            await shot("failed-" + failed.length);
            console.log("FAIL " + name + ": " + error.message.split("\n").slice(0,4).join(" "));
        }
    }
    assert.deepEqual(failed,[]);
    console.log("PASS changes whose panel was left");
});
