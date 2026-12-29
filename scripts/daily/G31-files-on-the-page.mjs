// G31: files on the page. Open what Claude wrote and what lies there, edit it while Claude changes it, and give files and a folder to Claude.
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { delay, task, until, windows } from "./kit.mjs";

const written = "# 행사 계획\n\n- 장소: 강당\n- 날짜: 7월 2일";
/** Claude writes when it is asked to, and names files the way it does after its work: on Windows with the letter of the drive. */
const answers = ({text, results, use}) => text.includes("이름이 이상한") ? undefined : results.length ? "`" + (windows ? join(folder,"src/계산 표.js") : "src/계산 표.js") + ":12`를 고쳤습니다. 자세한 것은 [계획.md](docs/계획.md)와 docs/계획.md:3 에 있습니다."
    : text.includes("계획을 써 줘") ? [use("Write",{file_path:join(folder,"docs/계획.md"),content:written})] : undefined;
let folder = "";
/** Another program of Windows has the file open, as Excel or a scanner does. `share`: what others may do meanwhile. Gives the way to close it. */
async function held(path, share) {
    const program = spawn("powershell.exe",["-NoProfile","-Command","$ErrorActionPreference = 'Stop'; $f = New-Object IO.FileStream($env:HELD_FILE,[IO.FileMode]::Open,[IO.FileAccess]::$env:HELD_ACCESS,[IO.FileShare]::$env:HELD_SHARE); 'it is held'; [void][Console]::In.ReadLine(); $f.Dispose()"],{env:{...process.env,HELD_FILE:path,HELD_SHARE:share,HELD_ACCESS:share === "None" ? "ReadWrite" : "Read"},windowsHide:true});
    let said = "", wrong = ""; program.stdout.on("data",d => { said += d; }); program.stderr.on("data",d => { wrong += d; });
    const ended = new Promise(done => program.on("exit",done));
    await until(() => said.includes("it is held") || program.exitCode !== null,"the other program has the file",20000); assert.equal(program.exitCode,null,wrong);
    return async () => { program.stdin.end("\n"); await ended; };
}

