// G44: months of work move to another computer: the home folder is copied by hand, under another user name, with other project folders, other times and other rights.
// One project comes later, and what the dead computer left in ~/.ccc says that a server still runs.
//   DAILY_SMALL_DISK  folder on a small disk of its own that the user can write, for example a tmpfs of 300 MB
import { strict as assert } from "node:assert";
import { chmodSync, closeSync, copyFileSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { alive, delay, kill, task, until, windows } from "./kit.mjs";

const small = process.env.DAILY_SMALL_DISK, { trialHome } = createRequire(import.meta.url)("../real-tests/trial-home.cjs");
const json = path => JSON.parse(readFileSync(path,"utf8"));
/** As `cp -r`, or a stick between the two computers, does it: the times are those of the copy, and the rights the usual ones. Sockets are left out. */
function copy(from, to) {
    mkdirSync(to,{recursive:true});
    for (const e of readdirSync(from,{withFileTypes:true})) {
        const a = join(from,e.name), b = join(to,e.name);
        if (e.isDirectory()) copy(a,b); else if (e.isSymbolicLink()) symlinkSync(readlinkSync(a),b);
        else if (e.isFile()) { copyFileSync(a,b); chmodSync(b,lstatSync(a).mode & 0o100 ? 0o755 : 0o644); }
    }
    chmodSync(to,0o755);
}

await task("G44","새 컴퓨터로 옮기기",async t => {
    t.env.CCC_AUTOMATION = "1";
    const old = join(dirname(t.home),windows ? "김 하루" : "kim"), before = trialHome(old); mkdirSync(old,{recursive:true});
    const uuid = () => crypto.randomUUID(), {open} = await t.browser();
    let server, page;
    const api = async (action, more = {}) => { const r = await fetch(server.url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:new URL(server.url).origin,Connection:"close"},body:JSON.stringify({action,...more})}), value = await r.json(); if (!r.ok) throw Object.assign(new Error(action + ": " + value.code + " " + value.message),{code:value.code}); return value; };
    const log = () => page.locator(".term:visible, .thread-open:visible").first().getByRole("log",{name:"대화"}), field = () => page.locator(".term:visible, .thread-open:visible").first().getByLabel("세션에 할 말");
    const say = async words => { await field().click(); await page.keyboard.insertText(words); await page.keyboard.press("Enter"); await log().getByText("답: " + words,{exact:true}).waitFor(); };
    const row = name => page.locator(".tree .project").filter({has:page.getByText(name,{exact:true})}).first(), look = async (name, ms = 800) => { await delay(ms); await t.picture(page,name); };
    const names = ["가게 shop","블로그","나중에 올 것","지난 일"], ids = {};
    const made = Object.fromEntries(names.map(name => [name,t.folder(join("..",old.split(/[\\/]/).at(-1),"일",name),{git:true,files:{"읽어보기.md":"# " + name + "\n"}})]));
    async function everything() {
        const {projects} = await api("projectList",{archived:true}), sessions = [];
        for (const p of projects) for (const s of (await api("sessionList",{project:p.id})).sessions) sessions.push({project:p.name,id:s.id,title:s.title,completed:!!s.completed,state:s.state});
        return {projects:projects.map(p => ({id:p.id,name:p.name,archived:!!p.archived,state:p.checkouts[0].state,path:p.checkouts[0].path})),sessions,rules:(await api("automationList")).rules.map(r => ({name:r.name,enabled:r.enabled,trouble:r.trouble})),
            talks:(await api("conversationFolders")).folders.flatMap(f => f.talks.map(talk => ({folder:f.path,id:talk.id,title:talk.title,at:talk.at,archived:!!talk.archived})))};
    }
    let kept;

    await t.step("the old computer: projects, conversations, a thread, an automation, archived ones",async () => {
        const folders = Object.values(made);
        t.settleClaude(...folders); t.settleCodex(...folders);
        for (const name of [".claude",".codex",".claude.json",".gitconfig"]) renameSync(join(t.home,name),join(old,name));
        server = await t.serve(made["가게 shop"],{env:{...before,GIT_CONFIG_GLOBAL:join(old,".gitconfig"),...windows ? {CODEX_HOME:join(old,".codex")} : {}}});
        for (const name of names) ids[name] = (await api("projectOpen",{path:made[name]})).id;
        await api("projectTrust",{project:ids["가게 shop"],trusted:true});
        page = await open(server.url);
        for (const [name,tool,words] of [["가게 shop","claude","메뉴판 만들기"],["가게 shop","codex","사진 정리"],["블로그","claude","글 쓰기"],["나중에 올 것","claude","다음 달 계획"],["지난 일","claude","옛날 일"]]) { await t.session(page,name,tool); await field().waitFor(); await say(words); }
        await t.session(page,"가게 shop","claude"); await field().waitFor(); await say("끝난 일"); const {sessions} = await api("sessionList",{project:ids["가게 shop"]}), done = sessions.toSorted((a,b) => b.createdAt - a.createdAt)[0];
        await api("sessionComplete",{project:ids["가게 shop"],id:done.id,completed:true}); await api("projectArchive",{project:ids["지난 일"],archived:true});
        // One talk without CCC, as somebody has them from before.
        const terminal = t.terminal(made["블로그"],{env:{...before,...windows ? {CODEX_HOME:join(old,".codex")} : {}}}); for (const words of ["터미널에서 한 말","터미널에서 또 한 말"]) { terminal.enter("claude"); if ((await terminal.sees(/Make auto mode your default|\? for shortcuts/))[0].startsWith("Make")) { await delay(500); terminal.type("\x1b"); await terminal.sees("? for shortcuts"); } terminal.type(words); await delay(500); terminal.enter(); await terminal.sees("답: " + words); terminal.enter("/exit"); await terminal.sees(/claude --resume [\w-]+\s*\n\s*\S/); await terminal.run("clear"); } terminal.close();
        const {id,revision} = await api("automationCreate",{requestId:uuid(),name:"아침 정리",project:ids["가게 shop"],draft:{trigger:{type:"schedule",settings:{zone:"Asia/Seoul",time:"09:00",days:[1,2,3,4,5]}},limit:1,steps:[{id:"note",type:"transform",input:{text:"아침"}}]}}); await api("automationActivate",{rule:id,revision});
        await row("블로그").locator("button").first().click(); await look("01-old");
        kept = await everything();
    });
    let held;
    const lockOf = home => join(home,".ccc/server/state/server.lock"), state = home => join(home,".ccc/server/state/server.json"), owner = home => join(home,".ccc/server/pty/owner.json");
    await t.step("the old computer ends in the middle of the work, and its home is copied",async () => {
        for (const file of [state(old),owner(old)]) { const {pid} = json(file).identity; kill(pid); await until(() => !alive(pid),"it ended"); }
        server.terminal.close();
        // The next one is killed while it starts, so what it leaves is what CCC itself writes.
        const starting = t.terminal(made["가게 shop"],{env:{...before,GIT_CONFIG_GLOBAL:join(old,".gitconfig"),...windows ? {CODEX_HOME:join(old,".codex")} : {}}}); starting.enter("ccc agent serve");
        for (const end = Date.now() + 30000; !held; await delay(2)) { assert(Date.now() < end,"a server that starts holds its lock"); try { held = json(lockOf(old)); } catch { /* not yet, or half written */ } }
        kill(held.pid); await until(() => !alive(held.pid),"it ended"); assert.deepEqual(json(lockOf(old)),held); starting.close();
        // Windows moves no folder in which a program still works.
        if (windows) { for (const {pid} of t.programs()) kill(pid); await delay(2000); }
        const work = join(old,"일"), away = join(dirname(old),"stick"); renameSync(work,away);
        copy(old,t.home); mkdirSync(join(t.home,"work"));
        for (const name of ["가게 shop","블로그","지난 일"]) copy(join(away,name),join(t.home,"work",name));
        made.stick = away;
        // The new computer has nothing at the place of the old home. The tools wrote down whole paths.
        renameSync(old,join(dirname(old),"dead"));
    });
    await t.step("what the dead computer left names a program that runs here too",async () => {
        // The numbers of processes are given out anew, so one of them is somebody else's by now.
        for (const file of [state(t.home),owner(t.home)]) { const value = json(file); value.identity.pid = process.pid; writeFileSync(file,JSON.stringify(value)); }
        const lock = JSON.stringify({...held,pid:process.pid,processIdentity:{...held.processIdentity,pid:process.pid}});
        for (const file of [lockOf(t.home),join(t.home,".ccc/server/projects.json.lock")]) writeFileSync(file,lock);
    });
    if (windows) t.skip("other rights","Windows keeps no such rights with a file"); else await t.step("CCC says what the copy changed, with the command that helps",async () => {
        const terminal = t.terminal(t.home), first = await terminal.run("ccc agent serve"); console.log(first.text);
        assert.match(first.text,/Nothing is lost/); const command = /^ +(chmod .*)$/m.exec(first.text)[1];
        assert.equal((await terminal.run(command)).code,0); terminal.close();
    });
    await t.also("CCC starts on the new computer",async () => {
        server = await t.serve(t.home); page = await open(server.url); await row("나중에 올 것").getByText("폴더 없음").waitFor(); await look("02-new",2000);
        assert.doesNotMatch(server.terminal.screen(),/Background work/);
    });
    const dialog = page.locator("dialog[open]"), of = title => kept.sessions.find(s => s.title === title), go = async title => { await page.evaluate(h => { location.hash = h; },"#p/" + ids[of(title).project] + "/" + of(title).id); await page.locator("header").getByText(title,{exact:true}).first().waitFor(); };
    const press = (name, where = page) => where.getByRole("button",{name,exact:true}).first().click();
    await t.also("a talk of a folder that is not there yet says what to do",async () => {
        await go("다음 달 계획"); await press("대화 이어가기"); await page.getByText("옮겼다면 새 위치를 연결하세요").waitFor({timeout:5000}); await look("04-not-there"); await page.getByRole("button",{name:/닫기/}).last().click();
    });
    /** A part of the page of a project. A thread that is open covers them. */
    const part = async name => { const back = page.locator(".thread-open:visible [data-action=thread-list]"); if (await back.count()) await back.click(); await page.getByRole("tab",{name}).or(page.getByRole("button",{name,exact:true})).first().click(); };
    const connect = async (name, now = name) => {
        await row(name).locator("button").first().click(); await part("정보"); await look("05-" + name,500);
        await press("새 위치 연결"); await dialog.waitFor(); await look("06-" + name,500); await dialog.locator("input[name=path]").fill(join(t.home,"work",now)); await look("07-" + name,500);
        await dialog.locator("button[type=submit]").click(); await dialog.waitFor({state:"detached"}); await look("08-" + name);
        await until(async () => !await row(name).getByText("폴더 없음").count(),"it is there",5000);
    };
    for (const name of ["가게 shop","블로그"]) await t.also("a project is connected to its new folder: " + name,() => connect(name));
    /** Codex asks in which of both folders it should work, and then once whether it may. */
    const here = async () => {
        await until(async () => {
            const now = await t.screen(page);
            if (now.includes("Use current directory")) { await delay(300); await page.keyboard.press("2"); await delay(700); return false; }
            if (now.includes("Trust and continue")) { await delay(300); await page.keyboard.press("Enter"); await delay(700); return false; }
            return now.includes("Failed to resume session") || field().isVisible();
        },"Codex goes on, or says why not",15000); };
    for (const title of ["메뉴판 만들기","글 쓰기"]) await t.also("the talk goes on where it was: " + title,async () => {
        await go(title); await press("대화 이어가기");
        // Claude asks once about a folder that is new to it.
        await t.sees(page,"Trust this folder?"); await delay(300); await page.keyboard.press("ArrowDown"); await t.sees(page,/[❯>] Yes/); await page.keyboard.press("Enter");
        await field().waitFor(); await say(title + " 다음"); await look("09-" + title); assert.equal(await log().getByText("답: " + title,{exact:true}).count(),1);
    });
    await t.also("the talk with Codex goes on where it was",async () => {
        await go("사진 정리"); await press("대화 이어가기"); await here();
        // Codex 0.180 wrote down whole paths and finds no conversation of a home that had another name, also without CCC. CCC says what helps, and the user does just that.
        if (/Failed to resume session/.test(await t.screen(page))) {
            const told = page.locator(".thread-open:visible .ui-notice, .term:visible .ui-notice").filter({hasText:"예전 폴더 위치"}).first(); await told.waitFor({timeout:5000}); await look("10-codex");
            assert.doesNotMatch(await told.innerText(),/설치하세요/); const commands = (await told.locator(".ui-output").innerText()).trim().split("\n"), tool = join(t.home,".codex"), lists = () => readdirSync(tool,{recursive:true}).filter(name => /state_\d+\.sqlite$/.test(name)), had = lists();
            const terminal = t.terminal(t.home); for (const command of commands) { const {text,code} = await terminal.run(command); console.log(command + "\n" + text); assert.equal(code,0,command); } terminal.close();
            assert.equal(had.length,1); assert.equal(lists().length,1,"the list is kept"); assert.notDeepEqual(lists(),had);
            await press("대화 이어가기"); await here();
        }
        await field().waitFor(); await say("사진 정리 다음"); await look("10-codex-on"); assert.equal(await log().getByText("답: 사진 정리",{exact:true}).count(),1);
    });
    await t.also("what was said without CCC came along with its folder",async () => {
        const talk = (await everything()).talks.find(talk => talk.title === "터미널에서 한 말"); assert(talk,"the talk"); assert.equal(talk.folder,join(t.home,"work","블로그"));
        await row("블로그").locator("button").first().click(); await part("스레드"); await page.locator(".thread-list:visible").getByText("터미널에서 한 말").first().click(); await look("11-outside",1500);
        await log().getByText("답: 터미널에서 한 말").first().waitFor(); await say("새 자리에서 이어서"); await look("11-goes-on");
    });
    await t.also("the project that comes later is there again with its talk",async () => {
        copy(join(made.stick,"나중에 올 것"),join(t.home,"work","나중에 올 것")); await connect("나중에 올 것"); await go("다음 달 계획"); await log().getByText("답: 다음 달 계획",{exact:true}).waitFor();
    });
    await t.also("a folder that gets another name on this computer keeps its talks",async () => {
        // Windows moves no folder in which a program still works.
        if (windows) { for (const {id} of (await api("sessionList",{project:ids["블로그"]})).sessions.filter(s => s.state === "running")) { const own = {project:ids["블로그"],id,client:uuid()}; await api("sessionClaim",own); await api("sessionStop",own); } await delay(2000); }
        renameSync(join(t.home,"work","블로그"),join(t.home,"work","내 블로그")); await row("블로그").locator("button").first().click(); await row("블로그").getByText("폴더 없음").waitFor({timeout:10000});
        await connect("블로그","내 블로그"); await go("글 쓰기"); await log().getByText("답: 글 쓰기",{exact:true}).waitFor();
        const talk = (await everything()).talks.find(talk => talk.title === "터미널에서 또 한 말"); assert.equal(talk?.folder,join(t.home,"work","내 블로그"));
    });
    if (!small) t.skip("the disk is full","no small disk (DAILY_SMALL_DISK)");
    else await t.also("the disk is full while a project is connected and while CCC starts, and has room again",async () => {
        const full = join(small,"full"), list = join(t.home,".ccc/server/projects.json"), before = readFileSync(list,"utf8"); copy(join(made.stick,"가게 shop"),join(t.home,"work","가게 둘"));
        fill(full);
        try {
            await row("가게 shop").locator("button").first().click(); await part("정보"); await press("폴더 연결"); await dialog.locator("input[name=path]").fill(join(t.home,"work","가게 둘")); await dialog.locator("button[type=submit]").click(); await dialog.getByText("남은 공간과 폴더 권한을 확인하세요").waitFor({timeout:5000}); await look("12-full");
            assert.equal(readFileSync(list,"utf8"),before); await page.keyboard.press("Escape"); await server.stop();
            // What the server gave back at its end is taken too.
            fill(join(small,"rest")); const terminal = t.terminal(t.home), {text,code} = await terminal.run("ccc agent serve",10000); assert.notEqual(code,0); assert.match(text,/Check the free space/); terminal.close();
        } finally { rmSync(full); rmSync(join(small,"rest"),{force:true}); }
        server = await t.serve(t.home); await page.goto(server.url); await row("가게 shop").waitFor(); await look("13-room",2000);
    });
    await t.also("everything is there",async () => {
        const now = await everything(); await look("14-end");
        for (const p of kept.projects) assert.equal(now.projects.find(q => q.id === p.id)?.archived,p.archived,p.name);
        for (const s of kept.sessions) assert.equal(now.sessions.find(q => q.id === s.id)?.completed,s.completed,s.title);
        assert.deepEqual(now.rules.map(r => [r.name,r.enabled]),kept.rules.map(r => [r.name,r.enabled]));
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
},{on:process.env.DAILY_SMALL_DISK});
/** Leaves not one byte. */
function fill(path) {
    const file = openSync(path,"w");
    try { for (let size = 1 << 20; size; size >>= 1) for (const data = Buffer.alloc(size); ;) try { writeSync(file,data); } catch (error) { if (error.code !== "ENOSPC") throw error; break; } }
    finally { closeSync(file); }
}
