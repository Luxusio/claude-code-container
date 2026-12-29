// G1: a whole working day in one home folder: what was tried alone before follows each other here. With an engine everything is in containers,
// without one (DAILY_ENGINE=none, or a computer that has no Docker) every session works on this computer.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { settled } from "../real-tests/fixtures/claude-model.mjs";
import { cleanUp, containers, engine, run } from "./containers.mjs";
import { gitIn, gitOf } from "./git-page.mjs";
import { delay, task, until } from "./kit.mjs";

const ccc = "mcp__ccc_agent__", reports = [], pictures = [], here = spawnSync(engine,["info"]).status !== 0;
/** What a model would do with the words of this day. */
function answers({text,results,request,use}) {
    const all = JSON.stringify(request.messages), known = results.join("\n");
    for (const m of request.messages) for (const b of [m.content].flat()) for (const c of b?.type === "tool_result" ? [b.content].flat() : [b]) if (c?.type === "image") pictures.push(c.source?.media_type);
    if (all.includes("From the main conversation of this project")) {
        const [,work] = /할 일: (.+)/.exec(text) ?? [];
        if (work) return [use(ccc + "task_add",{title:"가격표 만들기",steps:["물어보기","쓰기"]})];
        if (!known) return undefined;
        if (!all.includes("컵은 얼마로 할까요")) return [use("AskUserQuestion",{questions:[{question:"컵은 얼마로 할까요?",header:"가격",multiSelect:false,options:[{label:"9,000원",description:"지금 가격"},{label:"9,500원",description:"오른 재료비를 넣은 가격"}]}]})];
        if (!all.includes("printf")) return [use("Bash",{command:"printf '상품,가격\\n컵,9500\\n' > 가격표.csv",description:"가격표 쓰기"})];
        if (known.includes('"state":"done"')) return "가격표.csv를 만들었습니다. 컵은 9,500원입니다.";
        const task = /"id\\*":\\*"([0-9a-f-]{36})\\*".*?revision\\*":(\d+)/.exec(all);
        return task ? [use(ccc + "task_update",{id:task[1],revision:Number(task[2]),finished_steps:["s1","s2"],state:"done",result:"가격표.csv를 만들었습니다",evidence:["파일을 읽어 확인"]})] : undefined;
    }
    if (/맡겨 줘/.test(text)) return [use(ccc + "thread_start",{title:"가격표 만들기",task:"할 일: 가격표.csv를 만든다. 컵 가격은 사용자에게 묻는다.",request_id:crypto.randomUUID()})];
    if (known.includes('"thread"')) return "‘가격표 만들기’ 스레드에 맡겼습니다. 끝나면 알려 드리겠습니다.";
    if (text.includes("(CCC)") || /^CCC/m.test(text)) { reports.push(text); return "가격표가 다 됐습니다. 컵은 9,500원으로 넣었습니다."; }
    if (/메뉴 파일/.test(text)) return [use("Bash",{command:"printf '# 메뉴\\n\\n- 김밥 4,000원\\n' > 메뉴.md && git status --short",description:"메뉴 쓰기"})];
    if (known.includes("메뉴.md") || known.includes("\\353\\251")) return "메뉴.md를 만들었습니다.";
    if (/할 일을 적어/.test(text)) return [use("Bash",{command:"printf -- '- 우유 사기\\n' > todo.md",description:"할 일 쓰기"})];
    return undefined;
}
/** A plain picture. */
function png(width, height, color) {
    const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type),data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length); body.copy(out,4); out.writeUInt32BE(crc32(body),body.length + 4); return out; };
    const head = Buffer.alloc(13), row = Buffer.concat([Buffer.alloc(1),...Array(width).fill(Buffer.from(color))]);
    head.writeUInt32BE(width); head.writeUInt32BE(height,4); head.set([8,2],8);
    return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n","latin1"),chunk("IHDR",head),chunk("IDAT",deflateSync(Buffer.concat(Array(height).fill(row)))),chunk("IEND",Buffer.alloc(0))]);
}

