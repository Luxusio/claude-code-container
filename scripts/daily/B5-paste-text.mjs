// B5: text from the clipboard, pasted with the real key into the conversation, the terminal of Claude, Codex and a shell, a name and a commit message.
import { strict as assert } from "node:assert";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { delay, task, until, web, windows } from "./kit.mjs";

const {search,sessions} = createRequire(import.meta.url)("../real-tests/page-moves.cjs");
const key = "ControlOrMeta+v", terminalKey = windows || process.platform === "darwin" ? key : "Control+Shift+v";
const lines = (n, length, words = "가나다 abc ") => Array.from({length:n},(_,i) => `${i + 1} `.padEnd(length,words)).join("\n");
const asRows = text => "<table>" + text.split("\n").map(r => "<tr>" + r.split("\t").map(c => `<td>${c}</td>`).join("") + "</tr>").join("") + "</table>";
const cells = "품목\t값\n컵\t9,900\n접시\t12,000", pictures = "파일\t크기\nimage.png\t12";
/** What people copy. `html` and `picture` come along when it was copied in Word, Excel or on a web page. */
const samples = {
    "one line":{text:"한 줄 붙여넣기 one line"},
    "indented lines, tabs and empty lines":{text:"    if (값) {\n\t\t셋();\n\n\n    }\n끝"},
    "emoji and Korean from a Mac":{text:"👨‍👩‍👧‍👦 👍🏽 🇰🇷 ❤️ " + "각닭 한글 파일".normalize("NFD") + " 𠮷"},
    "Windows line ends":{text:"첫 줄\r\n둘째 줄\r\n\r\n넷째 줄"},
    "a line break at the end":{text:"끝에 줄바꿈\n"},
    "a path in the project":{text:"가게 shop/사진 1.png"},
    "a full path":{text:""},
    "a Windows path":{text:"C:\\Users\\홍 길동\\내 문서\\new.txt"},
    "Word or a web page":{text:"제목\n굵은 글 & <태그>",html:"<h1>제목</h1><p><b>굵은</b> 글 &amp; &lt;태그&gt;</p>"},
    "Excel cells":{text:cells,html:asRows(cells),picture:true},
    "Excel cells that name a picture":{text:pictures,html:asRows(pictures),picture:true},
    "marks of a shell":{text:"$HOME `date` \"a\" 'b' \\n !! # * ~ @없는것 %PATH%"},
};
const long = {"200 KB of Korean":{text:lines(1000,100)},"200 KB of code":{text:lines(2000,100,"const a = 1; ")}};
const plain = text => text.replace(/\r\n/g,"\n");
function same(got, wanted, what = "") {
    if (got === wanted) return;
    let at = 0;
    while (got?.[at] === wanted[at]) at++;
    const part = text => JSON.stringify(text?.slice(Math.max(0,at - 40),at + 100)) + " (" + text?.length + ")";
    throw new Error(`${what} differs from character ${at}: got ${part(got)}, not ${part(wanted)}`);
}

