// G41: an office worker and a folder of tables, documents and pictures without Git, which another program keeps in step with other computers.
// Claude sorts, renames and sums up; one step is taken back; files are dragged in; the next day goes on.
import { strict as assert } from "node:assert";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { held } from "./held.mjs";
import { delay, task, until, windows } from "./kit.mjs";

const long = "2026년 상반기 거래처별 견적서 및 계약 조건 비교 검토 자료 (영업1팀 김하루 대리 작성, 부장님 의견 반영) 최종본의 최종 수정본.xlsx";
const summary = "# 상반기 영업 자료 요약\n\n- 매출 원장: 약 100 MB\n- 견적서와 계약서는 폴더별로 정리했습니다.\n";
const sorting = ["mkdir -p 견적서 계약서 사진","mv 견적*.xlsx 견적서/","mv '" + long + "' 견적서/","mv 계약*.pdf 계약서/","mv IMG_0001.png '사진/송년회 01.png'","mv IMG_0002.png '사진/송년회 02.png'"].join(" && ");
const answers = ({text, results, use}) => text.includes("종류별로 정리해") ? [use("Bash",{command:sorting,description:"파일을 종류별 폴더로 옮기기"})]
    : text.includes("요약을 만들어") ? [use("Write",{file_path:join(folder,"요약.md"),content:summary})] : results.length ? "다 했습니다. " + (results.some(r => /error/i.test(r)) ? results.join() : "[요약.md](요약.md)에서 보세요.") : undefined;
let folder = "";