await task("G1","하루 일",async t => {
    if (!here) t.env.CCC_RUNTIME = engine;
    try { await day(t); }
    // As it was when it failed: without its containers the page shows something else.
    catch (error) { for (const page of t.pages) await t.picture(page,"99-stopped-here"); throw error; }
    finally { if (!here) cleanUp(t.home); }
},{claude:answers});

async function day(t) {
    const files = {"mise.toml":"[tools]\n"}, shop = t.folder("가게 shop",{git:true,files:{...files,"읽어보기.md":"# 가게\n"}}), notes = t.folder("notes",{git:true,files:{...files,"todo.md":"- none\n"}});
    const before = new Set(t.running().map(p => p.pid)), remote = t.folder("팀 저장소.git"), copy = join(t.home,"가게 shop--새-메뉴");
    t.git(remote,"init","-q","--bare","-b","main");
    t.git(shop,"remote","add","origin",remote);
    t.git(shop,"push","-q","-u","origin","main");
    const command = async (cwd, line, timeout = 60000) => { const terminal = t.terminal(cwd), done = await terminal.run(line,timeout); terminal.close(); return done; };

    if (here) t.settleClaude(shop,notes);
    else await t.step("ccc runs a command in both projects",async () => {
        const folders = [];
        for (const cwd of [shop,notes]) { const {code,text} = await command(cwd,"ccc pwd",60000); assert.equal(code,0,text); folders.push(/^\/project\/\S+$/m.exec(text)[0]); }
        // The user has signed in to Claude in both containers before.
        const profile = join(t.home,".ccc/profiles/default"), json = path => { try { return JSON.parse(readFileSync(path,"utf8")); } catch { return {}; } };
        mkdirSync(join(profile,"claude"),{recursive:true});
        writeFileSync(join(profile,"claude.json"),JSON.stringify({...json(join(profile,"claude.json")),...settled(folders[0]),projects:Object.assign({},...folders.map(f => settled(f).projects))}));
        writeFileSync(join(profile,"claude/settings.json"),JSON.stringify({permissions:{defaultMode:"default"}}));
    });
    let server = await t.step("ccc agent serve shows an address",() => t.serve(shop));
    let page, dialog, main, log, field, talk, talkLog, words, git, shots = 0, ofCopy;
    /** The app has another window after every start. */
    const look = async () => {
        page = await (await t.browser()).open(server.url); dialog = page.locator("dialog[open]");
        main = page.getByLabel("메인 대화",{exact:true}).first(); log = main.getByRole("log",{name:"대화"}); field = main.getByRole("textbox").first();
        talk = page.locator(".term:visible"); talkLog = page.getByRole("log",{name:"대화"}).filter({visible:true}).first(); words = talk.getByLabel("세션에 할 말");
    };
    await look();
    const shot = async name => { await delay(500); await t.picture(page,String(++shots).padStart(2,"0") + "-" + name); };
    const type = async (where, text) => { await where.click(); await page.keyboard.insertText(text); }, say = async text => { await type(field,text); await page.keyboard.press("Enter"); };
    /** Without a container Claude asks before it runs a command. */
    const allow = async (where, name) => { if (!here) return; await where.getByRole("button",{name:"허락",exact:true}).click({timeout:40000}); await shot(name); };
    const project = name => page.locator(".tree .project").filter({hasText:name}).first();

    await t.step("the main conversation answers" + (here ? " from this computer" : " from its container"),async () => {
        await project("가게 shop").click(); await field.waitFor(); await shot("start");
        await say("안녕"); await shot("first-words");
        if (here) await main.getByRole("button",{name:"이 컴퓨터에서 실행"}).click();
        // Claude has never run in a container of this user.
        else { await main.getByRole("button",{name:"터미널에서 답하기"}).click({timeout:40000}); await t.sees(page,"Yes, I accept"); await shot("first-question");
        await page.keyboard.press("ArrowDown"); await delay(300); await page.keyboard.press("Enter"); await delay(1500); await shot("accepted");
        await project("가게 shop").click(); }
        await log.getByText("답: 안녕").waitFor({timeout:40000}); await shot("first-answer");
        assert.equal(await log.getByText("답: 안녕").count(),1);
    });
    await t.step("it gives work to a thread, whose question is answered here",async () => {
        await say("가격표 만드는 일을 스레드에 맡겨 줘");
        await log.getByText("스레드에 맡겼습니다.").waitFor(); await shot("given");
        await main.getByText("컵은 얼마로 할까요?").first().waitFor({timeout:40000}); await shot("question");
        await main.getByRole("button",{name:/9,500원/}).click(); await main.getByRole("button",{name:"답하기",exact:true}).click();
        await allow(main,"thread-allowed");
    });
    await t.step("the thread goes on after the answer, and its report arrives once",async () => {
        await until(() => existsSync(join(shop,"가격표.csv")),"the file of the thread");
        await log.getByText("가격표가 다 됐습니다.").waitFor(); await shot("report");
        assert.equal(reports.length,1);
    });
    await t.step("a pasted picture reaches the model",async () => {
        await page.evaluate(data => navigator.clipboard.write([new ClipboardItem({"image/png":new Blob([Uint8Array.from(atob(data),c => c.charCodeAt(0))],{type:"image/png"})})]),png(300,160,[220,40,40]).toString("base64"));
        await field.click(); await page.keyboard.press("ControlOrMeta+v");
        await main.locator(".talk-files .talk-file").waitFor(); await until(async () => !await main.locator(".talk-files").getByText("전달하는 중").count(),"the picture is there");
        await page.keyboard.insertText("이 그림 봐 줘"); await shot("pasted"); await page.keyboard.press("Enter");
        await until(() => pictures.length,"the model sees the picture"); await main.locator(".talk-picture img").first().waitFor(); await shot("picture");
    });
    git = await t.step("the changes of the thread are committed",async () => {
        const git = await gitOf(page,"가게 shop"); await git.changes(); await shot("changes");
        await git.file("가격표.csv").click(); await git.panel.getByText("컵,9500").first().waitFor(); await shot("diff");
        await git.panel.getByRole("button",{name:"모두 스테이징"}).click(); await git.commit("가격표를 만든다",1); await shot("committed");
        assert.equal(t.git(shop,"log","-1","--format=%s"),"가격표를 만든다");
        return git;
    });
    await t.step("a working copy with a branch of its own is made",async () => {
        await git.menu("가게 shop","새 작업 사본"); await git.sheet.locator("input").first().fill("새-메뉴"); await git.press("만들기").click(); await git.done();
        await git.row("가게 shop--새-메뉴").waitFor(); await shot("copy");
    });
    await t.step("a session works in the copy" + (here ? "" : ", in a container of its own"),async () => {
        await project("가게 shop").click({button:"right"}); await page.locator("[data-action=new]:visible").click();
        await dialog.locator("label:has(input[name=runtime][value=claude])").click(); await dialog.locator(".further summary").click(); await shot("new-dialog");
        // The computer may have Docker although this day goes without it.
        if (here) { await dialog.getByLabel("실행 위치").click(); await page.locator("button[role=option]").filter({hasText:"이 컴퓨터"}).click(); }
        await dialog.getByLabel("작업 사본").click(); await page.locator("button[role=option]").filter({hasText:"새-메뉴"}).click(); await shot("new-session");
        await dialog.locator("button[type=submit]").click(); await dialog.waitFor({state:"detached",timeout:60000}); 
        // The copy is a new folder for Claude, so it asks once more.
        if (here) { await shot("copy-asks"); 
            const from = Date.now();
            try { await talk.getByRole("button",{name:"터미널에서 답하기"}).click({timeout:30000}); console.log("     the page says after " + (Date.now() - from) / 1000 + " s that Claude asks"); }
            catch (error) { await page.getByRole("button",{name:"터미널로 보기"}).click(); await delay(1500); await shot("copy-failed-terminal"); console.log(await t.screen(page));
                const {listed,data} = await page.evaluate(async () => {
                    const api = body => fetch(location.pathname.replace(/\/$/,"") + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}).then(r => r.json());
                    const {projects} = await api({action:"projectList"}), project = projects[0].id, {sessions} = await api({action:"sessionList",project}), newest = sessions.filter(s => s.source === "ccc").sort((a,b) => b.createdAt - a.createdAt)[0];
                    return {listed:sessions.map(s => [s.title,s.state,s.activity,s.createdAt]),data:(await api({action:"sessionRead",project,id:newest.id,client:crypto.randomUUID(),after:0,wait:0})).data ?? "nothing"};
                });
                console.log("SESSIONS " + JSON.stringify(listed)); console.log("OUTPUT " + JSON.stringify(data.slice(0,12000)));
                // The day goes on in the terminal, and the task fails at its end.
                t.problems.push("The conversation does not say that Claude asks something: " + error.message.split("\n")[0]); }
        }
        // Here it knows the repository, and asks once whether it may decide alone from now on. Both have the wanted answer second.
        await t.sees(page,here ? /auto mode as my default|Yes, I trust/ : "Yes, I trust",undefined,30000); await shot("copy-trust");
        await page.keyboard.press("ArrowDown"); await delay(300); await page.keyboard.press("Enter");
        if (here) { await delay(1500); await shot("copy-answered"); await page.getByRole("button",{name:"대화로 보기"}).click(); }
        await words.waitFor({timeout:30000}); await shot("copy-ready");
        await type(words,"메뉴 파일을 만들어 줘"); await page.keyboard.press("Enter"); await allow(talk,"copy-allowed");
        await until(() => existsSync(join(copy,"메뉴.md")),"the file in the copy"); await talkLog.getByText("메뉴.md를 만들었습니다.").waitFor(); await git.file("메뉴.md").waitFor({timeout:3000}); await shot("copy-done");
        assert.equal(existsSync(join(shop,"메뉴.md")),false); assert.equal(t.git(shop,"status","--porcelain"),"");
    });
    await t.step("the server starts again in the middle, and the page left open goes on",async () => {
        await server.stop(); await delay(3000); await shot("server-away");
        server = await t.serve(shop); await delay(6000);
        // The app opens with the session that was on screen when it closed.
        if (t.app) { await look(); git = gitIn(page); }
        await shot("server-back");
        if (t.app && !await git.panel.isVisible()) { await page.getByRole("button",{name:"변경",exact:true}).first().click(); await shot("changes-back"); }
        await type(words,"다시 왔어"); await page.keyboard.press("Enter"); await talkLog.getByText("답: 다시 왔어").waitFor(); await shot("goes-on");
    });
    await t.step("the diff of the copy is read and committed, and the copy is merged and pushed",async () => {
        await page.getByRole("button",{name:"크게 보기",exact:true}).click(); await git.row("새-메뉴").waitFor();
        await git.file("메뉴.md").click(); await git.panel.getByText("김밥 4,000원").first().waitFor(); await shot("copy-diff");
        await git.panel.getByRole("button",{name:"모두 스테이징"}).click(); await git.commit("메뉴를 넣는다",1); await shot("copy-committed");
        await git.menu("가게 shop","이 사본 보기"); await git.row("새-메뉴").waitFor(); await git.rest();
        await git.menu("새-메뉴","main에 병합"); await until(() => git.press("병합").isEnabled(),"the button to merge"); await shot("merge"); await git.press("병합").click(); await git.done();
        await until(() => existsSync(join(shop,"메뉴.md")),"the merged file"); await shot("merged");
        await git.panel.locator(".git-bar").getByRole("button",{name:"Push",exact:true}).click(); await git.press("Push").waitFor(); await shot("push"); await git.press("Push").click(); await git.done();
        await until(() => t.git(remote,"rev-parse","main") === t.git(shop,"rev-parse","main"),"the push"); await shot("pushed");
    });
    if (!here) await t.step("ccc works beside the page",async () => {
        const {code,text} = await command(shop,"ccc cat 메뉴.md"); assert.equal(code,0,text); assert.match(text,/김밥 4,000원/);
        const status = await command(shop,"ccc status"); console.log(status.text); assert.equal(status.code,0);
        assert.equal(containers(t.home).filter(c => c.state === "running").length,2,"the containers of the page still run");
        await project("가게 shop").click(); await say("아직 있어?"); await log.getByText("답: 아직 있어?").waitFor(); await shot("beside");
    });
    await t.step("a second project is added, and works on this computer, where a command waits for the yes",async () => {
        if (!here) t.settleClaude(notes);
        await page.getByLabel("프로젝트 만들기").first().click(); await dialog.locator("[data-action=add-folder]").click(); await dialog.locator("input[name=path]").fill(notes);
        await dialog.locator("[data-action=use-folder]").click(); await shot("second-project"); await dialog.locator("button[type=submit]").click(); await page.getByPlaceholder("notes에 말하기").waitFor(); await shot("second-open");
        await say("할 일을 적어 줘"); await main.getByRole("button",{name:"이 컴퓨터에서 실행"}).click(); await shot("second-here");
        await main.getByRole("button",{name:"허락",exact:true}).waitFor({timeout:40000}); await shot("permission"); assert.equal(readFileSync(join(notes,"todo.md"),"utf8"),"- none\n");
        await main.getByRole("button",{name:"허락",exact:true}).click(); await until(() => readFileSync(join(notes,"todo.md"),"utf8") === "- 우유 사기\n","the file"); await delay(1500); await shot("allowed");
    });
    await t.step("the thread of the copy is closed, and the copy is removed",async () => {
        await project("가게 shop").click(); await shot("evening");
        if (await main.locator("[data-action=threads]").isVisible()) await main.locator("[data-action=threads]").click(); await shot("threads");
        await page.locator(".thread-list").getByText("메뉴 파일을 만들어 줘").first().click({button:"right"}); await shot("thread-menu");
        await page.getByRole("menuitem",{name:/^(닫기|종료)$/}).click(); await delay(1500); await shot("thread-closed");
        await page.getByRole("button",{name:"크게 보기",exact:true}).click(); await git.row("가게 shop--새-메뉴").waitFor(); await git.rest();
        await git.menu("가게 shop--새-메뉴","제거"); await delay(2500); await shot("remove-copy");
        if (!here) {
            ofCopy = run("ps","--format","{{.Names}}").split("\n").find(name => name.startsWith("ccc----shop-------")); assert.ok(ofCopy);
            await dialog.getByRole("button",{name:"실행 환경 열기"}).click(); await delay(1500); await shot("container-of-copy");
            await page.locator("[data-key=stop]").click(); await delay(800); await shot("stop-container"); await dialog.getByRole("button",{name:/중지/}).last().click();
            await until(() => containers(t.home).some(c => c.name === ofCopy && c.state !== "running"),"the container of the copy to stop",30000); await delay(1000); await shot("container-stopped");
            await project("가게 shop").click(); await delay(1500); await shot("git-again");
            if (!await git.row("가게 shop--새-메뉴").isVisible()) { if (!await git.panel.isVisible()) await page.getByRole("button",{name:"변경",exact:true}).first().click(); await page.getByRole("button",{name:"크게 보기",exact:true}).click(); } await git.rest();
            await git.menu("가게 shop--새-메뉴","제거"); await delay(2500); await shot("remove-copy-2");
        } else if (!await git.press("제거").isEnabled()) {
            // A closed session goes on for 30 seconds, so that it can be brought back.
            t.note("Right after closing its session the copy cannot be removed: " + (await dialog.locator(".ui-notice").innerText()));
            await git.press("닫기").click(); await delay(31000); await git.menu("가게 shop--새-메뉴","제거"); await delay(2500); await shot("remove-copy-2");
        }
        await git.press("제거").click({timeout:8000}); await git.done(); await until(() => !existsSync(copy),"the folder of the copy is gone"); if (!here) assert.ok(!containers(t.home).some(c => c.name === ofCopy),"its container is gone"); await shot("copy-removed");
        await git.menu("새-메뉴","삭제"); await delay(1000); await shot("remove-branch"); if (await git.sheet.isVisible()) await git.press("삭제").click(); await git.done(); await until(() => !t.git(shop,"branch","--list","새-메뉴"),"the branch is gone"); await shot("branch-removed");
    });
    await t.step("both projects leave the list, and the server ends",async () => {
        // No container ends the sessions that run on this computer, so the person closes each of them.
        for (const [name,titles] of here ? [["notes",["메인"]],["가게 shop",["메인","가격표 만들기"]]] : [["notes",["메인"]]]) {
            const search = page.locator("input[placeholder^=\"프로젝트 · 스레드 검색\"]").first();
            await search.click(); await page.keyboard.insertText(name); await delay(1500); await shot("search");
            for (const title of titles) {
                const row = page.locator(".tree .session").filter({hasText:title}).first();
                await row.click({button:"right"}); await shot("session-menu"); await page.getByRole("menuitem",{name:/^(닫기|종료)$/}).click(); await delay(700); await shot("session-close");
                // Asked because its last answer was not looked at since.
                if (await dialog.isVisible()) await dialog.getByRole("button",{name:"닫기",exact:true}).click();
                await until(async () => !await row.isVisible(),title + " leaves the list"); await shot("session-closed");
            }
            await search.fill(""); await project("가게 shop").waitFor(); await shot("after-search");
        }
        for (const name of ["notes","가게 shop"]) {
            await project(name).click({button:"right"}); if (name === "notes") await shot("project-menu"); await page.getByRole("menuitem",{name:"보관",exact:true}).click();
            await shot("archive-" + (name === "notes" ? "notes" : "shop")); await dialog.getByRole("button",{name:"보관",exact:true}).click(); await until(async () => !await project(name).isVisible(),name + " leaves the list");
        }
        await delay(1000); await shot("empty"); await server.stop({all:true}); await shot("evening-over");
    });
    await t.step((here ? "" : "ccc rm removes the containers, and ") + "nothing is left",async () => {
        if (!here) for (const cwd of [shop,notes]) {
            const {code,text} = await command(cwd,"ccc rm"); console.log(text); if (!code) continue;
            // Its conversations are still open, because putting a project away ends nothing. The person takes the command that it prints.
            const [,line] = /: (ccc rm .+)$/m.exec(text) ?? []; assert.ok(line,text);
            const forced = await command(cwd,line); console.log(forced.text); assert.equal(forced.code,0,forced.text);
        }
        if (!here) assert.deepEqual(containers(t.home).map(c => c.name),[]);
        // By design two go on: what keeps the output of ended sessions for half an hour, and the one that holds devices.
        const left = () => t.running().filter(p => !before.has(p.pid) && !/owner-process|broker-entry/.test(p.command));
        await until(() => !left().length,"nothing of CCC runs",45000).catch(error => { throw new Error(left().map(p => p.pid + " " + p.command.slice(0,150)).join("\n"),{cause:error}); });
        assert.equal(t.git(shop,"status","--porcelain"),""); assert.equal(t.git(shop,"worktree","list","--porcelain").match(/^worktree /gm).length,1);
        assert.deepEqual(readdirSync(t.home).filter(name => name.includes("새-메뉴") || name.startsWith(".ccc-")),[]);
        assert.equal(readFileSync(join(notes,"todo.md"),"utf8"),"- 우유 사기\n");
    });
}