await task("G31","화면에서 파일 다루기",async t => {
    const name = "가게 shop", project = folder = t.folder(name,{git:true,files:{"읽어보기.md":"# 가게\n"}}), other = t.folder("다른 일",{files:{"남의 메모.txt":"다른 일\n"}}), given = join(t.home,"내 파일");
    t.settleClaude(project,other);
    writeFileSync(join(t.home,".claude/settings.json"),JSON.stringify({permissions:{defaultMode:"acceptEdits"}}));
    const put = (path, content) => { const to = join(project,path); mkdirSync(dirname(to),{recursive:true}); writeFileSync(to,content); return to; };
    const bytes = path => readFileSync(join(project,path));
    const long = "2026년 하반기 전사 워크숍 준비 회의록과 참석자 명단 및 예산 정리본 최종의 최종 수정본 " + "가".repeat(30) + ".txt";
    // What can be edited: the content before, and what one more line at the end makes of it.
    const texts = {
        "마지막 줄바꿈 없음.txt":["하나\n둘","하나\n둘\n셋"],
        "윈도우 표.csv":["이름,수량\r\n사과,3\r\n","이름,수량\r\n사과,3\r\n\r\n셋"],
        "엑셀 표.csv":["\uFEFF이름,수량\r\n사과,3\r\n","\uFEFF이름,수량\r\n사과,3\r\n\r\n셋"],
        "섞인 줄.txt":["하나\r\n둘\n셋\r\n","하나\r\n둘\n셋\r\n\n셋"],
        "설정.json":["{\n\t\"a\": 1  \n}\n","{\n\t\"a\": 1  \n}\n\n셋"],
        "안내.html":["<!doctype html>\n<p>안녕\u00a0하세요\u2028끝</p>\n","<!doctype html>\n<p>안녕\u00a0하세요\u2028끝</p>\n\n셋"],
        "빈 파일.txt":["","\n셋"],
        [long]:["길다\n","길다\n\n셋"],
    };
    for (const [file,[content]] of Object.entries(texts)) put(file,content);
    const closed = {
        "그림.png":Buffer.from("\x89PNG\r\n\x1a\n\0\0\0\rIHDR","latin1"), "문서.pdf":Buffer.from("%PDF-1.4\n\0\xff\xfe","latin1"), "예산.xlsx":Buffer.from([0x50,0x4b,3,4,0,0,0xff]),
        // What Excel saves in Korean Windows as "CSV".
        "옛 엑셀.csv":Buffer.from([0xc0,0xcc,0xb8,0xa7,0x0d,0x0a]), "서버.log":Buffer.alloc(30 * 1024 * 1024,"2026-07-01 12:00:00 INFO ok\n"),
    };
    for (const [file,content] of Object.entries(closed)) put(file,content);
    // Windows makes of it the mark "read only".
    put("보호됨.txt","그대로\n"); chmodSync(join(project,"보호됨.txt"),0o444);
    if (!windows) { symlinkSync("읽어보기.md",join(project,"바로가기.md")); }
    t.git(project,"add","-A"); t.git(project,"commit","-q","-m","파일들");

    const copied = join(t.home,"가게 사본");
    t.git(project,"worktree","add","-q",copied,"-b","copy");
    await t.step("another project and a second copy were opened on another day",async () => { for (const at of [other,project,copied]) await (await t.serve(at)).stop(); });
    const server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const {open,context} = await t.browser(), page = await open(server.url);
    const content = page.locator(".editor .document:not([hidden]) .cm-content"), status = page.locator(".editor .file-status").filter({visible:true}), title = page.locator(".editor .file-bar strong");
    const row = path => page.locator(`.files [data-path="${path}"]`);
    const show = async () => { const list = page.getByRole("button",{name:"파일",exact:true}).filter({visible:true}); if (!await page.locator(".files").isVisible().catch(() => false)) await list.first().click(); await page.locator(".files").waitFor(); };
    const opens = async path => { await show(); await row(path).click(); await until(async () => (await title.textContent()).endsWith(path.split("/").at(-1)) && await content.isVisible(),"the editor shows " + path,10000); };
    const save = () => page.keyboard.press("ControlOrMeta+s"), says = (text, timeout = 10000) => status.getByText(text).first().waitFor({timeout});
    const end = async text => { await content.click(); await page.keyboard.press("ControlOrMeta+End"); await page.keyboard.press("Enter"); if (text) await page.keyboard.insertText(text); };
    const field = page.locator(".term").getByLabel("세션에 할 말"), tray = page.locator(".talk-files").filter({visible:true}), chips = tray.locator(".talk-file"), texted = () => t.said.claude.map(s => s.text);
    /** Back from the editor to the conversation. */
    const talk = async () => { await page.evaluate(hash => { location.hash = hash; },session); await page.locator('[data-tab="session"]').click(); await field.waitFor(); };
    const drop = async (target, ...files) => {
        const box = await target.boundingBox(), cdp = await page.context().newCDPSession(page), at = {x:box.x + box.width / 2,y:box.y + box.height / 2,data:{items:[],files,dragOperationsMask:1}};
        for (const type of ["dragEnter","dragOver","drop"]) await cdp.send("Input.dispatchDragEvent",{type,...at});
        await cdp.detach();
    };

    await t.step("a session with Claude is ready",async () => { await t.session(page,name,"claude"); await field.waitFor(); });
    const session = page.url().split("#")[1];
    await t.step("Claude writes a file, and it opens as it is",async () => {
        await field.click(); await page.keyboard.insertText("계획을 써 줘"); await page.keyboard.press("Enter");
        await page.getByText("고쳤습니다").filter({visible:true}).first().waitFor({timeout:30000});
        await t.picture(page,"0-answer");
        await show();
        await row("docs").click();
        await opens("docs/계획.md");
        assert.equal(bytes("docs/계획.md").toString(),written);
        await t.picture(page,"1-written");
    });
    await t.also("files that are no text say why, and stay as they are",async () => {
        for (const [file,before] of Object.entries(closed)) {
            await row(file).click();
            const note = page.locator(".editor .file-status").filter({hasText:"여기서 열지 못했습니다"});
            await note.getByText("‘" + file + "’").waitFor({timeout:10000});
            assert.match(await note.innerText(),file === "서버.log" ? /2 MB 이하/ : /만든 프로그램에서 여세요/);
            assert.ok(bytes(file).equals(before));
        }
        await t.picture(page,"2-closed");
    });
    await t.also("opening and looking changes no byte",async () => {
        for (const [file,[before]] of Object.entries(texts)) {
            const {mtimeMs,ino} = statSync(join(project,file));
            await opens(file); await content.click(); await save();
            assert.equal(bytes(file).toString(),before);
            assert.deepEqual([statSync(join(project,file)).mtimeMs,statSync(join(project,file)).ino],[mtimeMs,ino]);
        }
    });
    for (const [file,[before,after]] of Object.entries(texts)) await t.also("one line more in " + file.slice(0,20),async () => {
        await opens(file);
        await end("셋");
        await save();
        await says("저장하고 디스크 내용을 확인했습니다.");
        assert.equal(JSON.stringify(bytes(file).toString()),JSON.stringify(after));
        await page.keyboard.press("ControlOrMeta+z"); await page.keyboard.press("ControlOrMeta+z");
        await save();
        await until(() => bytes(file).toString() === before,"undone and saved, the old bytes are back",10000);
    });
    await t.also("a file that is write-protected says so and keeps the words",async () => {
        await opens("보호됨.txt");
        await end("내 말");
        await save();
        await until(async () => /쓰기|보호|권한/.test(await status.innerText()),"why it was not saved",10000);
        await t.picture(page,"3-protected");
        assert.equal(bytes("보호됨.txt").toString(),"그대로\n");
        assert.match(await content.innerText(),/내 말/);
        chmodSync(join(project,"보호됨.txt"),0o644);
        await save();
        await says("저장하고 디스크 내용을 확인했습니다.");
        assert.equal(bytes("보호됨.txt").toString(),"그대로\n\n내 말");
    });
    if (windows) await t.also("a table that is open in Excel is not saved, says so, keeps the words, and is saved once Excel is closed",async () => {
        const file = "윈도우 표.csv", [before,after] = texts[file], close = await held(join(project,file),"Read");
        try {
            await opens(file); await end("셋"); await save();
            await says("다른 프로그램이 이 파일을 열고 있어 저장하지 않았습니다."); await t.picture(page,"3-held");
            assert.equal(bytes(file).toString(),before); assert.match(await content.innerText(),/셋/);
            assert.deepEqual(readdirSync(project).filter(name => name.endsWith(".ccc")),[],"nothing is left beside it");
        } finally { await close(); }
        await save(); await says("저장하고 디스크 내용을 확인했습니다."); assert.equal(bytes(file).toString(),after);
    });
    if (windows) await t.also("a file that another program lets nobody read says that, and opens once it is closed",async () => {
        const file = "마지막 줄바꿈 없음.txt", note = page.locator(".editor .file-status").filter({hasText:"여기서 열지 못했습니다"}); let close = await held(join(project,file),"None");
        assert.throws(() => bytes(file),{code:"EBUSY"});
        try { await show(); await row(file).click(); await note.getByText("다른 프로그램이 이 파일을 열고 있어 읽지 못했습니다.").waitFor({timeout:10000}); await t.picture(page,"3-locked"); } finally { await close(); }
        await row(file).click(); await until(async () => (await title.textContent()).endsWith(file) && await content.isVisible(),"the editor shows it",10000);
        await end("내 말"); close = await held(join(project,file),"None");
        try { await save(); await says("다른 프로그램이 이 파일을 열고 있어 읽지 못했습니다."); await t.picture(page,"3-locked-save"); assert.match(await content.innerText(),/내 말/); } finally { await close(); }
        await save(); await says("저장하고 디스크 내용을 확인했습니다."); assert.equal(bytes(file).toString(),"하나\n둘\n내 말");
    });
    if (windows) await t.also("a file named nul, as a command of Git Bash leaves it, is a file like others",async () => {
        const nul = "\\\\?\\" + join(project,"nul"); writeFileSync(nul,"x\n");
        try {
            await show(); await page.locator(".files").getByRole("button",{name:"파일 목록 새로고침"}).click(); await opens("nul"); await end("셋"); await save();
            await says("저장하고 디스크 내용을 확인했습니다."); assert.equal(readFileSync(nul,"utf8"),"x\n\n셋"); await t.picture(page,"3-nul"); await opens("빈 파일.txt");
        } finally { rmSync(nul); }
    });
    await t.also("Claude changes the file that the user edits: nothing is lost before the user chose",async () => {
        await opens("docs/계획.md");
        await end("내가 쓴 줄");
        put("docs/계획.md",written + "\n- 클로드가 쓴 줄\n");
        await says("다른 프로그램이 이 파일을 바꿨습니다.");
        await save();
        await delay(500);
        assert.equal(bytes("docs/계획.md").toString(),written + "\n- 클로드가 쓴 줄\n");
        assert.match(await content.innerText(),/내가 쓴 줄/);
        await t.picture(page,"4-both");
        await status.getByRole("button",{name:"내 편집으로 덮어쓰기"}).click();
        await says("저장하고 디스크 내용을 확인했습니다.");
        assert.equal(bytes("docs/계획.md").toString(),written + "\n- 내가 쓴 줄");
        // Saved at once, before the page had a look.
        await end("또 쓴 줄");
        put("docs/계획.md","# 새로\n");
        await save();
        await says("다른 프로그램이 이 파일을 바꿨습니다.");
        assert.equal(bytes("docs/계획.md").toString(),"# 새로\n");
        await status.getByRole("button",{name:"디스크 내용으로 바꾸기"}).click();
        await until(async () => (await content.innerText()).trim() === "# 새로","the content of the disk");
        put("docs/계획.md","# 새로\n더\n");
        await until(async () => /더/.test(await content.innerText()),"a change without own edits shows by itself",10000);
    });
    await t.also("a file that is renamed or deleted while it is edited can be kept",async () => {
        await opens("docs/계획.md");
        await end("아직 안 저장");
        renameSync(join(project,"docs"),join(project,"문서"));
        await says("삭제되었거나 이름이 바뀌었습니다");
        await t.picture(page,"5-renamed");
        await status.getByRole("button",{name:"다시 만들기"}).click();
        await says("저장하고 디스크 내용을 확인했습니다.");
        assert.equal(bytes("docs/계획.md").toString(),"# 새로\n더\n\n아직 안 저장");
        assert.equal(bytes("문서/계획.md").toString(),"# 새로\n더\n");
    });
    await t.also("words that are not saved stay through another session, another project and another file",async () => {
        await end("기다리는 줄");
        const has = async () => { await page.locator('[data-tab="editor"]').click(); await until(async () => await content.isVisible() && /기다리는 줄/.test(await content.innerText()),"the words that wait",10000); };
        await t.session(page,name,"shell");
        await has();
        await t.session(page,"다른 일","shell");
        await delay(1000);
        await show();
        await row("남의 메모.txt").click();
        await until(async () => (await title.textContent()) === "남의 메모.txt","the file of the other project",10000);
        assert.equal(await page.locator("dialog[open]").count(),0);
        await t.picture(page,"6-elsewhere");
        await page.evaluate(hash => { location.hash = hash; },session);
        await page.locator('[data-tab="editor"]').click();
        await has();
        await row("설정.json").click();
        await page.locator("dialog[open]").getByText("변경을 버리고 다른 파일을 열까요?").waitFor();
        await page.keyboard.press("Escape");
        await has();
        // A click on the cross of the tab, and closing the page, both ask.
        let asked = 0;
        page.once("dialog",async d => { asked++; assert.equal(d.type(),"beforeunload"); await d.dismiss(); });
        await page.close({runBeforeUnload:true});
        await until(() => asked,"the browser asks before the page closes",10000);
        await has();
        await content.click();
        await save();
        await says("저장하고 디스크 내용을 확인했습니다.");
        assert.match(bytes("docs/계획.md").toString(),/기다리는 줄$/);
    });

    mkdirSync(join(given,"사진 폴더/안"),{recursive:true}); mkdirSync(join(given,"둘"));
    const mine = (path, text) => { writeFileSync(join(given,path),text); return join(given,path); };
    const one = mine("메모.txt","하나\r\n"), two = mine("둘/메모.txt","둘"), none = mine("비었음.txt",""), longest = mine(long,"긴 이름"), photos = join(given,"사진 폴더"); mine("사진 폴더/안/1.txt","1");
    const arrived = count => until(async () => await chips.count() === count && !await tray.getByText("전달하는 중").count(),count + " files are there",10000);
    /** Whether the page believes that the server is away. */
    const away = () => page.getByText(/연결이 끊|연결하는 중|다시 연결/).filter({visible:true}).allInnerTexts();
    const sends = async (words, files) => {
        const before = texted().length;
        await field.click(); if (words) await page.keyboard.insertText(words);
        await page.keyboard.press("Enter");
        const text = await until(() => texted().slice(before).find(s => s.includes("Attached files:")),"Claude hears of the files"), paths = [...text.matchAll(/^- (.*)$/gm)].map(m => m[1]);
        assert.equal(paths.length,files.length,text);
        assert.equal(new Set(paths).size,files.length);
        for (const [i,path] of paths.entries()) assert.deepEqual(readFileSync(path),readFileSync(files[i]),path);
        await until(async () => !await page.getByRole("button",{name:"멈추기"}).isVisible(),"the end of the answer");
        return text;
    };
    await t.also("two files of one name, an empty one and one with a very long name arrive",async () => {
        await talk();
        await drop(field,one,two,none,longest);
        await arrived(4);
        await t.picture(page,"7-dropped");
        assert.equal(await tray.locator(".warn").count(),0,await tray.innerText());
        await sends("이 파일들 봐 줘",[one,two,none,longest]);
    });
    await t.also("a folder among the files says what to do, and the others still arrive",async () => {
        await talk();
        await drop(field,one,photos,two);
        await until(async () => await chips.count() && !await tray.getByText("전달하는 중").count(),"an answer to all three",10000);
        await t.picture(page,"8-folder");
        assert.deepEqual(await away(),[],"the server is there");
        const warned = await tray.locator(".warn").allInnerTexts();
        assert.equal(warned.length,1,String(warned));
        assert.match(warned[0],/폴더라면 안에 있는 파일을 골라 첨부하세요/);
        await page.getByRole("button",{name:"사진 폴더 빼기"}).click();
        await sends("나머지만",[one,two]);
    });
    await t.also("names that no file of Windows may have arrive all the same",async () => {
        await talk();
        const names = ["회의: 3시?.txt","con.txt","끝에 점.","보고서~1.txt","aux","a<b>|\"c\".md"], asked = page.waitForEvent("filechooser",{timeout:5000}), before = texted().length;
        await page.getByRole("button",{name:"파일 첨부"}).click();
        await (await asked).setFiles(names.map((name,i) => ({name,mimeType:"text/plain",buffer:Buffer.from("내용 " + i)})));
        await arrived(names.length); assert.equal(await tray.locator(".warn").count(),0,await tray.innerText()); await t.picture(page,"8-names");
        await field.click(); await page.keyboard.insertText("이름이 이상한 파일"); await page.keyboard.press("Enter");
        const text = await until(() => texted().slice(before).find(s => s.includes("Attached files:")),"Claude hears of the files");
        assert.deepEqual([...text.matchAll(/^- (.*)$/gm)].map(m => readFileSync(m[1],"utf8")),names.map((_,i) => "내용 " + i));
        // Claude opens each of them itself.
        const read = await until(() => t.said.claude.slice(before).find(s => s.results.length === names.length)?.results,"Claude has read them");
        // It reads several at once and tells them in any order.
        for (const [i,name] of names.entries()) assert.ok(read.some(r => r.includes("내용 " + i)),"Claude reads " + name + ", it said " + JSON.stringify(read));
        await until(async () => !await page.getByRole("button",{name:"멈추기"}).isVisible(),"the end of the answer");
    });
    await t.also("a file that is gone before it was sent says so",async () => {
        await talk();
        const brief = mine("잠깐.txt","잠깐"), asked = page.waitForEvent("filechooser",{timeout:5000});
        await page.getByRole("button",{name:"파일 첨부"}).click();
        const chooser = await asked;
        // The user picked it, and another program removes it before the page has read it.
        await page.evaluate(() => { document.addEventListener("change",event => { event.stopImmediatePropagation(); const {target} = event; setTimeout(() => target.dispatchEvent(new Event("change")),1000); },{capture:true,once:true}); });
        await chooser.setFiles([brief]);
        rmSync(brief);
        await tray.locator(".warn").getByText("다시 첨부하세요").waitFor({timeout:10000});
        await t.picture(page,"9-gone");
        assert.deepEqual(await away(),[],"the server is there");
        await page.getByRole("button",{name:"잠깐.txt 빼기"}).click();
    });
    await t.also("a table from a spreadsheet stays a table of words",async () => {
        const table = "이름\t수량\n사과\t3\n배\t\n";
        await talk();
        await page.evaluate(async text => navigator.clipboard.write([new ClipboardItem({"text/plain":new Blob([text],{type:"text/plain"}),"text/html":new Blob(["<table><tr><td>이름</td><td>수량</td></tr></table>"],{type:"text/html"}),
            "image/png":await new Promise(done => { const c = document.createElement("canvas"); c.width = c.height = 20; c.getContext("2d").fillRect(0,0,20,20); c.toBlob(done); })})]),table);
        await field.click();
        await page.keyboard.press("ControlOrMeta+v");
        await until(async () => await field.inputValue() === table,"the table in the box, it has " + JSON.stringify(await field.inputValue()),5000);
        assert.equal(await chips.count(),0);
        const before = texted().length;
        await page.keyboard.press("Enter");
        await until(() => t.said.claude.slice(before).some(s => s.raw.some(r => r.includes("사과\t3\n배"))),"the table reaches Claude");
    });
    await t.also("a file that was put in and taken out does not go along",async () => {
        await talk();
        await drop(field,one); await arrived(1);
        await page.getByRole("button",{name:"메모.txt 빼기"}).click();
        const before = texted().length;
        await field.click(); await page.keyboard.insertText("파일 없이"); await page.keyboard.press("Enter");
        const text = await until(() => texted().slice(before).find(s => s.includes("파일 없이")),"the words");
        assert.ok(!text.includes("Attached files:"));
    });
    await t.also("a copy that is disconnected while its file is edited: the words stay in sight, and the page says what to do",async () => {
        await show();
        await page.locator(".files").getByRole("combobox").click();
        await page.getByText("가게 사본").filter({visible:true}).last().click();
        await page.locator(".files").getByRole("combobox").filter({hasText:"가게 사본"}).waitFor();
        // Git for Windows writes the ends of lines anew in a copy.
        const there = readFileSync(join(copied,"설정.json"),"utf8");
        await opens("설정.json");
        await end("내가 쓴 줄");
        await page.getByRole("button",{name:"더보기"}).filter({visible:true}).first().click();
        await page.getByText("저장소",{exact:true}).filter({visible:true}).first().click();
        await page.locator(".repos-folder").filter({hasText:"가게 사본"}).getByRole("button",{name:"연결 해제"}).click();
        await page.locator("dialog[open]").getByRole("button",{name:"연결 해제"}).click();
        await page.locator('[data-tab="editor"]').click();
        await says("저장하지 않은 내용은 복사해 두고");
        assert.match(await content.innerText(),/내가 쓴 줄/);
        await t.picture(page,"10-disconnected");
        assert.equal(readFileSync(join(copied,"설정.json"),"utf8"),there);
    });
    assert.ok(existsSync(join(other,"남의 메모.txt")));
    await t.step("the page holds nothing back any more, and the server ends",async () => { assert.equal(context.pages().length,1); await server.stop(); });
},{claude:answers});
