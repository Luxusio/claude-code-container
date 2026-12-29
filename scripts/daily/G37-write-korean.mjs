// G37: somebody who writes Korean everywhere on the page, letter by letter as an input method does it: conversations, terminals, names, commits, comments,
// searches, files, answers and automations. `windows` and `mac` are the two orders in which Chrome tells of the Enter that ends a syllable.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { delay, mod, task, until, windows } from "./kit.mjs";
import { gitOf } from "./git-page.mjs";

await task("G37","어디서나 한글로 쓰기",async t => {
    t.env.DOCKER_HOST = "tcp://127.0.0.1:9";
    t.env.CCC_AUTOMATION = "1";
    if (process.platform === "linux") t.env.LANG = "C.UTF-8";
    const name = "가게 shop", project = t.folder(name,{git:true,files:{"읽어보기.md":"# 가게\n","메모.txt":"하나\n둘\n",
        // Prints every key as the program gets it.
        "keys.py":"import sys,termios,tty,os\nold=termios.tcgetattr(0)\ntty.setraw(0)\ndef say(t): sys.stdout.write(t); sys.stdout.flush()\nsay('KEYS\\r\\n')\nb=b''\nwhile b!=b'q':\n  b=os.read(0,100); say('<'+b.decode().replace('\\x1b','ESC').replace('\\x7f','DEL').replace('\\r','CR')+'>')\ntermios.tcsetattr(0,termios.TCSADRAIN,old)\n"}});
    t.settleClaude(project); t.settleCodex(project);
    const server = await t.serve(project), user = await t.browser(), page = await user.open(server.url), k = page.keyboard, ime = await page.context().newCDPSession(page);
    const shot = what => t.picture(page,what);

    /** The key as the page sees it while the input method has it. */
    const taken = (code = "KeyG", key = "Process", modifiers = 0) => ime.send("Input.dispatchKeyEvent",{type:"rawKeyDown",key,code,windowsVirtualKeyCode:229,modifiers});
    const part = async (text, code) => { await taken(code); await ime.send("Input.imeSetComposition",{text,selectionStart:text.length,selectionEnd:text.length}); await delay(25); };
    const commit = text => ime.send("Input.insertText",{text});
    const first = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
    /** What the syllable looks like after every letter. */
    const parts = c => { const n = c.charCodeAt(0) - 0xac00, tail = n % 28; return [first[Math.floor(n / 588)],...(tail ? [String.fromCharCode(0xac00 + n - tail)] : []),c]; };
    /** Writes the text. The last syllable stays open. */
    const write = async text => { const all = [...text]; for (const [i,c] of all.entries()) {
        if (!/[가-힣]/.test(c)) { await k.press(c === " " ? "Space" : c); continue; }
        for (const p of parts(c)) await part(p);
        if (i < all.length - 1) await commit(c);
    } };
    /** A key that ends the open syllable, and then does what it does. */
    const ends = {
        windows:async (last, key, combined = key) => { await taken(key); await commit(last); await k.press(combined); },
        mac:async (last, key, combined = key) => { await taken(key,key); await commit(last); await k.press(combined); },
    };
    const enter = async (text, how = "windows", combined) => { await write(text); await ends[how]([...text].at(-1),"Enter",combined); };
    const field = page.locator(".term").getByLabel("세션에 할 말"), log = page.getByRole("log",{name:"대화"}), box = page.locator("dialog[open]"), menu = page.locator("[popover]:popover-open");
    const find = async words => { await k.press(mod === "Meta" ? "Meta+k" : "Control+k"); const finder = page.locator("dialog.commands[open]"); await finder.waitFor(); await write(words); await ends.windows([...words].at(-1),"Enter"); await finder.waitFor({state:"detached"}); };
    const session = () => page.evaluate(() => location.hash);
    const go = async where => { await page.evaluate(h => { location.hash = h; },where); await delay(400); };

    let talk;
    await t.step("a session with Claude",async () => { await t.session(page,name,"claude"); await field.waitFor(); await field.click(); talk = await session(); });
    for (const how of ["windows","mac"]) await t.also("the message box sends every syllable once (" + how + ")",async () => {
        const text = "안녕하세요 " + how + " 값을";
        await write(text); await taken("Enter"); await delay(300);
        assert.equal(await log.locator(".talk-bubble").getByText(text).count(),0,"the Enter of the syllable sends nothing");
        await commit("을"); await k.press("Enter");
        await log.getByText("답: " + text,{exact:true}).waitFor(); assert.equal(await field.inputValue(),""); await delay(300);
        assert.equal(await log.locator(".talk-bubble").getByText(text,{exact:true}).count(),1); assert.equal(await log.locator(".talk-bubble").count(),how === "windows" ? 1 : 2);
        await write("첫 줄"); await ends[how]("줄","Enter","Shift+Enter"); await write("둘째 줄"); await commit("줄"); assert.equal(await field.inputValue(),"첫 줄\n둘째 줄"); await field.fill("");
    });
    await t.also("a syllable goes on while an answer comes, and is taken back letter by letter",async () => {
        await field.fill("오래 걸리는 일"); await field.press("Enter");
        for (const p of ["ㄱ","가","갑","값"]) { await part(p); await delay(700); }
        assert.equal(await field.inputValue(),"값"); await part("갑","Backspace"); await part("가","Backspace"); await part("ㄱ","Backspace"); await part("","Backspace");
        assert.equal(await field.inputValue(),""); await log.getByText("답: 오래 걸리는 일",{exact:true}).waitFor(); await write("끝"); await commit("끝"); assert.equal(await field.inputValue(),"끝"); await field.fill("");
    });
    await t.also("a reload with an open syllable keeps it",async () => {
        await field.click(); await write("쓰다 만 값"); await delay(300); await page.reload(); await field.waitFor(); await until(async () => await field.inputValue() === "쓰다 만 값","the words",5000); await field.fill("");
    });
    await t.also("a file is named after @ with an open syllable",async () => {
        for (const how of ["windows","mac"]) { await field.click(); await write("@메모"); await page.locator("#talk-names [role=option]").getByText("메모.txt").first().waitFor({timeout:5000}); await ends[how]("모","Enter"); await delay(300); assert.equal(await field.inputValue(),"@메모.txt "); await field.fill(""); }
    });
    const kinds = "漢字 韓國 😀 👨‍👩‍👧‍👦 👍🏽 🇰🇷 ❤️ 각닭 𠮷 ｗｉｄｅ é́ 끝";
    await t.also("hanja, emoji, wide and combined letters come back as they were",async () => {
        await field.fill(kinds); await field.press("Enter"); await log.getByText("답: " + kinds,{exact:true}).waitFor(); assert.ok(t.said.claude.some(s => s.text === kinds)); await shot("kinds");
        const long = "이번 배포에는 PaymentGatewayAdapterFactory 변경과 결제화면의새로운단추모양이함께들어갑니다 https://example.com/아주/긴/주소/abcdefghijklmnopqrstuvwxyz0123456789 를 확인해 주세요. ".repeat(3).trim();
        await field.fill(long); await field.press("Enter"); await log.getByText("답: 이번 배포에는").waitFor(); await shot("long");
        await page.setViewportSize({width:500,height:700}); await delay(500); await shot("long-narrow"); assert.ok(await log.evaluate(e => e.scrollWidth <= e.clientWidth + 1)); await page.setViewportSize({width:1360,height:900});
    });
    await t.also("answers to questions",async () => {
        await field.fill("하나 골라 줘"); await field.press("Enter"); const own = page.locator(".talk-ask").getByPlaceholder("직접 쓰기"); await own.waitFor(); await own.click();
        await write("둘 다 말고 집"); await delay(1500); assert.equal(await own.inputValue(),"둘 다 말고 집"); await ends.windows("집","Enter"); await delay(200); assert.equal(await own.inputValue(),"둘 다 말고 집"); await shot("answer");
        await page.locator(".talk-ask").getByRole("button",{name:"답하기",exact:true}).click(); await page.locator(".talk-ask").waitFor({state:"detached"});
        await until(() => t.said.claude.some(s => JSON.stringify(s).includes("둘 다 말고 집")),"Claude reads the answer",10000);
    });
    await t.also("the search finds with an open syllable, and its Enter opens one thing",async () => {
        for (const how of ["windows","mac"]) {
            await field.focus(); await k.press("Control+k"); const finder = page.locator("dialog.commands[open]"); await finder.waitFor(); await write("일반 설정"); await delay(200);
            assert.match(await finder.locator("[role=option]").first().innerText(),/일반 설정/); await taken("Enter"); await delay(200); assert.equal(await finder.count(),1);
            await commit("정"); await k.press("Enter"); await finder.waitFor({state:"detached"}); await page.getByText("화면 테마").waitFor(); await page.goBack(); await field.waitFor();
        }
        const side = page.locator(".filter input"); await side.click(); await write("가게"); await delay(400); assert.ok(await page.locator(".tree .project").count()); await commit("게"); assert.equal(await side.inputValue(),"가게"); await side.fill("");
    });
    await t.also("names of a session, by both orders of Enter",async () => {
        for (const [how,title] of [["windows","주문 정리 값"],["mac","주문 정리 끝"]]) {
            await go(talk); await page.getByRole("button",{name:"더보기"}).last().click(); await menu.getByText("이름 변경",{exact:true}).click(); await box.waitFor(); const input = box.locator("input").first(); await input.fill(""); await input.focus();
            await write(title); await taken("Enter"); await delay(200); assert.equal(await box.count(),1,"the dialog waits for the syllable"); await commit([...title].at(-1)); await k.press("Enter"); await box.waitFor({state:"detached"});
            await page.getByText(title,{exact:true}).filter({visible:true}).first().waitFor();
        }
        await shot("named");
    });
    await t.also("a commit, with the last syllable still open when the keys come",async () => {
        for (const [how,words] of [["windows","가격을 고쳤습니다"],["mac","값을 다시 고침"]]) {
            writeFileSync(join(project,"메모.txt"),words + "\n둘\n"); await go(talk);
            if (!await page.getByPlaceholder("무엇을 바꿨는지 적어 두세요").isVisible()) await page.locator('[data-tool="git"]').filter({visible:true}).click();
            await page.locator(".git-graph .changes").click(); const message = page.getByPlaceholder("무엇을 바꿨는지 적어 두세요"); await message.waitFor(); await message.click(); await write(words); await delay(2500); assert.equal(await message.inputValue(),words); await ends[how]([...words].at(-1),"Enter",mod + "+Enter");
            await until(() => t.git(project,"log","-1","--format=%s") === words,"the commit " + words,10000);
        }
    });
    await t.also("a comment on a line, while the file changes below it",async () => {
        writeFileSync(join(project,"메모.txt"),"셋\n둘\n"); await page.getByText("작업 중인 변경 1개").waitFor(); await delay(1500); const row = page.locator("[data-panel=git]").getByText("메모.txt").first(); if (!await row.isVisible()) await page.locator(".git-graph .changes").click(); await row.click(); await page.locator(".git-code .cell",{hasText:"셋"}).last().locator(".gutter").click();
        const words = page.getByLabel("의견",{exact:true}); await words.waitFor(); await words.click(); await write("이 값"); writeFileSync(join(project,"메모.txt"),"앞\n셋\n둘\n"); await delay(4000); await shot("comment");
        assert.equal(await words.inputValue(),"이 값"); await part("갑","Backspace"); await commit("갑"); assert.equal(await words.inputValue(),"이 갑");
        await page.getByRole("button",{name:"의견 추가"}).click(); await page.locator(".git-remarks").getByText("이 갑").waitFor();
    });
    await t.also("a file in the editor",async () => {
        await go(talk); await page.getByRole("button",{name:"파일",exact:true}).filter({visible:true}).first().click(); await page.locator('.files [data-path="읽어보기.md"]').click();
        const content = page.locator(".editor .document:not([hidden]) .cm-content"); await content.waitFor(); await content.click(); await k.press("ControlOrMeta+End");
        await write("첫 줄"); await ends.windows("줄","Enter"); await write("둘째 값"); await ends.mac("값","Enter"); await write("셋"); await taken("ArrowLeft"); await commit("셋"); await k.press("ArrowLeft"); await write("하"); await commit("하");
        await k.press("ControlOrMeta+f"); await delay(200); await write("둘째"); await commit("째"); await shot("editor"); await k.press("Escape"); await content.click(); await k.press("ControlOrMeta+s");
        await until(() => readFileSync(join(project,"읽어보기.md"),"utf8") === "# 가게\n첫 줄\n둘째 값\n하셋","the file is saved",5000).catch(() => { throw new Error(JSON.stringify(readFileSync(join(project,"읽어보기.md"),"utf8"))); });
    });

    await t.also("a branch and a working copy with Korean names",async () => {
        await go(talk); const git = await gitOf(page,name); await git.menu("main","여기서 새 브랜치"); const input = git.sheet.locator("input").first(); await input.click(); await write("기능/값"); await delay(1200); assert.equal(await input.inputValue(),"기능/값"); await ends.windows("값","Enter"); await git.done();
        await until(() => t.git(project,"-c","core.quotePath=false","branch","--list","기능/값"),"the branch",5000);
        const filter = git.panel.getByPlaceholder("브랜치 찾기"); await filter.click(); await write("기느"); await part("능"); await delay(300); assert.equal(await filter.inputValue(),"기능"); await git.row("기능/값").waitFor(); assert.equal(await git.row("main").count(),0); await shot("branches"); await commit("능"); await filter.fill("");
        await find("도구 저장소"); const repos = page.locator('[data-panel="repositories"]'); await repos.getByRole("button",{name:"작업 사본 만들기",exact:true}).click(); const copy = repos.getByLabel("새 브랜치 이름"); await copy.click(); await write("사본/끝"); await delay(1200); assert.equal(await copy.inputValue(),"사본/끝"); await ends.mac("끝","Enter");
        await repos.locator(".repos-folder").filter({hasText:"사본/끝"}).waitFor({timeout:10000}); await shot("copy");
    });
    await t.also("the name of the project",async () => {
        await page.locator(".tree .project").filter({hasText:name}).first().click({button:"right"}); await menu.getByText("이름 변경",{exact:true}).click(); const input = box.locator("input").first(); await input.fill(""); await input.focus(); await write("가게 shop 값"); await ends.mac("값","Enter"); await box.waitFor({state:"detached"}); await page.locator(".tree .project").filter({hasText:"가게 shop 값"}).waitFor();
    });
    await t.also("a question of the main agent is answered in own words",async () => {
        await page.locator('[data-key="v:home"]').click(); const own = page.locator('[data-part="assistant"]'), wish = own.getByLabel("메인 에이전트에게 부탁하기"); await wish.click(); await write("배포 전에 나에게 물어봐"); await taken("Enter"); await delay(200); assert.equal(await box.count(),0); await commit("봐"); await k.press("Enter");
        await box.getByRole("button",{name:"시작"}).click(); await own.getByRole("button",{name:"터미널 열기"}).click({timeout:10000}); await t.sees(page,"Yes, I trust"); await page.locator(".term-screen:not([hidden])").click(); await k.press("ArrowDown"); await t.sees(page,/[❯>] Yes, I trust/); await k.press("Enter"); await page.locator('[data-key="v:home"]').click();
        const asked = own.locator("[data-question]"); await asked.waitFor({timeout:20000}); await asked.getByRole("button",{name:"다르게"}).click(); const words = asked.locator("textarea");
        // Meanwhile another window has news for the same conversation.
        const second = await user.open(server.url + "#v/home"), there = second.locator('[data-part="assistant"]').getByLabel("메인 에이전트에게 부탁하기"); const before = t.said.claude.length; await there.fill("오래 걸리는 일"); await there.press("Enter");
        // The window is closed once the message is on its way to Claude, however long that window took to open.
        await until(() => t.said.claude.slice(before).some(s => s.text.includes("오래 걸리는 일")),"the message of the other window",10000); await second.close(); await page.bringToFront();
        await words.click(); await write("내일 값"); await own.getByText("답: 오래 걸리는 일").waitFor({timeout:15000}); await part("갑","Backspace"); await part("값"); await shot("home"); assert.equal(await words.inputValue(),"내일 값"); assert.ok(await words.evaluate(e => e === document.activeElement)); await commit("값");
        await asked.getByRole("button",{name:"답 보내기"}).click(); await own.getByText("내 결정: 내일 값").waitFor({timeout:10000}); await until(() => t.said.claude.some(s => s.text.includes("내일 값")),"the main agent reads it",15000);
    });
    await t.also("the button beside the box sends the open syllable too, and shortcuts work on the Korean layout",async () => {
        await go(talk); await field.click(); await write("단추로 보낸 값"); await page.locator(".talk-write").getByRole("button",{name:"보내기"}).filter({visible:true}).click(); await log.getByText("답: 단추로 보낸 값",{exact:true}).waitFor(); assert.equal(await field.inputValue(),"");
        const korean = async (key, code, letter) => { for (const type of ["rawKeyDown","keyUp"]) await ime.send("Input.dispatchKeyEvent",{type,key,code,windowsVirtualKeyCode:letter.charCodeAt(0),modifiers:mod === "Meta" ? 4 : 2}); };
        await korean("ㅏ","KeyK","K"); const finder = page.locator("dialog.commands[open]"); await finder.waitFor({timeout:3000}); await k.press("Escape"); await finder.waitFor({state:"detached"});
        await page.locator('[data-tab="editor"]').click(); const content = page.locator(".editor .document:not([hidden]) .cm-content"); await content.click(); await k.press("ControlOrMeta+End"); await write("값"); await commit("값"); await korean("ㄴ","KeyS","S");
        await until(() => readFileSync(join(project,"읽어보기.md"),"utf8").endsWith("값"),"Ctrl+S with the Korean layout",4000); await page.locator('[data-tab="session"]').click();
    });
    await t.also("a very long Korean name is made or refused in plain words",async () => {
        const long = "아주긴이름".repeat(20); await go(talk); const git = await gitOf(page,name); if (!await git.row("main").isVisible()) await git.panel.getByText("브랜치",{exact:true}).last().click(); await git.menu("main","여기서 새 브랜치"); const input = git.sheet.locator("input").first(); await input.fill(long); await k.press("Enter"); const refusal = git.sheet.getByText("이름이 너무 깁니다");
        // The disks of Windows and of a Mac count letters, and take this name.
        if (process.platform === "linux") { await refusal.waitFor({timeout:10000}); assert.ok(!/fatal|lock ref/.test(await git.sheet.innerText())); await shot("long-branch"); await git.press("닫기").click(); } await git.done();
        await find("도구 저장소"); const repos = page.locator('[data-panel="repositories"]'); await repos.getByRole("button",{name:"작업 사본 만들기",exact:true}).click(); await repos.getByLabel("새 브랜치 이름").fill(long); await k.press("Enter"); await repos.getByText("한글은 80자 안으로").first().waitFor({timeout:10000}); await shot("long-copy"); await repos.getByRole("button",{name:"취소",exact:true}).click();
    });

    const stage = '[data-panel="session"] .term-screen:not([hidden])', screen = page.locator(stage), typeIn = async text => { await k.type(text); await k.press("Enter"); };
    const shows = text => t.sees(page,text,undefined,5000).catch(async e => { throw new Error(e.message + "\n" + await t.screen(page)); });
    const missing = ["python3","vim"].filter(tool => windows || spawnSync("sh",["-c","command -v " + tool]).status !== 0);
    let shell;
    if (missing.length) t.skip("terminals","this computer has no " + missing.join(", "));
    else {
        await t.step("a shell",async () => { await t.session(page,name,"shell"); await until(async () => /[$#%>]\s*$/.test((await t.screen(page)).trimEnd()),"a prompt",15000); await screen.click(); await typeIn("PS1='$ '; clear"); await delay(300); shell = await session(); });
        await t.also("keys while a syllable is open in the terminal",async () => {
            await typeIn("python3 keys.py"); await shows("KEYS");
            const gets = async (what, wanted, work) => { await k.type("@"); await until(async () => (await t.screen(page)).trimEnd().endsWith("@>"),"the mark",3000); const old = (await t.screen(page)).replaceAll("\n","").length; await work(); const got = async () => (await t.screen(page)).replaceAll("\n","").slice(old).replace(/></g,"");
                // Python on a busy Mac may take longer than a moment. What comes twice comes right behind.
                await until(async () => await got() === "<" + wanted + ">",what,2000).catch(() => undefined); await delay(250); assert.equal(await got(),"<" + wanted + ">",what); };
            for (const [what,wanted,work] of [
                ["Enter as on Windows","값CR",() => enter("값")],["Enter as on a Mac","값CR",() => enter("값","mac")],
                ["an arrow as on Windows","값ESC[D",async () => { await write("값"); await ends.windows("값","ArrowLeft"); }],["an arrow as on a Mac","값ESC[D",async () => { await write("값"); await ends.mac("값","ArrowLeft"); }],
                ["letters taken back","가",async () => { for (const p of ["ㄱ","가","갑","값"]) await part(p); for (const p of ["갑","가"]) await part(p,"Backspace"); await commit("가"); }],
                ["everything taken back, then a letter","나",async () => { for (const p of ["ㄱ","가","ㄱ",""]) await part(p); await write("나"); await commit("나"); }],
                ["Backspace after the syllable","가DEL",async () => { await write("가"); await commit("가"); await k.press("Backspace"); }],
                ["Escape","값ESC",async () => { await write("값"); await ends.windows("값","Escape"); }],
                ["a click elsewhere","값",async () => { await write("값"); await page.locator(".filter input").click(); await screen.click(); }],
                ["another session and back","값",async () => { await write("값"); await go(talk); await go(shell); await screen.click(); }],
                ["a space that comes with the syllable","값 ",async () => { await write("값"); await taken("Space"); await commit("값 "); }],
                ["a space that comes right after it","값 ",async () => { await write("값"); await Promise.all([taken("Space"),commit("값"),commit(" ")]); }],
                ["a full stop and a digit without letters","가.1",async () => { await write("가"); await Promise.all([taken("Period"),commit("가.")]); await Promise.all([taken("Digit1"),commit("1")]); }],
                ["mixed","한a글 bCR",async () => { await write("한a글 b"); await k.press("Enter"); }],
                ["emoji and hanja","漢😀👨‍👩‍👧‍👦",async () => { await commit("漢😀👨‍👩‍👧‍👦"); }],
            ]) await t.also("terminal: " + what,() => gets(what,wanted,work));
            await k.press("q"); await delay(300);
        });
        await t.also("the open syllable stands where the cursor is",async () => {
            await typeIn("clear"); await k.type("echo "); await write("한글 값"); await delay(200); await shot("open-syllable");
            const at = await page.evaluate(where => { const s = document.querySelector(where), c = s.querySelector(".composition-view").getBoundingClientRect(), r = s.querySelector(".xterm-screen").getBoundingClientRect(); return {x:c.x - r.x,y:c.y - r.y,w:c.width,h:c.height}; },stage); assert.ok(Math.abs(at.x - (5 + 5) * 156.5 / 20) < 20 && at.y < 5,JSON.stringify(at));
            await ends.windows("값","Enter"); await shows("\n한글 값");
        });
        await t.also("nothing is lost when much is printed below fast typing",async () => {
            await page.evaluate(() => { window.longest = 0; new PerformanceObserver(list => { for (const e of list.getEntries()) window.longest = Math.max(window.longest,e.duration); }).observe({entryTypes:["longtask"]}); });
            await typeIn("clear; (seq 400000 &) ; read -r x; sleep 1; clear; echo \"[$x]\""); await delay(150); const jobs = [];
            for (let i = 0; i < 3; i++) for (const c of "한글값") { for (const p of parts(c)) { jobs.push(taken(),ime.send("Input.imeSetComposition",{text:p,selectionStart:1,selectionEnd:1})); await delay(50); } jobs.push(commit(c)); }
            await Promise.all(jobs); await k.press("Enter"); await until(async () => /\[.*\]/.test(await t.screen(page)),"the line",20000); t.note("the page was busy for " + Math.round(await page.evaluate(() => window.longest)) + " ms at most"); await shows("[한글값한글값한글값]"); await typeIn("clear");
        });
        await t.also("vim: a syllable ended by Escape, and typing in the middle",async () => {
            await typeIn("vim -u NONE -N 새글.txt"); await shows("새글.txt"); await k.type("i"); await write("가나다"); await taken("Escape"); await commit("다"); await k.press("Escape"); await k.type("0a"); await write("값");
            const places = () => page.evaluate(where => { const s = document.querySelector(where), c = s.querySelector(".composition-view").getBoundingClientRect(), r = s.querySelector(".xterm-screen").getBoundingClientRect(), k = s.querySelector(".xterm-cursor")?.getBoundingClientRect(); return JSON.stringify([[c.x - r.x,c.y - r.y],k && [k.x - r.x,k.y - r.y]]); },stage);
            await until(async () => { const [syllable,cursor] = JSON.parse(await places()); return cursor && Math.abs(syllable[0] - cursor[0]) < 2 && syllable[0] < 20 && syllable[1] === 0; },"the syllable stands at the cursor of vim",2000); await shot("vim"); await commit("값"); await k.press("Escape"); await typeIn(":wq"); await delay(500);
            assert.equal(readFileSync(join(project,"새글.txt"),"utf8"),"가값나다\n");
        });
        await t.also("columns fit at every zoom, and Korean is copied whole",async () => {
            writeFileSync(join(project,"표.txt"),"가나다라마바사아자차|\nabcdefghijklmnopqrst|\n漢字韓國中文日本語字|\n😀😀😀😀😀😀😀😀😀😀|\n");
            for (const zoom of [.8,.9,1,1.1,1.25,1.5]) {
                await ime.send("Emulation.setDeviceMetricsOverride",{width:Math.round(1360 / zoom),height:Math.round(900 / zoom),deviceScaleFactor:zoom,mobile:false}); await delay(700); await screen.click(); await typeIn("clear; cat 표.txt"); await delay(500);
                const ends = await page.evaluate(where => [...document.querySelectorAll(where + " .xterm-rows > div")].filter(r => r.textContent.includes("|") && !r.textContent.includes("$")).map(r => { const walk = document.createTreeWalker(r,NodeFilter.SHOW_TEXT); for (let n; n = walk.nextNode();) if (n.data.includes("|")) { const range = document.createRange(), at = n.data.indexOf("|"); range.setStart(n,at); range.setEnd(n,at + 1); return Math.round((range.getBoundingClientRect().x - r.getBoundingClientRect().x) * 10) / 10; } }),stage);
                t.note("zoom " + zoom + ": " + ends.join(" ")); await shot("zoom-" + zoom); assert.ok(Math.max(...ends) - Math.min(...ends) < 2,"columns at zoom " + zoom + ": " + ends);
            }
            const rows = await screen.locator(".xterm-rows > div").evaluateAll(all => all.map(e => { const {x,y,height} = e.getBoundingClientRect(); return {x,y:y + height / 2}; })), wide = 156.5 / 20;
            const copy = async (row, from, to) => { await page.mouse.move(rows[row].x + from * wide,rows[row].y); await page.mouse.down(); await page.mouse.move(rows[row].x + to * wide,rows[row].y,{steps:5}); await page.mouse.up(); await k.press(mod === "Meta" ? "Meta+c" : "Control+Insert"); await delay(200); return page.evaluate(() => navigator.clipboard.readText()); };
            assert.deepEqual([await copy(0,0,20.8),await copy(0,2,6),await copy(3,0,20.8)],["가나다라마바사아자차|","나다","😀".repeat(10) + "|"]);
            await ime.send("Emulation.clearDeviceMetricsOverride"); await page.setViewportSize({width:1360,height:900}); await delay(500);
        });
        for (const tool of ["claude","codex"]) await t.also("the terminal of " + tool,async () => {
            await t.session(page,name,tool); await field.waitFor(); await page.getByRole("button",{name:"터미널로 보기"}).click(); await screen.waitFor(); await screen.click(); await delay(2500);
            await write("한글 갑"); await part("가","Backspace"); await part("값"); await delay(300); await shot(tool + "-open"); await ends.windows("값","Enter"); await t.sees(page,"답: 한글 값",undefined,15000);
            assert.equal(t.said[tool].filter(s => (s.text ?? s) === "한글 값").length,1); await write("둘째"); await delay(300); await shot(tool + "-second"); await ends.mac("째","Enter"); await t.sees(page,"답: 둘째",undefined,15000);
        });
    }
    await t.also("an automation out of a Korean sentence",async () => {
        await go("#v/automation"); const text = page.getByLabel("무엇을 자동으로 할까요?"); if (!await text.isVisible().catch(() => false)) await page.getByRole("button",{name:"새 자동화",exact:true}).first().click(); await text.waitFor(); await text.click();
        await write("아침마다 주문 정리해 줘"); await taken("Enter"); await delay(300); assert.ok(await text.isVisible(),"the Enter of the syllable starts nothing"); await commit("줘"); await k.press("Enter"); await delay(1500); await shot("automation");
        assert.ok(!await text.isVisible().catch(() => false),"Enter goes on");
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