await task("B5","글 붙여넣기",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n","사진 1.png":"no picture"}}), sheet = join(project,"읽어보기.md");
    samples["a full path"].text = join(project,"사진 1.png");
    // Safari itself puts the parts of a syllable together that a Mac has taken apart, on every page: also in a plain textarea and in `getData`.
    if (web === "webkit" && process.platform === "darwin") samples["emoji and Korean from a Mac"].text = samples["emoji and Korean from a Mac"].text.normalize("NFC");
    // Takes one paste as a program with a full screen does, and keeps every byte of it.
    writeFileSync(join(t.home,"take.mjs"),`import {writeFileSync} from "node:fs";
        let all = ""; process.stdin.setRawMode(true); process.stdout.write("\\x1b[?2004hready");
        process.stdin.setEncoding("utf8").on("data",d => { all += d; if (all.endsWith("\\x1b[201~")) { writeFileSync(process.argv[2],all); process.stdout.write("\\x1b[?2004l taken\\r\\n"); process.exit(); } });`);
    t.settleClaude(project);
    t.settleCodex(project);
    const got = tool => tool === "claude" ? t.said.claude.map(s => s.raw.join("\n")) : t.said.codex;

    // CLIs change what is pasted, for example tabs. CCC has to give them the same as an ordinary terminal.
    const ordinary = {claude:{},codex:{}};
    for (const tool of ["claude","codex"]) await t.step(tool + " in an ordinary terminal takes the texts",async () => {
        const own = t.terminal(project,{cols:140});
        own.enter(tool);
        await own.sees(tool === "claude" ? /❯|^\s*> /m : "›",40000);
        await delay(2000);
        // Claude offers its auto mode first.
        if (own.screen().includes("esc to decline")) { own.type("\x1b"); await delay(1000); }
        for (const [name,{text}] of Object.entries({...samples,...long})) {
            const before = got(tool).length;
            own.type("\x1b[200~" + text.replace(/\r?\n/g,"\r") + "\x1b[201~");
            await delay(name in long ? 3000 : 700);
            own.type("\r");
            await until(() => got(tool).length > before,"the model gets: " + name);
            ordinary[tool][name] = got(tool)[before];
            await delay(1000);
        }
        own.close();
    });

    const server = await t.serve(project), {open} = await t.browser(), page = await open(server.url);
    const field = page.locator(".term").getByLabel("세션에 할 말"), screen = page.locator(".term-screen:not([hidden])");
    const paste = async (value, where = key) => {
        await page.evaluate(async ({text,html,picture}) => {
            const all = {"text/plain":new Blob([text],{type:"text/plain"})};
            if (html) all["text/html"] = new Blob([html],{type:"text/html"});
            if (picture) { const c = new OffscreenCanvas(40,20); c.getContext("2d").fillRect(0,0,20,20); all["image/png"] = await c.convertToBlob(); }
            await navigator.clipboard.write([new ClipboardItem(all)]);
        },value);
        await page.keyboard.press(where);
    };
    const quiet = () => until(async () => !await page.getByRole("button",{name:"멈추기"}).isVisible(),"the end of the turn");

    for (const tool of ["claude","codex"]) {
        await t.step(tool + ": a session is ready",async () => { await t.session(page,"가게 shop",tool); await field.waitFor({timeout:40000}); });
        for (const [name,value] of Object.entries(samples)) await t.also(`${tool}, conversation: ${name}`,async () => {
            const before = got(tool).length, text = plain(value.text);
            await field.click();
            await paste(value);
            await delay(200);
            const written = await field.inputValue(), files = await page.locator(".talk-files .talk-file").count();
            assert.equal(got(tool).length,before,"it was sent by itself");
            await page.keyboard.press("Enter");
            await until(() => got(tool).length > before,"the message at the model",10000);
            await quiet();
            same(written,text,"the field");
            assert.equal(files,0,"a picture was attached");
            // Claude takes every text that begins with a slash for a command, so CCC puts a word before it.
            same(got(tool)[before],(tool === "claude" && text.startsWith("/") ? "Message: " : "") + text.trimEnd(),"the message");
        });
        await t.picture(page,tool + "-talk");
        await t.also(tool + ", conversation: too long a text says so and stays",async () => {
            const before = got(tool).length, {text} = long["200 KB of code"], most = lines(300,100);
            await field.click();
            await paste({text});
            await page.locator(".talk-compose .ui-problem:visible").getByText("32,000자까지").waitFor();
            await t.picture(page,tool + "-too-long");
            await page.keyboard.press("Enter");
            await delay(500);
            same(await field.inputValue(),text);
            assert.equal(got(tool).length,before);
            // Pressed twice, it is there twice.
            await page.keyboard.press("ControlOrMeta+a");
            await paste({text:most.slice(0,15000)});
            await page.keyboard.press(key);
            await page.keyboard.press("Enter");
            await until(() => got(tool).length > before,"the message at the model");
            same(got(tool)[before],most.slice(0,15000).repeat(2).trimEnd());
            await quiet();
        });
        await t.step(tool + ": the terminal is shown",async () => {
            await page.getByRole("button",{name:"터미널로 보기"}).click();
            await page.getByRole("button",{name:"여기서 입력하기"}).click({timeout:3000}).catch(() => undefined);
            await screen.click();
        });
        for (const [name,value] of Object.entries({...samples,...long})) await t.also(`${tool}, terminal: ${name}`,async () => {
            const before = got(tool).length;
            await paste(value,terminalKey);
            await delay(name in long ? 4000 : 700);
            if (name in long || value.picture) await t.picture(page,tool + "-terminal-" + name.replaceAll(" ","-"));
            assert.equal(got(tool).length,before,"it was sent by itself");
            await page.keyboard.press("Enter");
            await until(() => got(tool).length > before,"the message at the model",10000);
            await delay(1000);
            const alike = text => text.replace(/(pasted_content id=")\w+/g,"$1");
            same(alike(got(tool)[before]),alike(ordinary[tool][name]));
        });
    }

    await t.step("shell: a session is ready",async () => { await t.session(page,"가게 shop","shell"); await delay(1500); await screen.click(); });
    const line = async text => { await page.keyboard.type(text); await page.keyboard.press("Enter"); };
    for (const [name,value] of Object.entries({...samples,...long})) await t.also(`shell, program: ${name}`,async () => {
        const to = join(t.home,"got.txt");
        await line(`node "${join(t.home,"take.mjs")}" "${to}"`);
        await t.sees(page,"ready");
        await delay(200);
        await paste(value,terminalKey);
        const from = Date.now();
        // The console of Windows hands on a long text slowly, in every terminal.
        await until(() => existsSync(to),"the end of the paste",name in long ? 60000 : 10000);
        if (name in long) console.log("     " + name + " arrived in " + (Date.now() - from) / 1000 + " s");
        await t.sees(page,"taken");
        const bytes = readFileSync(to,"utf8");
        rmSync(to);
        await line("clear");
        await until(async () => !(await t.screen(page)).includes("taken"),"an empty screen");
        same(bytes,"\x1b[200~" + plain(value.text).replaceAll("\n","\r") + "\x1b[201~");
    });
    // cmd.exe knows no pasted text: it runs every whole line, in every terminal of Windows.
    if (t.windows) t.skip("shell: a pasted command waits for Enter","cmd.exe runs each whole line that is pasted");
    else await t.also("shell: a pasted command waits for Enter",async () => {
        const ran = join(project,"ran.txt");
        await paste({text:"echo 하나 > ran.txt\r\n"},terminalKey);
        await delay(1000);
        await t.picture(page,"shell");
        assert.equal(existsSync(ran),false,"it ran by itself");
        await page.keyboard.press("Enter");
        await until(() => existsSync(ran),"the command");
        rmSync(ran);
    });

    await t.also("a pasted name is one line",async () => {
        await search(page,"가게");
        const mac = "한글 이름을 맥에서 길게 붙여넣기 하나 둘 셋 넷";
        for (const [given,wanted] of [["주문 화면\r\n고치기\n","주문 화면 고치기"],["👨‍👩‍👧 가족 ❤️","👨‍👩‍👧 가족 ❤️"],[mac.normalize("NFD"),mac]]) {
            const row = page.locator(".tree .session-row").first(), dialog = page.locator("dialog[open]");
            await row.hover();
            await row.getByRole("button",{name:/^세션 이름 바꾸기/}).click();
            await dialog.locator("input").click();
            await page.keyboard.press("ControlOrMeta+a");
            await paste({text:given});
            await t.picture(page,"rename");
            await page.keyboard.press("Enter");
            await dialog.waitFor({state:"detached"});
            const titles = (await sessions(page)).map(s => s.title);
            assert(titles.includes(wanted),JSON.stringify([titles,wanted]));
        }
        await t.picture(page,"renamed");
    });
    await t.also("a pasted commit message stays as it is",async () => {
        const panel = page.locator('[data-panel="git"]'), box = panel.locator(".git-commit textarea");
        await page.locator('[data-tool="git"]').click();
        for (const [name,value] of Object.entries(samples)) {
            const before = t.git(project,"rev-parse","HEAD");
            writeFileSync(sheet,name);
            await panel.locator(".git-graph .changes").click();
            await box.click();
            await paste(value);
            same(await box.inputValue(),plain(value.text),"the field");
            await delay(300);
            assert.equal(t.git(project,"rev-parse","HEAD"),before,"it was committed by itself");
            await panel.getByRole("button",{name:"변경 저장",exact:true}).click();
            await until(() => t.git(project,"rev-parse","HEAD") !== before,"the commit: " + name,10000);
            // Until the panel knows of it, the box still belongs to this commit and goes away with it.
            await panel.getByText("작업 중인 변경 없음").waitFor({timeout:10000});
            // Git itself makes one empty line of several, and CCC takes away the space around it.
            same(t.git(project,"log","-1","--format=%B"),plain(value.text).trim().replace(/\n{3,}/g,"\n\n"),name);
        }
        writeFileSync(sheet,"long");
        await panel.locator(".git-graph .changes").click();
        await box.click();
        await paste(long["200 KB of code"]);
        await panel.getByRole("button",{name:"변경 저장",exact:true}).click();
        await page.locator("dialog[open]").getByText("60,000자").waitFor({timeout:10000});
        await t.picture(page,"commit-too-long");
        await page.getByRole("button",{name:"닫기",exact:true}).click();
        same(await box.inputValue(),long["200 KB of code"].text,"the field");
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
