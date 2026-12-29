// G47: the next update of somebody who has worked for days with an earlier CCC: projects, conversations of Claude and Codex, a copy of a branch, an automation and
// words that were not sent. The new version is installed over it while `ccc` is open in a terminal and a session on the page. Then once back to the earlier version.
//   DAILY_EARLIER=<claude-code-container-….tgz of the earlier version>, or DAILY_OLD=<prefix>/bin/ccc with that package in the prefix
//   DAILY_EARLIER_CHECKOUT=<checkout of the earlier version after npm ci>: on Windows, where the installer from source is used, because npm cannot replace the files of a
//   running program. That installer writes the PATH of the user, so it runs only on a machine of GitHub.
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { settled } from "../real-tests/fixtures/claude-model.mjs";
import { cleanUp, containers, engine } from "./containers.mjs";
import { gitOf } from "./git-page.mjs";
import { alive, delay, task, until, windows } from "./kit.mjs";

const packed = prefix => { try { const name = readdirSync(prefix).find(f => f.endsWith(".tgz")); return name && join(prefix,name); } catch { return undefined; } };
const earlier = windows ? process.env.GITHUB_ACTIONS && process.env.DAILY_EARLIER_CHECKOUT : process.env.DAILY_EARLIER ?? (process.env.DAILY_OLD && packed(dirname(dirname(process.env.DAILY_OLD)))), present = windows ? resolve(import.meta.dirname,"../..") : packed(process.env.DAILY_CCC);
await task("G47","쓰던 CCC에 다음 판을 설치하고 이어서 쓰기",async t => {
    if (!earlier) return t.skip("all","no earlier version (DAILY_EARLIER, on Windows DAILY_EARLIER_CHECKOUT)");
    const boxed = engine !== "none";
    if (boxed) { t.env.CCC_RUNTIME = engine; t.after(() => cleanUp(t.home)); }
    t.env.CCC_AUTOMATION = "1";
    delete t.env.DISPLAY; delete t.env.WAYLAND_DISPLAY;
    const prefix = windows ? join(t.env.LOCALAPPDATA,"Programs/ccc") : join(t.home,"npm"), path = Object.keys(t.env).find(n => n.toUpperCase() === "PATH"), files = {"mise.toml":"[tools]\n","읽어보기.md":"# 가게\n"};
    t.env[path] = (windows ? prefix : join(prefix,"bin")) + delimiter + t.env[path];
    const shop = t.folder("shop",{git:true,files}), blog = t.folder("blog",{git:true,files}), copy = join(t.home,"shop--new-menu");
    t.settleClaude(shop,blog,copy); t.settleCodex(shop,blog,copy);
    // How this computer reaches the registry of npm is its own business.
    const network = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(npm_config_|HTTPS?_PROXY$|NO_PROXY$|NODE_EXTRA|SSL_CERT)/i.test(name)));
    const user = t.terminal(t.home,{env:network});
    const install = async pack => {
        if (windows) {
            const child = spawn(process.execPath,["scripts/install.js","--skip-image"],{cwd:pack,env:{...process.env,LOCALAPPDATA:t.env.LOCALAPPDATA},windowsHide:true}); let said = "";
            for (const from of [child.stdout,child.stderr]) from.on("data",data => { said += data; });
            assert.equal(await new Promise(done => child.on("close",done)),0,said); return;
        } const {text,code} = await user.run(`npm install --global --prefix "${prefix}" --allow-scripts=node-pty "${pack}"`,300000); assert.equal(code,0,text); };
    const log = (what, text) => console.log("--- " + what + "\n" + text);

    await t.step("the earlier version is installed",() => install(earlier));
    if (boxed) await t.step("ccc was used in this folder before",async () => {
        const {text,code} = await t.terminal(shop).run("ccc pwd",120000); assert.equal(code,0,text);
        const inside = /^\/project\/\S+$/m.exec(text)[0], profile = join(t.home,".ccc/profiles/default"), file = join(profile,"claude.json");
        mkdirSync(join(profile,"claude"),{recursive:true});
        writeFileSync(file,JSON.stringify({...existsSync(file) ? JSON.parse(readFileSync(file,"utf8")) : {},...settled(inside)}));
        writeFileSync(join(profile,"claude/settings.json"),JSON.stringify({permissions:{defaultMode:"default"},skipDangerousModePermissionPrompt:true}));
    });
    let server = await t.step("ccc agent serve shows an address",() => t.serve(shop));
    const {open} = await t.browser(), page = await open(server.url), dialog = page.locator("dialog[open]"); let shots = 0;
    /** Back at the earlier server, the page of the newer version stays open until it is loaded again. It asks for what that server does not have yet. */
    const notYet = []; let isNewer = false;
    page.on("response",async r => {
        const status = r.status(), path = new URL(r.url()).pathname.replace(/[a-f0-9]{48}/,"…"); if (status !== 404 && status !== 500) return;
        const asked = r.request().postData(), said = await r.text().catch(String); log("answer " + status + " " + path,(asked ?? "") + "\n" + said);
        if (isNewer && (status === 404 ? path.endsWith(".js") : said.includes('"bad-request"'))) notYet.push({status,what:asked ? JSON.parse(asked).action : path});
    });
    const shot = async name => { await delay(500); await t.picture(page,String(++shots).padStart(2,"0") + "-" + name); };
    const project = name => page.locator(".tree .project").filter({hasText:name}).first(), press = (name, where = page) => where.getByRole("button",{name,exact:typeof name === "string"}).first().click();
    const term = page.locator(".term:visible"), field = term.getByLabel("세션에 할 말").first(), talk = page.getByRole("log",{name:"대화"}).filter({visible:true}).first();
    const main = page.getByLabel("메인 대화",{exact:true}).first(), mainField = main.getByRole("textbox").first(), mainTalk = main.getByRole("log",{name:"대화"});
    const answered = (text, where = talk, timeout = 20000) => where.getByText("답: " + text,{exact:true}).waitFor({timeout});
    const say = async (text, where = field, inside = talk) => { await where.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); await answered(text,inside); };
    /** The CCC of 28 December opens Codex as a terminal. */
    const asTalk = async () => { const button = page.getByRole("button",{name:"대화로 보기",exact:true}); await field.or(button).filter({visible:true}).first().waitFor(); if (await button.isVisible()) await button.click(); await field.waitFor(); };
    const sessions = () => page.evaluate(async () => {
        const api = body => fetch(location.pathname.replace(/\/$/,"") + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}).then(r => r.json()), {projects} = await api({action:"projectList"});
        return (await Promise.all(projects.map(async p => (await api({action:"sessionList",project:p.id})).sessions.map(s => ({project:p.name,id:s.id,title:s.title,state:s.state,runtime:s.refs?.runtime,environment:s.refs?.environment,pid:s.pid}))))).flat();
    });
    const at = {}, go = async name => { await page.evaluate(hash => { location.hash = hash; },at[name]); await page.locator(".term:visible").first().waitFor(); };
    const here = async name => { at[name] = await until(() => page.evaluate(() => /\/[0-9a-f-]{36}/.test(location.hash) && location.hash),"the address of " + name); };

    await t.step("CCC works on this computer",async () => {
        await press("계정 및 설정"); await page.getByText("고급",{exact:true}).first().click(); await press("실행 환경");
        await page.getByRole("combobox",{name:"모든 프로젝트"}).click(); await page.getByRole("option",{name:/이 컴퓨터/}).click();
    });
    await t.step("days of work: Claude, Codex, a talk that was closed, a copy of a branch",async () => {
        for (const [name,tool] of [["claude","claude"],["codex","codex"],["closed","claude"]]) { await t.session(page,"shop",tool); await asTalk(); await say("며칠 전 " + name); await here(name); }
        const git = await gitOf(page,"shop"); await git.menu("shop","새 작업 사본"); await git.sheet.locator("input").first().fill("new-menu"); await git.press("만들기").click(); await git.done(); await git.row("shop--new-menu").waitFor(); await git.rest();
        await t.session(page,"shop","claude","local",copy); await asTalk(); await say("며칠 전 copy"); await here("copy"); await shot("work");
    });
    await t.step("a second project with a main conversation",async () => {
        await page.getByLabel("프로젝트 만들기").first().click(); await dialog.locator("[data-action=add-folder]").click(); await dialog.locator("input[name=path]").fill(blog);
        await dialog.locator("[data-action=use-folder]").click(); await dialog.locator("button[type=submit]").click(); await page.getByPlaceholder("blog에 말하기").waitFor();
        await delay(1000); if (await dialog.isVisible()) await press("취소",dialog); // The CCC of 28 December asks for a session at once.
        await mainField.click(); await page.keyboard.insertText("며칠 전 메인"); await page.keyboard.press("Enter"); await answered("며칠 전 메인",mainTalk,40000); await shot("main");
    });
    await t.step("an automation that is on",async () => {
        await press(/^홈/); await press("새 자동화",page.getByRole("region",{name:"자동화",exact:true}));
        await page.getByRole("textbox",{name:"무엇을 자동으로 할까요?"}).fill("매일 아침 저장소의 변경을 요약해 줘"); await press("만들기"); await press("계속"); await press("허용하고 계속");
        await until(async () => await page.getByRole("textbox",{name:"자동화 이름"}).inputValue({timeout:10000}) === "매일 변경 요약","the automation",20000); await shot("automation");
    });
    /** `ccc` in a terminal, with Claude in it. */
    const speak = async (window, text) => { window.type(text); await delay(500); window.enter(); await window.sees("답: " + text,30000); };
    /** Claude itself asks new users for their usual mode. */
    const begin = async (window, line) => {
        const ready = /bypass permissions on|\? for shortcuts/; window.enter(line); const [seen] = await window.sees(/Make auto mode your default|bypass permissions on|\? for shortcuts/,120000);
        if (seen.startsWith("Make")) { await delay(500); window.type("\x1b"); await window.sees(ready); } await delay(1000);
    };
    const first = boxed && t.terminal(shop,{cols:140}), box = () => containers(t.home)[0];
    if (boxed) await t.step("ccc is open in a terminal",async () => { await begin(first,"ccc"); await speak(first,"터미널에서 첫 말"); log("terminal",first.screen()); });
    await t.step("words that are not sent, and a question of Claude that is open",async () => {
        await project("shop").click(); const threads = page.locator("[data-action=threads]:visible").first(), row = page.locator(".thread-list:visible").getByText("며칠 전 closed",{exact:true}).first();
        await row.or(threads).first().waitFor(); if (!await row.isVisible()) await threads.click(); await row.click({button:"right"}); await page.getByRole("menuitem",{name:/^(닫기|종료)$/}).click(); await delay(500); await shot("closed"); if (await dialog.isVisible()) await press("닫기",dialog);
        await go("copy"); await field.click(); await page.keyboard.insertText("명령 하나 실행해 줘"); await page.keyboard.press("Enter"); await talk.getByRole("button",{name:"허락",exact:true}).waitFor();
        await project("blog").click(); await mainField.fill("메인에 쓰다 만 글"); await go("claude"); await field.fill("쓰다 만 글"); await delay(1000); await shot("unsent");
    });
    const before = (await sessions()).filter(s => s.title !== "며칠 전 closed"), owner = t.owner().identity.pid; log("sessions",JSON.stringify(before,null,1));

    const goesOn = async () => {
        assert.equal(t.owner().identity.pid,owner); assert(alive(owner));
        const now = new Map((await sessions()).map(s => [s.id,s]));
        for (const s of before) { assert(now.has(s.id),s.title + " is there"); assert.deepEqual({...now.get(s.id)},s); }
    };
    await t.step("the new version is installed over it",async () => { await install(present); await goesOn(); });
    if (boxed) await t.also("the open ccc goes on in its terminal",() => speak(first,"설치한 뒤 첫 말"));
    const second = boxed && t.terminal(shop,{cols:140});
    if (boxed) await t.also("another ccc, now of the new version, joins the same container",async () => {
        const id = box().id; await begin(second,"ccc").finally(() => log("second",second.screen())); await speak(second,"새 판에서 첫 말"); assert.equal(containers(t.home).length,1); assert.equal(box().id,id);
    });
    const panel = page.locator(".sys-panel"); let asked = "";
    const apply = async name => {
        await t.settings(page,"system"); await panel.getByRole("button",{name:"다시 시작해서 적용"}).waitFor({timeout:10000}); await shot(name + "-offered");
        await panel.getByRole("button",{name:"다시 시작해서 적용"}).click(); await shot(name + "-question"); await dialog.getByRole("button",{name:"다시 시작",exact:true}).click();
    };
    const unsent = async () => { await go("claude"); await until(async () => await field.inputValue() === "쓰다 만 글","the words",10000); await project("blog").click(); await until(async () => await mainField.inputValue() === "메인에 쓰다 만 글","the words of the main conversation",10000); };
    await t.step("the page offers it, and one click and a yes apply it",async () => {
        await apply("new"); await panel.getByText("서버를 다시 시작했습니다").waitFor({timeout:10000}); await shot("new-applied");
        page.once("dialog",d => { asked = d.type(); void d.accept(); });
        await Promise.all([page.waitForEvent("load"),press("새 버전으로 새로고침")]); 
        // That page is still the one of the earlier version. The one of 28 December keeps no words, and lets the browser ask before they are lost.
        if (asked) t.note("the page of the earlier version asks before its words are lost: " + asked);
         await delay(1500); await shot("new-reloaded");
    });
    await t.also("all sessions are the same ones, and the words are there",async () => { await goesOn(); if (!asked) await unsent(); await shot("new-unsent"); });
    await t.also("the question can be answered, once",async () => { await go("copy"); await shot("new-asked"); await talk.getByRole("button",{name:"허락",exact:true}).click(); await until(() => existsSync(join(copy,"made-by-claude")),"the command"); });
    await t.also("every conversation goes on",async () => {
        for (const name of ["claude","codex","copy"]) { await go(name); await answered("며칠 전 " + name); await field.fill(""); await say("새 판에서 " + name); assert.equal(await talk.getByText("답: 며칠 전 " + name,{exact:true}).count(),1); }
        await project("blog").click(); await mainField.fill(""); await say("새 판에서 메인",mainField,mainTalk); await shot("new-talks");
    });
    await t.also("the closed conversation goes on",async () => { await go("closed"); await answered("며칠 전 closed"); await shot("new-closed"); await press("대화 이어가기"); await field.waitFor(); await say("새 판에서 closed"); });
    await t.also("the automation is on",async () => { await press(/^홈/); await shot("new-home"); await page.getByText("매일 변경 요약").first().click(); await until(() => page.getByRole("switch",{name:"켜짐"}).isChecked(),"it is on",10000); await shot("new-automation");
        // From now on its file is one of the new version.
        await page.getByRole("switch",{name:"켜짐"}).click(); await press("켜기"); await until(() => page.getByRole("switch",{name:"켜짐"}).isChecked(),"it is on again",10000); });
    const leave = async window => { window.interrupt(); await delay(300); window.interrupt(); await window.sees(/[$#] ?$/,20000); };
    if (boxed) await t.also("the ccc of before still answers, ends, and leaves the container to the other one",async () => {
        await speak(first,"서버도 바뀐 뒤"); await leave(first); log("first ends",first.screen().slice(-1500)); await delay(5000); assert.equal(box().state,"running"); await speak(second,"혼자 남은 뒤");
        await leave(second); log("second ends",second.screen().slice(-1500)); await until(() => box().state === "exited","the container stops",20000);
    });
    if (boxed) await t.also("ccc --resume offers what was said before the update",async () => {
        const third = t.terminal(shop,{cols:140}); third.enter("ccc --resume"); for (const last of ["혼자 남은 뒤","서버도 바뀐 뒤"]) await third.sees(last,120000); log("resume",third.screen()); third.interrupt(); await delay(400); third.interrupt(); await delay(3000); third.close();
    });
    const newer = "설치된 CCC보다 새로운 버전이 저장한 데이터가 있어";
    await t.step("back to the earlier version: the page applies it, or says why not and what to do",async () => {
        await go("claude"); await field.fill("되돌리기 전 글"); await delay(800); await install(earlier); await delay(3000);
        await press(/^홈/); await shot("back-home"); await t.settings(page,"system"); await delay(3000); await shot("back-offered"); log("page",await panel.innerText());
        isNewer = true;
        await panel.getByRole("button",{name:"다시 시작해서 적용"}).click(); await delay(500); if (await dialog.isVisible()) await dialog.getByRole("button",{name:"다시 시작",exact:true}).click();
        await panel.getByText("서버를 다시 시작했습니다").or(panel.getByText(newer)).first().waitFor({timeout:10000}); await shot("back-applied"); t.note("back: " + (await panel.getByText(newer).isVisible() ? "refused, because of newer data" : "applied"));
    });
    const loaded = () => {
        isNewer = false;
        for (const {status,what} of notYet.splice(0)) { const at = t.problems.findIndex(text => text.includes("status of " + status)); assert(at >= 0); t.problems.splice(at,1); t.note("the earlier server does not have " + what); }
    };
    /** An earlier server prints what it cannot read of the newer data. That version cannot be repaired any more. */
    const endEarlier = async () => {
        const known = t.problems.length; await server.stop();
        for (const text of t.problems.splice(known)) {
            const faults = text.match(/^(?:Incident|.*Background work:) .*$/gm) ?? [text];
            for (const fault of faults) assert.match(fault,/state-newer|^Incident \S+ \S+ unknown bad-request$/);
            t.note("the earlier server printed that it cannot read newer data, or does not know a request");
        }
    };
    await t.also("the server is ended and started by the earlier version",async () => {
        await endEarlier(); server = await t.serve(shop); await delay(2000); log("server",server.terminal.screen().replace(/[a-f0-9]{48}/g,"…")); await page.goto(server.url); await delay(3000); loaded(); await shot("back-page");
        log("sessions",JSON.stringify(await sessions(),null,1));
        for (const name of ["claude","codex","copy"]) { await go(name); await asTalk(); await answered("새 판에서 " + name); await shot("back-" + name); }
        await go("claude"); await asTalk(); t.note("back, words that were not sent: " + JSON.stringify(await field.inputValue())); await field.fill(""); await say("되돌린 뒤"); await press(/^홈/); await shot("back-home-2");
    });
    await t.also("and the new version again, with everything",async () => {
        await install(present); await endEarlier();
        server = await t.serve(shop); await page.goto(server.url); await delay(3000); await go("claude"); await asTalk(); await answered("되돌린 뒤"); await press(/^홈/); await shot("again-home"); await page.getByText("매일 변경 요약").first().click(); await until(() => page.getByRole("switch",{name:"켜짐"}).isChecked(),"it is on",10000); await shot("again-automation");
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
