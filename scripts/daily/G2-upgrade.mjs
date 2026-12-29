// G2: the CCC that is installed now is used, then replaced by this one while sessions run, and at the end put back once.
//   DAILY_EARLIER=<claude-code-container-….tgz of the earlier version>, installed with npm
//   DAILY_EARLIER_CHECKOUT=<checkout of the earlier version, built>: on a Windows machine of GitHub also the `ccc` command, which lies there in an older form
//   DAILY_EARLIER_SETUP=<CCC-Test-Setup-….exe of the earlier version> DAILY_SETUP=<that of this one>: the app on Windows, with its installer
// The data is filled in with the requests of the page, because the pages of two versions differ. What a person sees afterwards is looked at in the page.
import { strict as assert } from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as claudeModel from "../real-tests/fixtures/claude-model.mjs";
import { alive, delay, task, until, windows } from "./kit.mjs";
import { windowsApp } from "./windows-app.mjs";
import { windowsCommandBefore } from "./windows-command-before.mjs";

const uuid = () => crypto.randomUUID(), earlier = process.env.DAILY_EARLIER_SETUP ?? process.env.DAILY_EARLIER, setups = !!process.env.DAILY_EARLIER_SETUP, example = join(dirname(fileURLToPath(import.meta.url)),"../../packages/plugin-sdk/example");
const step = (id, type, input = {}, more = {}) => ({id,type,input,...more}), draft = (trigger, ...steps) => ({trigger,limit:1,steps});
await task("G2","설치된 버전에서 새 버전으로",async t => {
    if (!earlier) return t.skip("all","DAILY_EARLIER names no package of an earlier version");
    // Off by default for now. Who turned it on has rules.
    t.env.CCC_AUTOMATION = "1";
    // A proxy that the tools in a container need to be installed.
    if (process.env.DAILY_PROXY) Object.assign(t.env,{HTTPS_PROXY:process.env.DAILY_PROXY,https_proxy:process.env.DAILY_PROXY,NO_PROXY:"localhost,127.0.0.1",no_proxy:"localhost,127.0.0.1"});
    // On Windows the files of a running program can't be replaced: the installer puts each version into a folder of its own, and so does this.
    const place = pack => join(t.home,windows && pack === earlier ? "npm-earlier" : "npm"), bin = pack => windows ? place(pack) : join(place(pack),"bin"), path = Object.keys(t.env).find(n => n.toUpperCase() === "PATH"), shared = process.env.DAILY_CCC, app = setups && windowsApp(t,"G2"), command = windows && process.env.GITHUB_ACTIONS && process.env.DAILY_EARLIER_CHECKOUT && windowsCommandBefore(t,process.env.DAILY_EARLIER_CHECKOUT);
    const present = setups ? process.env.DAILY_SETUP : join(shared,readdirSync(shared).find(f => f.endsWith(".tgz")));
    const usual = t.env[path];
    // The process of the server is started by its file, as the desktop app does it.
    const program = pack => join(place(pack),windows ? "" : "lib","node_modules/claude-code-container/dist/system/composition/server-process.js");
    const install = pack => {
        const net = Object.fromEntries(["HTTPS_PROXY","HTTP_PROXY","NO_PROXY","NODE_EXTRA_CA_CERTS","npm_config_cache"].filter(n => process.env[n]).map(n => [n,process.env[n]]));
        const r = spawnSync(windows ? "npm.cmd" : "npm",["install","--global","--prefix",place(pack),"--allow-scripts=node-pty",pack].map(a => windows && a.includes(" ") ? `"${a}"` : a),{env:{...t.env,...net},encoding:"utf8",shell:windows});
        assert.equal(r.status,0,r.stdout + r.stderr);
        t.env[path] = bin(pack) + delimiter + usual;
    };
    const check = pack => { const r = spawnSync(process.execPath,[program(pack),"check"],{env:t.env,encoding:"utf8"}); try { return JSON.parse(r.stdout.trim().split("\n").at(-1)); } catch { return {error:r.stderr.trim()}; } };

    const shop = t.folder("가게 shop",{files:{"읽어보기.md":"# 가게\n","훅.mjs":"console.log('훅');\n"}}), blog = t.folder("블로그",{git:true}), past = t.folder("지난 일",{git:true});
    t.git(shop,"init","-q","-b","main"); mkdirSync(join(shop,"훅들")); writeFileSync(join(shop,"훅들/pre-commit"),"#!/bin/sh\necho ran >> .git/hook-ran\n",{mode:0o755});
    t.git(shop,"add","-A"); t.git(shop,"commit","-qm","처음"); t.git(shop,"config","core.hooksPath","훅들");
    const copy = join(t.home,"가게 shop--메뉴"); t.git(shop,"worktree","add","-q","-b","메뉴",copy);
    const notes = join(t.home,"내 메모"); cpSync(example,notes,{recursive:true});
    t.settleClaude(shop,blog,past,copy); t.settleCodex(shop,blog,past,copy);
    const settings = join(t.home,".claude.json"); writeFileSync(settings,JSON.stringify({...JSON.parse(readFileSync(settings,"utf8")),oauthAccount:{accountUuid:"first",organizationUuid:"stand-in",emailAddress:"hong@example.com"}}));

    let server, page, tab;
    const {open} = setups ? {} : await t.browser(), api = async (action, input = {}) => {
        const r = await fetch(server.url + "/api",{method:"POST",headers:{"Content-Type":"application/json",/* An installation blocks this program for longer than the server keeps a connection. */ Connection:"close",Origin:new URL(server.url).origin},body:JSON.stringify({action,...input})}).catch(e => { throw new Error(action + ": " + e.message + " " + e.cause?.message); }), value = await r.json();
        if (!r.ok) throw Object.assign(new Error(action + ": " + value.code + " " + value.message),{code:value.code});
        return value;
    };
    const start = (project, runtime, more = {}) => api("sessionStart",{project,environment:"local",runtime,client:uuid(),cols:100,rows:30,requestId:uuid(),...more});
    const read = (project, id) => api("talkRead",{project,session:id,wait:0}), has = (talk, words) => JSON.stringify(talk.entries).includes(words);
    const say = async (project, id, words, answer = "답: " + words) => { await until(async () => (await read(project,id)).listens,"it listens",60000); await api("talkSay",{project,session:id,requestId:uuid(),text:words}); if (answer) await until(async () => has(await read(project,id),answer),answer); };
    const list = async project => (await api("sessionList",{project})).sessions;
    const ids = {}, kept = {};
    /** Everything that a user could miss, without the times. */
    async function all() {
        const projects = (await api("projectList",{archived:true})).projects, out = {projects:projects.map(p => ({name:p.name,archived:!!p.archived,trusted:!!p.trusted,folders:p.checkouts.map(c => c.path)}))};
        out.sessions = (await Promise.all(projects.map(async p => (await list(p.id)).map(s => ({project:p.name,id:s.id,title:s.title,state:s.state,completed:!!s.completed,runtime:s.refs?.runtime}))))).flat().sort((a,b) => a.id < b.id ? -1 : 1);
        out.automations = (await api("automationList")).rules.map(r => ({name:r.name,enabled:r.enabled,open:r.open,trouble:r.trouble}));
        out.plugins = (await api("pluginList")).plugins?.map(p => ({id:p.id,state:p.state,enabled:p.enabled}));
        out.accounts = (await api("accountList"));
        out.threads = await api("threadRead",{project:ids.shop});
        out.points = await api("gitPointList",{project:ids.shop}).catch(e => String(e));
        out.home = await api("dashboardRead").catch(e => e.code);
        return out;
    }
    const keep = (name, value) => writeFileSync(join(process.env.DAILY_OUT,`G2-${process.platform}-${name}.json`),JSON.stringify(value,null,1));
    const steady = async (what, body) => { try { return await body(); } catch (error) { throw new Error(what + ": " + error.message,{cause:error}); } };

    if (command) await t.step("the `ccc` command of long ago is there, with an open session",() => command.begin());
    await t.step("the earlier version is installed and starts",async () => {
        if (setups) { await app.first(earlier); page = await app.open(); server = {url:t.server().url}; }
        else { install(earlier); server = await t.serve(shop); page = await open(server.url); }
    });
    await t.step("a week of work: projects, talks, a thread, a copy, automations, a plugin, an account",async () => {
        for (const [name,folder] of [["shop",shop],["blog",blog],["past",past]]) ids[name] = (await api("projectOpen",{path:folder})).id;
        await api("projectTrust",{project:ids.shop,trusted:true});
        await api("checkoutConnect",{project:ids.shop,path:copy});
        for (const [name,tool,project,words] of [["claude","claude","shop","메뉴판 만들기"],["codex","codex","shop","사진 정리"],["other","claude","blog","글 쓰기"],["archived","claude","shop","끝난 일"],["ended","claude","shop","닫은 일"],["old","codex","past","옛날 일"],["ask","claude","shop","묻는 일"]])
            { ids[name] = (await start(ids[project],tool)).id; await say(ids[project],ids[name],words); }
        await api("sessionRename",{project:ids.shop,session:ids.codex,title:"여름 사진 📷"});
        await api("sessionComplete",{project:ids.shop,id:ids.archived,completed:true});
        for (const [name,project] of [["ended","shop"],["old","past"]]) { const own = {project:ids[project],id:ids[name],client:uuid()}; await api("sessionClaim",own); await api("sessionStop",own); await until(async () => (await list(ids[project])).find(s => s.id === ids[name])?.state !== "running",name + " ends"); }
        await api("projectArchive",{project:ids.past,archived:true});
        const main = await api("threadSay",{project:ids.shop,tool:"claude",text:"메인에서 인사",here:true,requestId:uuid()}); ids.main = main.session;
        await until(async () => has(await read(ids.shop,ids.main),"답: "),"the main session answers",60000);
        ids.shell = (await start(ids.shop,"shell")).id;
        const typed = {project:ids.shop,id:ids.shell,client:uuid()}; await api("sessionClaim",typed);
        await api("sessionInput",{...typed,data:windows ? 'for /l %n in (1,1,1000000) do @(echo %n>"%USERPROFILE%\\count" & ping -n 2 127.0.0.1 >nul)\r' : "KEEP=살아있음; n=0; while [ $n -lt 100000 ]; do n=$((n+1)); echo $n > \"$HOME/count\"; sleep 0.2; done\r"});
        const make = async (name, content) => { const {id,revision} = await api("automationCreate",{requestId:uuid(),name,project:ids.shop,draft:content}); await api("automationActivate",{rule:id,revision}); return id; };
        ids.asking = await make("배포 확인",draft({type:"manual",settings:{}},step("ask","ask",{question:"배포할까요?",choices:[{id:"yes",label:"예"},{id:"no",label:"아니요"}]})));
        ids.timed = await make("아침 정리",draft({type:"schedule",settings:{zone:"Asia/Seoul",time:"09:00",days:[1,2,3,4,5]}},step("note","transform",{text:"아침"})));
        ids.hook = await make("외부 알림",draft({type:"webhook",settings:{}},step("note","transform",{text:"{{text}}"}))); kept.webhook = await api("automationWebhook",{rule:ids.hook});
        ids.event = await make("세션이 끝나면",draft({type:"event",settings:{event:"session.ended"}},step("note","transform",{text:"끝"}))).catch(e => t.note("event automation: " + e.message));
        await api("automationStart",{rule:ids.asking,requestId:uuid()});
        await api("accountApply",{requestId:uuid(),stamp:(await api("accountPreview",{change:{kind:"create",profile:"company"}})).stamp,change:{kind:"create",profile:"company"}});
        const folder = join(t.home,".ccc/profiles/company"); mkdirSync(join(folder,"claude"),{recursive:true}); writeFileSync(join(folder,"claude/.credentials.json"),"{}",{mode:0o600});
        writeFileSync(join(folder,"claude.json"),JSON.stringify({oauthAccount:{accountUuid:"third",organizationUuid:"stand-in",emailAddress:"lee@example.com"}}),{mode:0o600});
    });
    // One session of each kind in a container, if this computer has an engine with the image of CCC.
    const engine = spawnSync("docker",["image","inspect","ccc"],{env:t.env}).status === 0;
    const boxes = () => execFileSync("docker",["ps","-a","--format","{{.ID}} {{.Names}} {{.State}}"],{env:t.env,encoding:"utf8"}).trim();
    if (!engine) t.skip("containers","no Docker with the image of CCC"); else await t.step("a shell and a talk with Claude in a container",async () => {
        const terminal = t.terminal(blog); const {code,text} = await terminal.run("ccc pwd",240000); assert.equal(code,0,text); terminal.close();
        const inside = "/project/" + /ccc-(\S+)/.exec(boxes())[1], profile = join(t.home,".ccc/profiles/default");
        writeFileSync(join(profile,"claude.json"),JSON.stringify(claudeModel.settled(inside))); mkdirSync(join(profile,"claude"),{recursive:true}); writeFileSync(join(profile,"claude/settings.json"),JSON.stringify({skipDangerousModePermissionPrompt:true}));
        // The page prepares the container before a session.
        const inBox = async tool => { const known = (await list(ids.blog)).map(s => s.id); await t.session(page,"블로그",tool,"docker"); return until(async () => (await list(ids.blog)).find(s => !known.includes(s.id))?.id,tool + " in the container",120000); };
        ids.boxShell = await inBox("shell");
        const typed = {project:ids.blog,id:ids.boxShell,client:uuid()}; await until(async () => (await list(ids.blog)).find(s => s.id === ids.boxShell)?.state === "running","the shell in the container",120000); await delay(4000); await api("sessionClaim",typed); await api("sessionInput",{...typed,data:"echo 안에서 > ~/kept; while sleep 0.2; do date +%s%N > count; done\r"});
        ids.boxClaude = await inBox("claude"); await say(ids.blog,ids.boxClaude,"컨테이너에서 인사");
        await until(() => existsSync(join(blog,"count")),"the loop in the container");
        kept.boxes = boxes(); t.note("containers before: " + kept.boxes);
    });
    const press = (name, where = page) => where.getByRole("button",{name,exact:true}).click(), dialog = page.locator("dialog[open]"), card = page.locator('.plugin-card[data-id="notes"]');
    await t.also("a plugin is added in the page",async () => {
        await page.locator("#settings").click(); await page.locator(".sections").getByText("플러그인",{exact:true}).click();
        await press("플러그인 추가"); await dialog.getByRole("tab",{name:"폴더"}).click(); await dialog.getByLabel("폴더의 전체 경로").fill(notes); await press("추가",dialog);
        await card.getByText("모든 프로젝트",{exact:true}).click(); await press("확인하고 켜기",card); await card.getByText("사용 중",{exact:true}).waitFor();
    });
    const go = async (project, id) => { await page.evaluate(hash => { location.hash = hash; },"#p/" + ids[project] + "/" + ids[id]); await page.locator(".term:visible").first().waitFor(); };
    const field = () => page.locator(".term:visible").getByLabel("세션에 할 말").first();
    await t.step("words that are not sent, and a question and a long answer that are open",async () => {
        await go("shop","claude"); await field().fill("쓰다 만 글"); await delay(1500);
        await t.picture(page,"1-before");
        const git = await api("gitStatus",{project:ids.shop,checkout:(await api("projectList")).projects.find(p => p.id === ids.shop).checkouts[0].id}); keep("git",git);
        const at = {project:ids.shop,checkout:(await api("projectList")).projects.find(p => p.id === ids.shop).checkouts[0].id}; kept.at = at; await api("gitTrust",{...at,id:git.untrusted.id}); assert.equal((await api("gitStatus",at)).untrusted,undefined);
        await api("talkSay",{project:ids.shop,session:ids.ask,requestId:uuid(),text:"명령 하나 실행해 줘"}); await until(async () => (await read(ids.shop,ids.ask)).asks?.length,"the question of Claude");
        await api("talkSay",{project:ids.blog,session:ids.other,requestId:uuid(),text:"오래 걸리는 일"}); await delay(600);
        await api("talkSay",{project:ids.blog,session:ids.other,requestId:uuid(),text:"그다음 일"});
        kept.before = await all(); keep("before",kept.before); kept.url = server.url; kept.owner = t.owner().identity.pid; kept.server = t.server().identity.pid;
    });
    const count = () => Number(readFileSync(join(t.home,"count"),"utf8"));
    async function change(pack, name) {
        install(pack);
        const answer = check(pack); t.note(name + " says before it starts: " + JSON.stringify(answer));
        return answer;
    }
    const replace = async () => {
        const pid = t.server().identity.pid; await api("systemStop"); await until(() => !alive(pid),"the server ends",10000);
        await delay(500); server.terminal.close(); server = await t.serve(shop);
    };
    /** The user starts the setup while the app is open, and looks at the app afterwards. */
    const over = async (setup, name) => { await app.over(setup,name); page = await app.open(name); server = {url:t.server().url}; };
    const compare = (before, after) => {
        const lines = [];
        for (const key of Object.keys(before)) { const [a,b] = [before[key],after[key]].map(v => Array.isArray(v) ? v.map(x => JSON.stringify(x)) : [JSON.stringify(v)]); for (const x of a) if (!b.includes(x)) lines.push("- " + key + " " + x); for (const x of b) if (!a.includes(x)) lines.push("+ " + key + " " + x); }
        return lines.join("\n");
    };
    await t.step("the new version is installed over it while everything runs, and takes over",async () => {
        if (setups) { await over(present,"update"); assert.notEqual(t.server().identity.pid,kept.server,"the new server took over"); return; }
        const answer = await change(present,"the new version");
        assert.deepEqual([answer.owner,answer.state],["reachable","readable"]);
        await replace();
    });
    await t.also("the files of the terminals",() => {
        const dir = join(t.home,".ccc/server/pty"); console.log("PTY " + readdirSync(dir,{recursive:true}).join(" ")); console.log("OWNER " + kept.owner + " now " + t.owner().identity.pid);
        const at = join(process.env.LOCALAPPDATA ?? "","x"); void at;
        console.log("CONSOLES " + spawnSync("powershell.exe",["-NoProfile","-Command","Get-CimInstance Win32_Process | Where-Object { $_.Name -in 'OpenConsole.exe','conhost.exe','node.exe','CCC.exe' } | ForEach-Object { $_.Name + ' ' + $_.ProcessId + ' of ' + $_.ParentProcessId + ' ' + $_.ExecutablePath }"],{encoding:"utf8"}).stdout);
    });
    await t.also("the open page finds the new server by itself and keeps the words",async () => {
        if (setups) { await go("shop","claude"); await delay(2000); await t.picture(page,"2-app-again"); t.note("words after the update of the app: " + JSON.stringify(await field().inputValue())); return; }
        await delay(6000); await t.picture(page,"2-same-page"); t.note("same address: " + (server.url === kept.url));
        assert.equal(await field().inputValue(),"쓰다 만 글");
    });
    if (command) await t.also("the command of long ago is as before, and a new one is installed while its session is open",async () => {
        await command.untouched(); await command.present("the new command");
        t.note("the new command beside the app: " + (r => (r.stdout + r.stderr).trim().slice(0,600))(command.ccc("agent","list")));
    });
    await t.also("every project, talk, automation, plugin and account is there",async () => {
        kept.after = await all(); keep("after",kept.after); const diff = compare(kept.before,kept.after); writeFileSync(join(process.env.DAILY_OUT,"G2-diff.txt"),diff); console.log(diff.slice(0,5000));
        const known = new Map(kept.after.sessions.map(s => [s.id,s])); for (const s of kept.before.sessions) { assert(known.has(s.id),"session " + s.title); assert.equal(known.get(s.id).state,s.state,s.title); assert.equal(known.get(s.id).title,s.title); }
        assert.deepEqual(kept.after.projects,kept.before.projects);
        assert.deepEqual(kept.after.automations.map(a => a.name),kept.before.automations.map(a => a.name));
    });
    await t.also("the running sessions are the same ones, and the shell counts on",async () => {
        assert.equal(t.owner().identity.pid,kept.owner); const n = count(); await until(() => count() > n,"the shell counts on",5000);
        for (const [project,name,words] of [["shop","claude","메뉴판 만들기"],["shop","codex","사진 정리"],["shop","main","메인에서 인사"],["blog","other","글 쓰기"],["shop","archived","끝난 일"],["shop","ended","닫은 일"],["past","old","옛날 일"]]) assert(has(await steady(name,() => read(ids[project],ids[name])),words),name + " has its talk");
    });
    await t.also("the long answer and the message after it arrive once",async () => { await until(async () => has(await read(ids.blog,ids.other),"답: 그다음 일"),"the next answer",30000); assert.equal(t.said.claude.filter(s => s.text.includes("그다음 일")).length,1); });
    await t.also("the question of Claude is still open and can be answered",async () => {
        const [ask] = (await read(ids.shop,ids.ask)).asks; assert(ask,"the question"); await api("talkAnswer",{project:ids.shop,session:ids.ask,id:ask.id,allow:true}); await until(() => existsSync(join(shop,"made-by-claude")),"the command runs");
    });
    await t.also("running sessions take more words",async () => { for (const [project,name] of [["shop","claude"],["shop","codex"],["shop","main"]]) await steady(name,() => say(ids[project],ids[name],"업데이트한 뒤 " + name)); });
    await t.also("an ended talk goes on",async () => { const next = await start(ids.shop,"claude",{resumeOf:ids.ended}); ids.resumed = next.id; await say(ids.shop,next.id,"다시 하자"); assert(has(await read(ids.shop,next.id),"닫은 일")); });
    await t.also("the automations work: the open question, a start, the address from outside",async () => {
        const detail = await api("automationRead",{rule:ids.asking}); keep("rule",detail);
        const {url,secret} = kept.webhook, r = await fetch(url,{method:"POST",headers:{Authorization:"Bearer " + secret,"X-CCC-Delivery":"1"},body:'{"text":"안녕"}'}); assert.equal(r.status,202);
        const runs = await api("automationRuns",{rule:ids.asking}).catch(e => e.message); keep("runs",runs);
    });
    await t.also("a hook that was allowed by its place is asked about once, now with its content",async () => {
        const now = await api("gitStatus",kept.at); if (now.untrusted) { assert.match(now.untrusted.commands.join("\n"),/hook-ran/); await go("shop","claude"); await page.getByRole("button",{name:/^변경/}).first().click(); await delay(2000); await t.picture(page,"6-hook");
            // The page is still the one of the earlier version, whose files are gone. It has to say what to do.
            if (await page.getByText("페이지를 새로고침하세요").isVisible()) t.problems.splice(0,t.problems.length,...t.problems.filter(p => !p.includes("404")));
            t.note("asked about the hook once more, with its content"); await api("gitTrust",{...kept.at,id:now.untrusted.id}); }
        assert.equal((await api("gitStatus",kept.at)).untrusted,undefined);
    });
    if (engine) await t.also("the sessions in the container go on, and take words",async () => {
        assert.equal(boxes(),kept.boxes); const read1 = readFileSync(join(blog,"count"),"utf8"); await delay(1000); assert.notEqual(readFileSync(join(blog,"count"),"utf8"),read1);
        await say(ids.blog,ids.boxClaude,"업데이트한 뒤 안에서");
    });
    if (engine) await t.also("another session in that container, while the old ones run",async () => {
        await page.reload(); await delay(2000); await t.session(page,"블로그","shell","docker").catch(e => t.note("dialog stays: " + e.message.split("\n")[0])); await delay(15000); await t.picture(page,"box-1-while-running"); t.note("dialog: " + (await page.locator("dialog[open]").textContent({timeout:1000}).catch(() => "")));
        await page.keyboard.press("Escape");
        for (const name of ["boxShell","boxClaude"]) { const own = {project:ids.blog,id:ids[name],client:uuid()}; await api("sessionClaim",own); await api("sessionStop",own); }
        await delay(8000); t.note("containers after the sessions ended: " + boxes());
        for (const s of (await list(ids.blog)).filter(s => s.state === "running" && s.refs?.environment === "docker")) { const own = {project:ids.blog,id:s.id,client:uuid()}; await api("sessionClaim",own).catch(() => undefined); await api("sessionStop",own).catch(() => undefined); }
        await delay(3000); await t.session(page,"블로그","shell","docker").catch(e => t.note("dialog stays: " + e.message.split("\n")[0])); await delay(15000); await t.picture(page,"box-2-after"); t.note("dialog: " + (await page.locator("dialog[open]").textContent({timeout:1000}).catch(() => ""))); t.note("containers: " + boxes());
        // Switched off meanwhile, as after a restart of the computer.
        for (const s of (await list(ids.blog)).filter(s => s.state === "running" && s.refs?.environment === "docker")) { const own = {project:ids.blog,id:s.id,client:uuid()}; await api("sessionClaim",own).catch(() => undefined); await api("sessionStop",own).catch(() => undefined); }
        execFileSync("docker",["stop","-t","2",boxes().split(" ")[0]],{env:t.env}); await delay(1500); void t.session(page,"블로그","shell","docker").catch(() => undefined);
        await dialog.getByText("그대로 두었습니다").waitFor({timeout:30000}); await t.picture(page,"box-3-stopped");
        const old = boxes().split(" ")[0]; await press("컨테이너 교체",dialog); await delay(3000); await t.picture(page,"box-4-question"); t.note("question: " + (await dialog.last().textContent())); assert.equal(boxes().split(" ")[0],old,"nothing is removed before the yes");
        await dialog.last().locator("button").filter({hasText:/교체/}).last().click(); await until(() => { const [id,,state] = boxes().split(" "); return id && id !== old && state === "running"; },"the new container",120000); await delay(4000); await t.picture(page,"box-5-replaced");
        t.note("containers: " + boxes());
    });
    await t.also("pictures of what a person sees",async () => {
        await page.reload(); await delay(2500); await t.picture(page,"3-reloaded");
        t.note("words after a reload: " + JSON.stringify(await field().inputValue().catch(() => "no field")));
        await page.locator(".tree .home, .tree button, aside button").getByText("홈",{exact:true}).first().click(); await delay(1500); await t.picture(page,"4-home");
        await page.locator(".tree .project",{hasText:"가게 shop"}).click(); await delay(1500); await t.picture(page,"5-project");
        for (const name of ["자동화","플러그인","계정"]) { await page.locator("#settings").click(); await page.locator(".sections, .tree").getByText(name,{exact:true}).first().click({timeout:3000}).catch(() => t.note("no " + name + " in the settings")); await delay(1200); await t.picture(page,"6-" + name); }
    });
    await t.step("back to the earlier version",async () => {
        if (setups) {
            kept.forward = await all(); const pid = t.server().identity.pid; await over(earlier,"back");
            t.note("the app of the earlier version " + (t.server().identity.pid === pid ? "keeps the newer server" : "started its own server")); return;
        }
        const answer = await change(earlier,"the earlier version");
        kept.forward = await all(); keep("forward",kept.forward);
        kept.refused = answer.state !== "readable" || !["reachable","absent"].includes(answer.owner);
        await replace();
    });
    await t.also("the earlier version shows what it can, and says what it cannot read",async () => {
        await delay(3000); await page.goto(server.url); await delay(3000); await t.picture(page,"7-back");
        for (const action of ["projectList","automationList","pluginList","accountList","dashboardRead","inboxList"]) await api(action).then(v => t.note("back, " + action + ": ok"),e => t.note("back, " + action + ": " + e.message));
        for (const [project,name] of [["shop","claude"],["shop","codex"],["shop","main"],["blog","other"],["shop","resumed"],["shop","shell"]]) await (name === "shell" ? list(ids.shop) : read(ids[project],ids[name])).then(v => t.note("back, " + name + ": ok, listens " + v.listens),e => t.note("back, " + name + ": " + e.message));
        const n = count(); await until(() => count() > n,"the shell counts on",5000);
        await say(ids.shop,ids.claude,"되돌린 뒤").then(() => t.note("back, words arrive"),e => t.note("back, words: " + e.message));
        await page.locator(".tree .project",{hasText:"가게 shop"}).click(); await delay(1500); await t.picture(page,"8-back-project");
        const files = execFileSync(process.execPath,["-e",`const fs=require("fs"),p=require("path");const w=d=>fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?w(p.join(d,e.name)):/\\.json\\.v\\d+$/.test(e.name)?[p.join(d,e.name)]:[]);console.log(w(process.argv[1]).join("\\n"))`,join(t.home,".ccc/server")],{encoding:"utf8"}); t.note("backups: " + files.replaceAll(t.home,"~").trim().split("\n").join(", "));
    });
    if (command) await t.also("the earlier command can be installed again",() => command.back());
    await t.step("and to the new one again, with nothing lost",async () => {
        if (setups) await over(present,"forward"); else { await change(present,"the new version again"); await replace(); }
        const again = await all(); keep("again",again); const diff = compare(kept.forward,again); console.log(diff.slice(0,4000));
        for (const s of kept.forward.sessions) assert(again.sessions.some(x => x.id === s.id),"session " + s.title);
        assert.deepEqual(again.automations.map(a => [a.name,a.enabled]),kept.forward.automations.map(a => [a.name,a.enabled]));
    });
    if (command) await t.also("the new command comes again, and the oldest one goes once its session has ended",async () => { await command.present("the new command again"); await command.after(); });
    await t.also("the running sessions are still the same ones at the end",async () => {
        assert.equal(t.owner().identity.pid,kept.owner); const n = count(); await until(() => count() > n,"the shell counts on",5000);
        await say(ids.shop,ids.claude,"마지막 말");
    });
});