await task("G41","사무실 폴더를 Claude에게 맡기기",async t => {
    const name = "2026 영업 자료", project = folder = t.folder(name), given = t.folder("받은 파일");
    const at = path => join(project,path), put = (path, content) => { mkdirSync(dirname(at(path)),{recursive:true}); writeFileSync(at(path),content); };
    const packed = text => Buffer.concat([Buffer.from([0x50,0x4b,3,4,0,0,0xff,0xfe,0,0]),Buffer.from(text)]), pdf = text => Buffer.from("%PDF-1.4\n\0\xff\xfe" + text,"latin1");
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==","base64");
    const table = (path, size) => { const file = openSync(path,"w"), part = Buffer.from("2026-03-02,주식회사 한빛,복사용지 A4,12,24000\r\n".repeat(20000)); writeSync(file,"\uFEFF날짜,거래처,품목,수량,금액\r\n"); for (let n = 0; n < size; n += part.length) writeSync(file,part); closeSync(file); };
    for (let i = 1; i <= 12; i++) put(`견적 ${i}월.xlsx`,packed("견적 " + i));
    for (const who of ["한빛","누리"]) put(`계약 ${who}.pdf`,pdf(who));
    put("IMG_0001.png",png); put("IMG_0002.png",Buffer.concat([png,Buffer.from("2")])); put(long,packed("긴 이름")); put("메모.txt","견적은 월말까지\r\n");
    table(at("매출 원장.csv"),100 * 1024 * 1024);
    t.settleClaude(project);
    let server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const {open} = await t.browser(); let page = await open(server.url);
    const press = label => page.getByRole("button",{name:label,exact:true}).filter({visible:true}).first().click();
    const field = () => page.getByLabel("세션에 할 말").filter({visible:true}).first(), sees = (text, more, timeout = 10000) => page.getByText(text,more).filter({visible:true}).first().waitFor({timeout});
    const say = async text => { await field().click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
    const changes = () => page.locator('[data-panel="git"], .dock-panel').filter({visible:true}).first();
    /** A click, and what the person waits for. The screen may stay as it is for ten seconds at most. */
    const timed = async (what, work) => { const from = Date.now(); await work(); const s = (Date.now() - from) / 1000; t.note(what + ": " + s.toFixed(1) + " s"); assert.ok(s < 10,what + " took " + s + " s"); };
    const toChanges = async () => { await page.getByRole("button",{name:/^변경(?:: |$)/}).filter({visible:true}).first().click(); };
    const save = async words => { await page.getByPlaceholder("무엇을 바꿨는지 적어 두세요").filter({visible:true}).fill(words); await press("변경 저장"); };
    const list = () => page.getByRole("listbox",{name:"변경된 파일"}).filter({visible:true});
    const kept = () => t.git(project,"log","--format=%s").split("\n");

    await t.step("a session with Claude is ready",async () => { await t.session(page,name,"claude"); await field().waitFor({timeout:30000}); });
    await t.step("the page keeps the changes from now on",async () => {
        await toChanges();
        await sees("이 폴더는 아직 변경을 기록하지 않습니다."); await t.picture(page,"1-not-yet");
        await press("변경 기록 시작");
        await page.getByText(/작업 중인 변경 19개/).filter({visible:true}).first().click();
        await t.picture(page,"1-all");
    });
    if (windows) await t.also("while a table is open in Excel nothing is saved, and the page names the file",async () => {
        // Excel keeps a small file beside every table that is open, and lets nobody read it.
        put("~$견적 1월.xlsx","김하루");
        const close = await held(at("~$견적 1월.xlsx"),"None");
        try {
            await list().getByText("~$견적 1월.xlsx").waitFor({timeout:10000});
            await save("처음 상태");
            await sees(/다른 프로그램.*~\$견적 1월\.xlsx/).finally(() => t.picture(page,"1-excel"));
        } finally { await close(); }
        rmSync(at("~$견적 1월.xlsx"));
        await list().getByText("~$견적 1월.xlsx").waitFor({state:"detached",timeout:10000});
    });
    await t.step("all of it is saved, also a table of 100 MB",async () => {
        await timed("saving 100 MB",async () => { await save("처음 상태"); await sees("변경을 이 컴퓨터에 저장했습니다.",{},20000); });
        assert.deepEqual(kept(),["처음 상태"]); assert.equal(t.git(project,"status","--porcelain"),"");
        await t.picture(page,"1-saved");
    });
    /** The other program: it writes beside a file and puts it in its place, takes one away for a moment, and leaves a second copy of what two computers changed. */
    let rounds = 0;
    const inStep = () => { let is = true; const done = (async () => { while (is) {
        const beside = at(".~메모.txt.sync"); try { writeFileSync(beside,"견적은 월말까지\r\n"); renameSync(beside,at("메모.txt")); } catch (error) { if (!windows) throw error; }
        const gone = at("~옮기는 중.tmp"); writeFileSync(gone,"x"); await delay(120); rmSync(gone,{force:true,maxRetries:9}); await delay(80); rounds++;
    } })(); return async () => { is = false; await done; }; };
    // Claude Code offers another way to ask in some new homes, and takes no words before that has its answer.
    await t.step("what Claude Code asks at its start is answered",async () => {
        await delay(3000); const ask = page.getByRole("button",{name:"터미널에서 답하기"}).filter({visible:true}); if (!await ask.count()) return;
        await ask.click(); await t.sees(page,"No, keep manual mode"); await t.picture(page,"1-asked"); await page.keyboard.press("Escape"); await until(async () => !(await t.screen(page)).includes("keep manual mode"),"the question is gone",10000); await press("대화로 보기"); await field().waitFor();
    });
    await t.step("Claude sorts the folder while the other program works in it, after one yes",async () => {
        const stop = inStep();
        try {
            await say("종류별로 정리해 줘");
            await page.getByRole("button",{name:"허락",exact:true}).filter({visible:true}).click(); await sees("다 했습니다.");
            await say("요약을 만들어 줘");
            await page.getByRole("button",{name:/^허락/}).filter({visible:true}).first().click(); await until(() => existsSync(at("요약.md")),"the summary",10000);
            await delay(3000);
        } finally { await stop(); }
        t.note("the other program went round " + rounds + " times");
        assert.equal(readdirSync(at("견적서")).length,13); assert.equal(readdirSync(at("사진")).length,2);
        await t.picture(page,"2-sorted");
    });
    await t.step("copies of a conflict come, and the list of files follows by itself",async () => {
        await press("파일"); await page.locator(".files").waitFor();
        await page.locator('.files [data-path="견적서"]').click(); await page.locator(`.files [data-path="견적서/${long}"]`).waitFor();
        put("견적서/견적 1월 (홍길동의 충돌된 사본 2026-12-29).xlsx",packed("다른 견적")); renameSync(at("견적서/견적 2월.xlsx"),join(given,"견적 2월.xlsx"));
        await page.locator('.files [data-path="견적서/견적 1월 (홍길동의 충돌된 사본 2026-12-29).xlsx"]').waitFor({timeout:10000});
        await page.locator('.files [data-path="견적서/견적 2월.xlsx"]').waitFor({state:"detached",timeout:10000});
        renameSync(join(given,"견적 2월.xlsx"),at("견적서/견적 2월.xlsx"));
        await page.locator('.files [data-path="견적서/견적 2월.xlsx"]').waitFor({timeout:10000});
        await t.picture(page,"3-files");
    });
    await t.step("the summary opens from the page",async () => {
        await page.locator('.files [data-path="요약.md"]').click();
        await until(async () => /상반기 영업 자료 요약/.test(await page.locator(".editor .document:not([hidden]) .cm-content").innerText().catch(() => "")),"the summary in the editor",10000);
        await t.picture(page,"4-summary");
    });
    /** The list draws only what is in sight, so the person scrolls to a file. */
    const find = async text => { await list().hover(); await page.mouse.wheel(0,-9000); await until(async () => { if (await row(text).count()) return true; await page.mouse.wheel(0,80); await delay(100); return false; },text + " in the list",10000); };
    const row = text => list().getByRole("option").filter({hasText:text}).first();
    await t.step("what Claude did is on the page, and one picture gets its old name back",async () => {
        await toChanges();
        await page.getByText(/작업 중인 변경 \d+개/).filter({visible:true}).first().click();
        await find("송년회 01.png"); await t.picture(page,"5-changes");
        await find("IMG_0001.png"); await row("IMG_0001.png").click(); await delay(800); await t.picture(page,"5-picture");
        for (const file of ["송년회 01.png","IMG_0001.png"]) {
            await find(file); const line = row(file); await line.hover(); await line.getByRole("button",{name:"이 파일의 변경 되돌리기"}).click();
            await sees("바뀌기 전으로 되돌렸습니다."); await delay(500);
        }
        await t.picture(page,"5-back");
        await until(() => existsSync(at("IMG_0001.png")) && !existsSync(at("사진/송년회 01.png")),"the picture has its old name",10000);
        assert.deepEqual(readFileSync(at("IMG_0001.png")),png); assert.ok(existsSync(at("사진/송년회 02.png")));
    });
    await t.also("the rest is saved while the other program goes on",async () => {
        const stop = inStep();
        try {
            await timed("saving the sorted folder",async () => { await save("정리한 폴더"); await until(async () => kept()[0] === "정리한 폴더" || /방금/.test(await changes().innerText()),"it is saved or says why not",20000); });
            await t.picture(page,"6-saved");
        } finally { await stop(); }
        if (kept()[0] !== "정리한 폴더") { t.note("while it worked: " + (await changes().innerText()).replace(/\s+/g," ").slice(0,300)); await save("정리한 폴더"); await until(() => kept()[0] === "정리한 폴더","saved when it is quiet",10000); }
        assert.match(t.git(project,"-c","core.quotepath=off","ls-tree","-r","--name-only","HEAD"),new RegExp(RegExp.escape("견적서/" + long)));
    });
    if (windows) for (const [what,file] of [["changed","견적서/견적 4월.xlsx"],["new","견적서/새 견적서.xlsx"]]) await t.also("a " + what + " table that is open in Excel is not taken back, the page says why, and it goes once Excel is closed",async () => {
        const before = what === "new" ? undefined : readFileSync(at(file)), own = file.split("/").at(-1), stashes = () => t.git(project,"stash","list");
        put(file,packed("고친 표")); await find(own);
        const close = await held(at(file),"Read"), were = stashes(), back = async () => { await find(own); await row(own).hover(); await row(own).getByRole("button",{name:"이 파일의 변경 되돌리기"}).click(); };
        try {
            await back(); await sees(new RegExp("다른 프로그램.*" + RegExp.escape(own))).finally(() => t.picture(page,"6-held-" + what));
            assert.deepEqual(readFileSync(at(file)),packed("고친 표")); assert.equal(stashes(),were,"nothing is left beside it");
            await page.locator("dialog[open]").getByRole("button",{name:"닫기",exact:true}).click();
        } finally { await close(); }
        await back(); await until(() => before ? readFileSync(at(file)).equals(before) : !existsSync(at(file)),"it is taken back",10000);
    });
    const drop = async files => {
        const box = await field().boundingBox(), cdp = await page.context().newCDPSession(page), to = {x:box.x + box.width / 2,y:box.y + box.height / 2,data:{items:[],files,dragOperationsMask:1}};
        for (const type of ["dragEnter","dragOver","drop"]) await cdp.send("Input.dispatchDragEvent",{type,...to});
        await cdp.detach();
    };
    await t.also("a table, a document and a picture are dragged in, and one of 100 MB says what to do",async () => {
        const mine = [["새 견적.xlsx",packed("새")],["새 계약.pdf",pdf("새")],["현장.png",png]].map(([file,content]) => { writeFileSync(join(given,file),content); return join(given,file); });
        table(join(given,"작년 원장.csv"),100 * 1024 * 1024);
        await page.locator('[data-tab="session"]').click(); await field().waitFor();
        await drop([...mine,join(given,"작년 원장.csv")]);
        const tray = page.locator(".talk-files").filter({visible:true});
        await until(async () => await tray.locator(".talk-file").count() === 4 && !await tray.getByText("전달하는 중").count(),"all four have an answer",10000).finally(() => t.picture(page,"7-dragged"));
        const warned = await tray.locator(".warn").allInnerTexts(); t.note("100 MB: " + warned.join(" / ")); assert.equal(warned.length,1);
        await page.getByRole("button",{name:"작년 원장.csv 빼기"}).click();
        const before = t.said.claude.length; await say("이 파일들도 봐 줘");
        const text = await until(() => t.said.claude.slice(before).find(s => s.text.includes("Attached files:"))?.text,"Claude hears of the files"), paths = [...text.matchAll(/^- (.*)$/gm)].map(m => m[1]);
        assert.deepEqual(paths.map(p => readFileSync(p).length),mine.map(p => statSync(p).size));
    });
    await t.step("the next day everything is there, with what the other program brought at night",async () => {
        await page.close(); await server.stop();
        put("견적서/견적 3월 (박과장의 충돌된 사본).xlsx",packed("밤")); rmSync(at("메모.txt"));
        server = await t.serve(project); page = await open(server.url);
        await page.locator(".tree .project").filter({hasText:name}).first().click();
        await page.getByRole("button",{name:/^스레드 1/}).filter({visible:true}).click(); await page.locator(".thread-list").getByText("종류별로 정리해 줘").first().click();
        await sees("다 했습니다."); await t.picture(page,"8-next-day");
        await say("고마워"); await sees("답: 고마워");
        await toChanges(); await page.getByText(/작업 중인 변경 \d+개/).filter({visible:true}).first().click();
        await find("박과장의 충돌된 사본"); await find("메모.txt");
        await row("메모.txt").hover(); await row("메모.txt").getByRole("button",{name:"이 파일의 변경 되돌리기"}).click();
        await until(() => existsSync(at("메모.txt")),"the memo is back",10000); assert.equal(readFileSync(at("메모.txt"),"utf8"),"견적은 월말까지\r\n");
        await t.picture(page,"8-memo-back");
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
},{claude:answers});
