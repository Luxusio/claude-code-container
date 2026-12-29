// G53: the day of a data analyst in Python. Claude writes and runs scripts and shows plots, the person looks at them on the page, changes a number and compares the
// old plot with the new one. Then a long computation that draws its progress over and over on one line, with the page closed meanwhile, a Python prompt that stays open,
// a table of 300,000 lines printed by mistake, notebooks with pictures in them, and a result of 300 MB that must stay out of what is saved.
import { spawnSync } from "node:child_process";
import { strict as assert } from "node:assert";
import { closeSync, existsSync, openSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { delay, task, until, windows } from "./kit.mjs";

const sales = "월,매출\r\n" + [31,28,45,39,52,61,58,49,66,72,69,88].map((n,i) => `${i + 1}월,${n}`).join("\r\n") + "\r\n";
/** A plot as a person without matplotlib makes it. The number of the settings decides how high its bars are, and which color they have. */
const plot = `import csv, os, struct, zlib
from 설정 import 배율, 색
rows = [int(r["매출"]) for r in csv.DictReader(open("자료/판매.csv", encoding="utf-8-sig", newline=""))]
W, H = 960, 540
dots = [bytearray(b"\\xff\\xff\\xff" * W) for _ in range(H)]
for i, n in enumerate(rows):
    for y in range(H - 40 - n * 배율, H - 40):
        if y >= 0: dots[y][(60 + i * 72) * 3:(108 + i * 72) * 3] = bytes(색) * 48
for x in range(50, 930): dots[H - 40][x * 3:x * 3 + 3] = b"\\x33\\x33\\x33"
part = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
os.makedirs("그림", exist_ok=True)
with open("그림/월별 매출.png", "wb") as f:
    f.write(b"\\x89PNG\\r\\n\\x1a\\n" + part(b"IHDR", struct.pack(">IIBBBBB", W, H, 8, 2, 0, 0, 0)) + part(b"IDAT", zlib.compress(b"".join(b"\\0" + bytes(d) for d in dots))) + part(b"IEND", b""))
bars = "".join(f'<rect x="{60 + i * 72}" y="{500 - n * 배율}" width="48" height="{n * 배율}" fill="rgb{tuple(색)}"/>' for i, n in enumerate(rows))
with open("그림/월별 매출.svg", "w", encoding="utf-8") as f:
    f.write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 540" width="960" height="540"><rect width="960" height="540" fill="white"/>{bars}</svg>\\n')
print("그림 저장: 배율", 배율)
`;
/** Twenty minutes, one line that is written over and over. Ctrl+C keeps what is done, as people write it. */
const long = `import time, sys
단계 = 6000
try:
    for i in range(단계 + 1):
        칸 = i * 30 // 단계
        print(f"\\r계산 중 [{'█' * 칸}{'·' * (30 - 칸)}] {i}/{단계} 남은 시간 {(단계 - i) // 300:02d}분", end="", flush=True)
        time.sleep(.2)
except KeyboardInterrupt:
    open("중간 결과.csv", "w", encoding="utf-8").write(f"단계\\n{i}\\n")
    print(f"\\n멈춤: {i}단계까지 저장")
    sys.exit(130)
`;
const settings = (scale, color) => `배율 = ${scale}\n색 = [${color.join(", ")}]\n`, blue = [70,105,156], red = [168,56,47];
const picture = "그림/월별 매출.png";
let folder, python;

/** What a Claude does with these words: writes and runs a script, and shows the plots that it made. */
function answers({text, results, request, use}) {
    const last = request.messages.findLast(m => m.role === "assistant")?.content, call = Array.isArray(last) ? last.find(b => b.type === "tool_use") : undefined;
    const show = files => { const input = {files,caption:"월별 매출"}, name = request.tools.find(t => t.name.endsWith("__file_show"))?.name; return [name ? use(name,input) : use("ToolSearch",{query:"select:mcp__ccc_agent__file_show"})]; };
    const run = (command, description) => [use("Bash",{command,description})];
    const words = request.messages.filter(m => m.role === "user").flatMap(m => typeof m.content === "string" ? [m.content] : m.content.filter(b => b.type === "text").map(b => b.text)).join("\n"), both = words.includes("SVG로도");
    if (call?.name === "Bash" && results.join().includes("그림 저장")) return show(both ? [picture,"그림/월별 매출.svg"] : [picture]);
    if (call?.name === "ToolSearch") return show(both ? [picture,"그림/월별 매출.svg"] : [picture]);
    if (call?.name.endsWith("__file_show") && !text) return /not shown|error/i.test(results.join()) ? "보여 드리지 못했습니다: " + results.join() : "그림을 보여 드렸습니다.";
    if (results.length && !text) return "실행이 끝났습니다. 마지막 줄: " + results.join("\n").trimEnd().split("\n").at(-1).slice(-80);
    if (/그려 줘/.test(text)) return run(`${python} 그리기.py`,"월별 매출 그리기");
    if (/고마워/.test(text)) return "천만에요.";
    if (/오래 계산해 줘/.test(text)) return run(`${python} 계산.py`,"긴 계산");
    if (/표를 다 찍어 줘/.test(text)) return run(`${python} 큰표.py`,"표 전체 찍기");
    return undefined;
}

await task("G53","파이썬으로 자료를 분석하는 하루",async t => {
    const found = (windows ? ["python","py"] : ["python3"]).find(name => spawnSync(name,["-c","import venv, ensurepip"],{windowsHide:true}).status === 0);
    if (!found) return t.skip("a day with Python","this computer has no Python with venv");
    if (process.platform === "linux") t.env.LANG = "C.UTF-8";
    if (windows) t.env.PYTHONUTF8 = "1";
    const name = "매출 분석", at = path => join(folder,path), put = (path, text) => writeFileSync(at(path),text);
    folder = t.folder(name,{git:true,files:{"자료/판매.csv":"\uFEFF" + sales,"설정.py":settings(3,blue),"그리기.py":plot,"계산.py":long,
        "큰표.py":"for i in range(300000):\n    print(f\"{i:>8} {i * 37 % 1000:>6} {i * 91 % 10000 / 7:>12.4f}  서울 강남점 {'가나다라마바사아'[i % 8]}\")\n",".gitignore":".venv/\n__pycache__/\n"}});
    spawnSync(found,["-m","venv",at(".venv")],{windowsHide:true});
    python = windows ? ".venv/Scripts/python.exe" : ".venv/bin/python"; assert.ok(existsSync(at(python)),"the venv is made");
    t.settleClaude(folder);
    writeFileSync(join(t.home,".claude/settings.json"),JSON.stringify({permissions:{defaultMode:"acceptEdits",allow:["Bash"]}}));
    let server = await t.step("ccc agent serve shows an address",() => t.serve(folder));
    const {open} = await t.browser(); let page = await open(server.url), shots = 0;
    const shot = async what => { await delay(300); await t.picture(page,String(++shots).padStart(2,"0") + "-" + what); };
    const log = () => page.locator(".term").getByRole("log",{name:"대화"}), field = () => page.locator(".term").getByLabel("세션에 할 말"), shown = () => log().locator(".talk-shown");
    const say = async text => { await field().click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
    const seen = (text, more) => page.getByText(text,more).filter({visible:true}).first(), sees = (text, timeout = 10000) => seen(text).waitFor({timeout});
    const press = label => page.getByRole("button",{name:label,exact:true}).filter({visible:true}).first().click();
    /** A click, and what the person waits for. The screen may stay as it is for ten seconds at most. */
    const timed = async (what, work) => { const from = Date.now(), value = await work(), s = (Date.now() - from) / 1000; t.note(what + ": " + s.toFixed(1) + " s"); assert.ok(s < 10,what + " took " + s + " s"); return value; };
    /** The color in the middle of the first bar of a plot, as the page has it. */
    const colorOf = image => image.evaluate(async e => { await e.decode(); const c = document.createElement("canvas"); c.width = e.naturalWidth; c.height = e.naturalHeight; const p = c.getContext("2d"); p.drawImage(e,0,0); return [...p.getImageData(c.width * 84 / 960,c.height * 490 / 540,1,1).data].slice(0,3); });
    const content = () => page.locator(".editor .document:not([hidden]) .cm-content"), status = () => page.locator(".editor .file-status").filter({visible:true}), row = path => page.locator(`.files [data-path="${path}"]`);
    const files = async () => { if (!await page.locator(".files").isVisible()) await press("파일"); await page.locator(".files").waitFor(); };
    const computes = is => until(() => t.programs().concat(t.running()).some(p => p.command.includes("계산.py")) === is,is ? "the computation runs" : "the computation ended",10000);
    const its = {}, talk = async which => { await page.evaluate(hash => { location.hash = hash; },its[which]); await page.locator('[data-tab="session"]').click(); };
    const screen = () => page.locator('[data-panel="session"] .term-screen:not([hidden])'), k = () => page.keyboard, enter = async text => { await k().type(text); await k().press("Enter"); };
    const lines = async () => (await t.screen(page)).split("\n"), prompt = () => until(async () => /[$#%>]\s*$/.test((await t.screen(page)).trimEnd()),"the prompt of the shell",10000);

    await t.step("a session with Claude is ready",async () => { await t.session(page,name,"claude"); await field().waitFor(); its.claude = page.url().split("#")[1]; });
    await t.step("Claude draws the plot, and it is there to look at",async () => {
        await say("월별 매출을 그려 줘"); await shown().first().locator("img").waitFor({timeout:30000}); await sees("그림을 보여 드렸습니다.");
        assert.deepEqual(await colorOf(shown().first().locator("img").first()),blue); await shot("plot");
    });
    await t.step("the person changes two numbers in the settings on the page",async () => {
        await files(); await row("설정.py").click(); await content().waitFor(); await content().click();
        await k().press("ControlOrMeta+a"); await k().insertText(settings(5,red)); await k().press("ControlOrMeta+s"); await status().getByText("저장하고 디스크 내용을 확인했습니다.").waitFor({timeout:10000});
        assert.equal(readFileSync(at("설정.py"),"utf8"),settings(5,red)); await shot("settings");
    });
    await t.step("the new plot has the same name, and the old one above is still the old one",async () => {
        await talk("claude"); await say("다시 그려 줘. SVG로도 줘"); await until(async () => await shown().count() === 2,"the second plot",30000); await until(async () => await log().getByText("그림을 보여 드렸습니다.").count() === 2,"the end of the answer");
        assert.deepEqual(await colorOf(shown().first().locator("img").first()),blue); assert.deepEqual(await colorOf(shown().last().locator("img").first()),red); await shot("two-plots");
        await shown().first().locator(".talk-picture").click(); const viewer = page.locator("dialog.talk-viewer[open]"); await viewer.locator("img").waitFor(); assert.deepEqual(await colorOf(viewer.locator("img")),blue); await shot("large"); await k().press("Escape"); await viewer.waitFor({state:"detached"});
        await shown().last().locator(".talk-file").click(); await viewer.waitFor(); await delay(700); await shot("svg"); await k().press("Escape");
    });
    await t.also("a table of 300,000 lines that Claude prints does not hold up the talk",async () => {
        await say("표를 다 찍어 줘"); await timed("the answer after the table",() => log().getByText("실행이 끝났습니다.").first().waitFor({timeout:20000})); await shot("claude-table");
    });
    await t.also("the long computation of Claude goes on while the page is closed, and stops when the person says so",async () => {
        await say("오래 계산해 줘"); await computes(true);
        await delay(2000); await shot("claude-long"); const url = page.url(); await page.close(); await delay(3000);
        page = await open(url); await field().waitFor({timeout:10000}); const stop = page.getByRole("button",{name:"멈추기"}); await stop.waitFor({timeout:10000}); await shot("claude-back");
        await stop.click(); await stop.waitFor({state:"hidden",timeout:10000});
        await computes(false); await shot("claude-stopped");
        await say("고마워"); await log().getByText("천만에요.").waitFor();
    });
    await t.step("a shell, and the long computation in it: one line that changes",async () => {
        await t.session(page,name,"shell"); await prompt(); its.shell = page.url().split("#")[1]; await screen().click();
        await enter(`${python} 계산.py`); await t.sees(page,/계산 중 \[·+\] \d+\/6000/); await delay(3000); await shot("progress");
        assert.equal((await lines()).filter(l => l.includes("계산 중")).length,1);
    });
    const step = async () => Number([...(await t.screen(page)).matchAll(/(\d+)\/6000/g)].at(-1)?.[1]);
    await t.step("the page was closed for a while: the computation went on, and there is still one line",async () => {
        const before = await step(), url = page.url(); await page.close(); await delay(8000); page = await open(url); await t.sees(page,"계산 중",undefined,10000);
        const after = await step(); assert.ok(after > before + 25,`from ${before} to ${after}`); await delay(1500); assert.ok(await step() > after); await shot("progress-back");
        assert.equal((await lines()).filter(l => l.includes("계산 중")).length,1);
    });
    await t.also("a narrow window and back: the line is one line again",async () => {
        const count = async () => (await lines()).filter(l => l.includes("계산 중")).length;
        // In a window that is too narrow for the line every terminal begins a new one for each step.
        await page.setViewportSize({width:700,height:700}); await delay(1500); await shot("progress-narrow"); await page.setViewportSize({width:1360,height:900}); await delay(1500);
        const before = await count(), at = await step(); await delay(1500); assert.ok(await step() > at); assert.equal(await count(),before); await shot("progress-wide");
    });
    await t.step("Ctrl+C stops it in the middle, and what was done is kept",async () => {
        await screen().click(); await k().press("Control+c"); await t.sees(page,/멈춤: \d+단계까지 저장/,undefined,5000); await prompt(); assert.match(readFileSync(at("중간 결과.csv"),"utf8"),/^단계\r?\n\d+/); await shot("stopped");
    });
    await t.step("a table of 300,000 lines printed by mistake: Ctrl+C or its end, the shell answers again",async () => {
        await k().type("clear"); await k().press("Enter"); await enter(`${python} 큰표.py`); await t.sees(page,"서울 강남점"); await k().press("Control+c");
        await timed("the shell after the table",async () => { await enter("echo 다시''된다"); await until(async () => (await lines()).some(l => l.trim() === "다시된다"),"the shell answers",20000); }); await shot("table");
        await enter(`${python} 큰표.py; echo 다''끝`); await timed("the whole table",() => until(async () => (await lines()).some(l => l.trim() === "다끝"),"its end",30000)); assert.ok((await t.screen(page)).includes("299999")); await shot("table-end");
        const url = page.url(); await page.close(); page = await open(url); await timed("the page after the table",() => t.sees(page,"299999",undefined,20000));
    });
    await t.step("the Python prompt: a block is pasted, and what it knows is there after the page and the server were gone",async () => {
        await screen().click(); await enter("clear"); await enter(python); await t.sees(page,/^>>> ?$/m);
        await page.evaluate(() => navigator.clipboard.writeText("import csv\ndef 합계(열):\n    전체 = 0\n    for r in csv.DictReader(open('자료/판매.csv', encoding='utf-8-sig')):\n        전체 += int(r[열])\n\n    return 전체\n\n"));
        await k().press("ControlOrMeta+Shift+v"); await delay(1000); await shot("pasted"); await k().press("Enter"); await delay(500);
        await enter("합 = 합계('매출'); print('합은', 합)"); await t.sees(page,"합은 658",undefined,5000); await shot("prompt");
        const url = page.url().split("#")[1]; await page.close(); await server.stop(); server = await t.serve(folder); page = await open(server.url); await page.evaluate(hash => { location.hash = hash; },url);
        await t.sees(page,"합은 658",undefined,10000); await screen().click(); await enter("print('아직', 합 + 1)"); await t.sees(page,"아직 659",undefined,5000);
        await k().press("ArrowUp"); await t.sees(page,/>>> print\('아직', 합 \+ 1\)\s*$/,undefined,5000); await k().press("Control+c"); await shot("prompt-back");
        await enter("for i in range(300000): print(i, '가' * 60)"); await k().press("Enter"); await t.sees(page,"가가가가"); await k().press("Control+c"); await t.sees(page,"KeyboardInterrupt",undefined,10000); await enter("print('살아', 합)"); await t.sees(page,"살아 658",undefined,5000);
        await enter("exit()"); await prompt();
    });
    // As Jupyter writes them: one line of text for the whole picture.
    const notebook = (count, size, fill) => JSON.stringify({cells:[{cell_type:"markdown",metadata:{},source:["# 월별 매출\n"]},{cell_type:"code",execution_count:count,metadata:{},source:["배율 = " + count + "\n","그리기()"],
        outputs:[{output_type:"display_data",metadata:{},data:{"image/png":fill.repeat(size),"text/plain":["<Figure size 960x540>"]}}]}],metadata:{language_info:{name:"python"}},nbformat:4,nbformat_minor:5},null,1) + "\n";
    await t.also("a notebook with a plot of 1.4 MB in it opens, and its number is changed on the page",async () => {
        put("분석.ipynb",notebook(3,175000,"iVBORw0K")); put("큰 분석.ipynb",notebook(3,500000,"iVBORw0K")); t.git(folder,"add","-A"); t.git(folder,"commit","-q","-m","노트북");
        await files(); await timed("opening the notebook",async () => { await row("분석.ipynb").click(); await until(async () => /월별 매출/.test(await content().innerText().catch(() => "")),"the notebook in the editor",20000); }); await shot("notebook");
        await content().getByText("배율 = 3").click(); await k().press("End"); for (let i = 0; i < 4; i++) await k().press("ArrowLeft"); await delay(200); await shot("notebook-edit");
        await timed("typing in the notebook",async () => { await k().press("Backspace"); await k().type("7"); await until(async () => /배율 = 7/.test(await content().innerText()),"the new number",20000); });
        await timed("saving the notebook",async () => { await k().press("ControlOrMeta+s"); await status().getByText("저장하고 디스크 내용을 확인했습니다.").waitFor({timeout:20000}); });
        assert.equal(readFileSync(at("분석.ipynb"),"utf8"),notebook(3,175000,"iVBORw0K").replace("배율 = 3","배율 = 7"));
        await row("큰 분석.ipynb").click(); await sees("2 MB 이하의 텍스트 파일만"); await shot("notebook-large");
    });
    const list = () => page.getByRole("listbox",{name:"변경된 파일"}).filter({visible:true}), changed = text => list().getByRole("option").filter({hasText:text}).first();
    await t.also("the notebook was run again: the changes show the number, not only the picture",async () => {
        put("분석.ipynb",notebook(8,175000,"iVBORw0L")); await page.getByRole("button",{name:/^변경(?:: |$)/}).filter({visible:true}).first().click(); await seen(/작업 중인 변경 \d+개/).click();
        await changed("분석.ipynb").waitFor(); await timed("the changes of the notebook",async () => { await changed("분석.ipynb").click(); await until(async () => /배율 = 8/.test(await page.locator('[data-panel="git"]').innerText()),"the new number in the changes",20000); }); await shot("notebook-changes");
    });
    await t.also("a result of 300 MB comes, the page stays quick, and the rest is saved without it",async () => {
        const file = openSync(at("결과 전체.bin"),"w"), part = Buffer.alloc(1024 * 1024,"0123456789abcdef"); for (let i = 0; i < 300; i++) writeSync(file,part); closeSync(file);
        await timed("the result is in the list",() => changed("결과 전체.bin").waitFor({timeout:20000})); await timed("looking at it",async () => { await changed("결과 전체.bin").click(); await delay(300); await sees(/일부만|바이너리|너무 커/,15000); }); await shot("result");
        await files(); await row(".gitignore").click(); await until(async () => /__pycache__/.test(await content().innerText().catch(() => "")),"the list of what stays out",10000);
        await content().click(); await k().press("ControlOrMeta+End"); await k().type("결과 전체.bin"); await k().press("ControlOrMeta+s"); await status().getByText("저장하고 디스크 내용을 확인했습니다.").waitFor({timeout:10000});
        await page.getByRole("button",{name:/^변경(?:: |$)/}).filter({visible:true}).first().click(); await changed("결과 전체.bin").waitFor({state:"detached",timeout:10000}); await shot("left-out");
        await page.getByPlaceholder("무엇을 바꿨는지 적어 두세요").filter({visible:true}).fill("배율을 바꿈"); await timed("saving the rest",async () => { await press("변경 저장"); await until(() => t.git(folder,"log","-1","--format=%s") === "배율을 바꿈","it is saved",20000); });
        assert.deepEqual(t.git(folder,"-c","core.quotePath=false","show","--name-only","--format=","HEAD").split("\n").sort(),[".gitignore","분석.ipynb"].sort()); assert.ok(existsSync(at("결과 전체.bin"))); await sees("작업 중인 변경 없음");
    });
    await shot("end");
    await server.stop();
},{claude:answers});
