// G22: somebody who lives in the terminals of the page: vim, less, git log, keys, the mouse, much output, two windows of different sizes,
// and at the end `ccc` in a terminal of their own beside the page. The last part needs Docker (DAILY_ENGINE=none leaves it out).
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { delay, task, until, windows } from "./kit.mjs";
import { cleanUp, engine } from "./containers.mjs";

await task("G22","터미널에서 사는 사람",async t => {
    const missing = windows ? ["a Unix shell"] : ["vim","less","python3"].filter(tool => spawnSync("sh",["-c","command -v " + tool]).status !== 0);
    if (missing.length) return t.skip("a day in the terminal","this computer has no " + missing.join(", "));
    if (process.platform === "linux") t.env.LANG = "C.UTF-8";
    // `ccc` would look for a picture in the clipboard of this computer.
    delete t.env.DISPLAY; delete t.env.WAYLAND_DISPLAY;
    if (engine !== "none") t.env.CCC_RUNTIME = engine;
    const name = "day" + Math.random().toString(36).slice(2,8), project = t.folder(name,{git:true,files:{
        "mise.toml":"[tools]\n",
        "글.txt":Array.from({length:300},(_,i) => `${i + 1}번째 줄 가나다`).join("\n") + "\n",
        // Prints every key as the program gets it. `mouse`: asks for the mouse in the way of old programs, which take its place as bytes.
        "keys.py":"import sys,termios,tty,os\nmouse='mouse' in sys.argv\nold=termios.tcgetattr(0)\ntty.setraw(0)\ndef say(t): sys.stdout.write(t); sys.stdout.flush()\nsay('\\x1b[?1000hMOUSE\\r\\n' if mouse else 'KEYS\\r\\n')\nb=b''\nwhile b!=b'q':\n  b=os.read(0,100); say('<'+b.hex()+'>\\r\\n')\nsay('\\x1b[?1000l'); termios.tcsetattr(0,termios.TCSADRAIN,old)\n",
        // Uses the whole window as tmux and less do: a part that scrolls alone, other arrow keys, no cursor, the mouse, lines cut at the edge.
        "full.py":"import sys,time,shutil,signal\ndef draw(*a):\n  c,r=shutil.get_terminal_size()\n  sys.stdout.write('\\x1b[2J'+''.join('\\x1b[%d;1H%s'%(y,('L%d '%y).ljust(c-1,'=')+'|') for y in range(1,r+1))+'\\x1b[2;4r'); sys.stdout.flush()\nsys.stdout.write('\\x1b[?1049h\\x1b[?25l\\x1b[?1h\\x1b=\\x1b[?7l\\x1b[?1003h\\x1b[?1006h'); draw()\nsize=shutil.get_terminal_size()\nwhile 1:\n  time.sleep(.1)\n  if size!=shutil.get_terminal_size(): size=shutil.get_terminal_size(); draw()\n"}});
    for (let i = 1; i <= 60; i++) t.git(project,"commit","-q","--allow-empty","-m","커밋 " + i);
    const server = await t.serve(project), {open} = await t.browser(), page = await open(server.url);
    const stage = '[data-panel="session"] .term-screen:not([hidden])', screen = page.locator(stage), k = page.keyboard, ime = await page.context().newCDPSession(page);
    const lines = async (from = page) => (await t.screen(from)).split("\n"), enter = async text => { await k.type(text); await k.press("Enter"); };
    const line = (text, from = page, timeout = 5000) => until(async () => (await lines(from)).some(l => l.trim() === text),"the line " + text,timeout);
    const prompt = () => until(async () => (await lines()).findLast(l => l) === "$","the prompt",10000);
    /** As a Korean keyboard does it. The last part ends the syllable. */
    const compose = async (...syllables) => { for (const parts of syllables) {
        for (const text of parts) { await ime.send("Input.imeSetComposition",{text,selectionStart:text.length,selectionEnd:text.length}); await delay(40); }
        await ime.send("Input.insertText",{text:parts.at(-1)}); await delay(30);
    } };
    /** The middle of a cell, both counted from 0. */
    const cell = async (x, y) => {
        const box = await screen.locator(".xterm-screen").boundingBox(), rows = await screen.locator(".xterm-rows > div").count();
        const wide = await screen.locator(".xterm-rows").evaluate(e => { const pen = document.createElement("canvas").getContext("2d"), {fontSize,fontFamily} = getComputedStyle(e); pen.font = fontSize + " " + fontFamily; const {width} = e.closest(".xterm-screen").getBoundingClientRect(); return width / Math.round(width / pen.measureText("W").width); });
        return [box.x + (x + .5) * wide,box.y + (y + .5) * box.height / rows];
    };
    const copied = async () => { await k.press(process.platform === "darwin" ? "Meta+c" : "Control+Insert"); await delay(300); return page.evaluate(() => navigator.clipboard.readText()); };
    const find = async (from, title) => {
        await from.locator(".tree .project").filter({hasText:name}).first().click();
        const list = from.locator(".thread-narrow").getByRole("button",{name:/^스레드 \d/}), entry = from.getByText(title,{exact:true}).last();
        await until(async () => await entry.isVisible() || await list.isVisible(),"the sessions of the project",10000);
        if (!await entry.isVisible()) await list.click();
        await entry.click();
        await from.locator(stage).waitFor();
    };

    await t.step("a shell",async () => {
        await t.session(page,name,"shell");
        await until(async () => /[$#%>]\s*$/.test((await t.screen(page)).trimEnd()),"a prompt",15000);
        await screen.click(); await enter("PS1='$ '; clear"); await prompt();
    });
    await t.also("vim takes Korean, follows the side bar and the window, and comes back after Ctrl+Z",async () => {
        await enter("vim -u NONE -N -c 'set nu ruler laststatus=2' 글.txt"); await t.sees(page,"300L");
        const fills = async () => { const {length} = (await lines()).findLast(l => l.includes("글.txt")) ?? ""; return length; };
        await k.press("Control+f"); await k.press("o"); await compose(["ㅎ","하","한"],["ㄱ","그","글"]); await k.type(" abc"); await k.press("Escape");
        await line("46 한글 abc").catch(() => t.sees(page,"한글 abc"));
        const before = await fills();
        await page.getByRole("button",{name:"사이드바 접기"}).click(); await until(async () => await fills() > before,"vim uses the room of the side bar",5000); await t.picture(page,"vim-wide");
        await page.setViewportSize({width:900,height:500}); await until(async () => (await lines()).length < 30 && (await t.screen(page)).includes("한글 abc"),"vim in a small window",5000); await t.picture(page,"vim-small");
        await page.setViewportSize({width:1360,height:900}); await page.locator("[data-tip^='사이드바']:visible").first().click(); await until(async () => await fills() === before,"vim as before",5000);
        await screen.click(); await k.press("Control+z"); await t.sees(page,/Stopped|suspended/); // bash and zsh
        await enter("fg"); await t.sees(page,"한글 abc"); await enter(":wq"); await prompt();
        assert.match(readFileSync(join(project,"글.txt"),"utf8"),/^한글 abc$/m);
    });
    await t.also("less and git log turn their pages with the wheel, the keys and a search",async () => {
        await enter("clear; less 글.txt"); await t.sees(page,"1번째 줄"); await screen.hover(); await page.mouse.wheel(0,600); await until(async () => !(await lines())[0].startsWith("1번째"),"the wheel turns the page",5000);
        await enter("/200번"); await until(async () => (await lines())[0].startsWith("200번째"),"the search",5000); await k.press("q"); await prompt();
        await enter("git log"); await t.sees(page,"커밋 60"); await k.press("Shift+G"); await t.sees(page,"처음"); await k.press("q"); await prompt();
    });
    await t.also("Korean goes on being composed while a program prints",async () => {
        await enter("clear; (while :; do printf .; sleep .02; done) & sleep 1; read -r x; { kill $!; wait; } 2>/dev/null; echo; echo \"[$x]\""); await delay(1300);
        await k.type("ab "); await compose(["ㅎ","하","한"],["ㄱ","그","글"]); await k.press("Backspace"); await compose(["ㄱ","구","국"]); await k.press("Enter"); await line("[ab 한국]"); await prompt();
    });
    await t.also("a line that the window broke is copied as one, and a double click takes a word",async () => {
        await enter("clear; seq -s, 400; echo; echo '가나다라 마바사'"); await line("가나다라 마바사"); // On a Mac seq ends without a new line.
        await page.mouse.move(...await cell(0,0)); await page.mouse.down(); await page.mouse.move(...await cell(60,5),{steps:6}); await page.mouse.up(); await t.picture(page,"selected");
        const text = await copied(); assert.ok(text.length > 500 && Array.from({length:400},(_,i) => i + 1).join(",").startsWith(text),JSON.stringify(text));
        await page.mouse.dblclick(...await cell(2,(await lines()).indexOf("가나다라 마바사"))); assert.equal(await copied(),"가나다라");
    });
    await t.also("whoever scrolled up stays there while more is printed, and Ctrl+C ends a flood at once",async () => {
        await enter("clear; for i in $(seq 400); do echo row $i; sleep .02; done"); await t.sees(page,"row 100"); await screen.hover(); await page.mouse.wheel(0,-600); await delay(300);
        const [top] = await lines(); await delay(2000); assert.equal((await lines())[0],top); await k.press("Control+c");
        await enter("yes 가나다라마바사"); await delay(1500); const from = Date.now(); await k.press("Control+c"); await enter("echo DO''NE"); await line("DONE"); t.note("Ctrl+C in a flood: " + (Date.now() - from) + " ms"); await prompt();
    });
    const heard = async () => (await lines()).flatMap(l => /^<(\w+)>$/.exec(l)?.[1] ?? []);
    await t.also("a program hears every key",async () => {
        await enter("clear; python3 keys.py"); await line("KEYS");
        const keys = {"Alt+b":"1b62","Alt+.":"1b2e","Control+r":"12","Control+w":"17","Control+k":"0b","Control+l":"0c","Control+Space":"00","Control+d":"04","Control+z":"1a","Shift+Tab":"1b5b5a","Control+ArrowLeft":"1b5b313b3544","F5":"1b5b31357e","Alt+Backspace":"1b7f","Escape":"1b"};
        // On a Mac, Option with a letter writes another letter, as in its own Terminal.
        const letters = process.platform === "darwin" ? {"Alt+b":["∫","KeyB",66],"Alt+.":["≥","Period",190]} : {};
        for (const [key,[text]] of Object.entries(letters)) keys[key] = Buffer.from(text).toString("hex");
        for (const key of Object.keys(keys)) {
            if (!letters[key]) await k.press(key); else { const [text,code,windowsVirtualKeyCode] = letters[key], event = {key:text,code,windowsVirtualKeyCode,modifiers:1}; await ime.send("Input.dispatchKeyEvent",{type:"keyDown",text,...event}); await ime.send("Input.dispatchKeyEvent",{type:"keyUp",...event}); }
            await delay(80);
        }
        await until(async () => (await heard()).length === Object.keys(keys).length,"all keys",5000).catch(() => undefined); const got = await heard();
        await k.type("q"); await prompt(); assert.deepEqual(got,Object.values(keys));
    });
    await t.also("a program that knows only the old way hears of the mouse, also far to the right",async () => {
        await enter("clear; python3 keys.py mouse"); await line("MOUSE");
        for (const [x,y] of [[4,20],[119,20]]) { await page.mouse.click(...await cell(x,y)); await delay(300); }
        const code = (button, x) => "1b5b4d" + [32 + button,33 + x,33 + 20].map(n => n.toString(16).padStart(2,"0")).join(""), all = [4,119].map(x => code(0,x) + code(3,x)).join("");
        await until(async () => (await heard()).join("").length >= all.length,"the clicks",3000).catch(() => undefined); const got = (await heard()).join(""); await t.picture(page,"old-mouse");
        await k.type("q"); await prompt(); assert.equal(got,all);
    });
    await t.also("after a full screen program was killed, reset brings the terminal back",async () => {
        await enter("clear; python3 full.py & sleep 1; kill -9 $!; wait"); await delay(1800); await enter("reset"); await delay(1500); await enter("echo da''noch"); await line("danoch"); await t.picture(page,"after-kill");
        await page.mouse.move(500,300); await page.mouse.move(700,500); await prompt();
    });
    await t.also("the page read anew after much output shows vim as it was, and the shell behind it",async () => {
        await enter("clear; seq 60000; vim -u NONE 글.txt"); await t.sees(page,"301 lines"); await k.press("Control+f"); await delay(500); const before = await lines();
        await page.reload(); await until(async () => JSON.stringify(await lines()) === JSON.stringify(before),"the same screen",10000);
        await screen.click(); await enter(":q!"); await line("60000"); await prompt(); await enter("clear"); await prompt();
    });
    const other = await t.browser({width:900,height:560,other:true}), small = await other.open(server.url);
    await t.also("two windows of different sizes: the program follows the one that types",async () => {
        await enter("stty size"); await until(async () => /^\d+ \d+$/m.test(await t.screen(page)),"the size",5000); const [,wide] = /^\d+ (\d+)$/m.exec(await t.screen(page));
        await enter("vim -u NONE 글.txt"); await t.sees(page,"301 lines"); await find(small,"터미널 1"); await t.sees(small,"1번째 줄"); await t.picture(small,"watches");
        await small.getByRole("button",{name:"여기서 입력하기"}).click(); await until(async () => (await lines(small)).length < 35 && (await lines()).length < 35,"both show the small size",5000); await t.picture(page,"follows");
        await small.keyboard.type("o작은 창"); await small.keyboard.press("Escape"); await line("작은 창");
        await page.getByRole("button",{name:"여기서 입력하기"}).click(); await until(async () => (await lines()).length > 40,"the large size again",5000); await enter(":q!"); await prompt();
        await enter("clear; stty size"); await until(async () => (await lines()).some(l => l.endsWith(" " + wide)),"the width from before",5000);
    });
    await small.close();
    if (engine === "none") return t.skip("ccc in a terminal beside the page","no Docker here");
    const one = t.terminal(project,{cols:100,rows:30});
    try {
        await t.step("ccc shell in a terminal of the user, and the same session in the page",async () => {
            one.enter("PS1='mine> '; clear"); one.enter("ccc shell"); await one.sees(/ccc@\S+:\S+\$ *$/,90000); one.enter("python3 full.py"); await one.sees("L30 =",10000);
            await find(page,"터미널 2"); await t.sees(page,"L30 ="); await page.getByRole("button",{name:"여기서 입력하기"}).click(); await t.sees(page,"L40 =",undefined,5000); await t.picture(page,"taken");
            one.type("x"); await until(async () => !(await t.screen(page)).includes("L40 ="),"the size of the terminal again",5000); await t.picture(page,"given-back");
        });
        await t.step("closed in the page, it leaves the terminal of the user as it was",async () => {
            await page.getByRole("button",{name:"더보기",exact:true}).click(); await page.locator("[popover]:popover-open").getByRole("button",{name:"닫기",exact:true}).click();
            const sure = page.getByRole("dialog").getByRole("button",{name:"닫기"}); await sure.click({timeout:3000}).catch(() => undefined);
            await one.sees("[ccc] This session was ended in CCC Web.",60000); one.enter("clear; seq 20; echo " + "=".repeat(150)); await one.sees("=".repeat(150) + "\n",5000);
            const text = one.screen(); assert.ok(text.includes("\n9\n10\n11\n12\n13\n14\n15\n16\n17\n18\n19\n20\n"),"all lines are there:\n" + text);
        });
    } finally { cleanUp(t.home); }
});
