// B16: one question to three AIs at once, their comparison, more words to all of them, and on with one of them alone.
import { strict as assert } from "node:assert";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { leaveNone } from "./containers.mjs";
import { task, until, windows } from "./kit.mjs";

// There is no model to put behind Antigravity, so the whole program is a stand-in. It forgets nothing, and fails when it is asked the first time.
const agy = `const {existsSync,mkdirSync,readFileSync,writeFileSync} = require("node:fs"), {join} = require("node:path"), args = process.argv.slice(2), at = name => args[args.indexOf(name) + 1];
if (args.includes("--version")) { console.log("1.1.5"); process.exit(0); }
const file = join(__dirname,"said.json"), said = existsSync(file) ? JSON.parse(readFileSync(file,"utf8")) : [];
said.push(args); writeFileSync(file,JSON.stringify(said));
const known = args.find(a => a.startsWith("--conversation")), id = known ? known.split("=")[1] ?? at("--conversation") : "7c1f0d52-5d5c-4d0e-9a55-1d1f0a8f7a10", text = at("-p");
// Where the real one keeps its conversations.
const {DatabaseSync} = require("node:sqlite"), folder = join(require("node:os").homedir(),".gemini/antigravity-cli"); mkdirSync(folder,{recursive:true});
const db = new DatabaseSync(join(folder,"conversation_summaries.db")); db.exec("create table if not exists conversation_summaries (conversation_id text primary key, title text, preview text, last_modified_time text, workspace_uris text, parent_conversation_id text, step_count integer)");
db.prepare("insert or replace into conversation_summaries values (?,?,?,?,?,'',2)").run(id,"",text,new Date().toISOString(),JSON.stringify([require("node:url").pathToFileURL(process.cwd()).href])); db.close();
setTimeout(() => { if (said.length === 1) { console.log(JSON.stringify({conversation_id:id,status:"ERROR",response:"",error:"Quota exceeded"},null,2)); process.exit(1); }
console.log(JSON.stringify({conversation_id:id,status:"SUCCESS",response:known ? "더: 알림은 하루 한 번이면 됩니다." : "## 저장\\n서버에 저장합니다.\\n\\n- 알림도 넣습니다."},null,2)); },2500);`;
const compare = text => {
    if (!text.includes("Several AIs answered the same question")) return undefined;
    const by = word => [...text.matchAll(/=== Answer (\w) ===\n([\s\S]*?)(?=\n\n=== Answer|$)/g)].filter(([,,said]) => said.includes(word)).map(([,letter]) => letter);
    return JSON.stringify({advice:"서버에 저장하세요.",same:["장바구니는 보관해야 합니다."],
        different:[{about:"어디에 저장할까요?",stances:[{text:"브라우저에 저장",by:by("브라우저")},{text:"서버에 저장",by:by("서버에"),advised:true}].filter(s => s.by.length)}].filter(d => d.stances.length > 1),
        only:by("알림").slice(0,1).map(letter => ({text:"알림도 넣기",by:letter,advised:true}))});
};
const compared = [], kept = {};
function script(who, text, all, answer) {
    const made = compare(text);
    if (made) { compared.push(text); return made; }
    if (text.includes("여러 AI에게 물어보고 정리한 내용입니다.")) return "잘 받았습니다.";
    if (text.includes("알림은 얼마나 자주?")) { kept[who] = all.includes(answer.slice(0,10)); return "알림은 자주 필요 없습니다. 서버에 " + who.length; }
    return text.includes("장바구니를 어디에") ? answer : undefined;
}
await task("B16","여러 AI에게 함께 묻기",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}}), own = join(t.home,"agy-bin"), path = Object.keys(t.env).find(n => n.toUpperCase() === "PATH");
    mkdirSync(own); writeFileSync(join(own,"agy.cjs"),agy);
    if (windows) writeFileSync(join(own,"agy.cmd"),`@"${process.execPath}" "%~dp0agy.cjs" %*\r\n`); else { writeFileSync(join(own,"agy"),`#!/bin/sh\nexec "${process.execPath}" "${join(own,"agy.cjs")}" "$@"\n`); chmodSync(join(own,"agy"),0o755); }
    t.env[path] = own + delimiter + t.env[path];
    t.settleClaude(project); t.settleCodex(project);
    // Claude asks about a folder that it does not know, and only a terminal shows that.
    const record = join(t.home,".claude.json"), answered = readFileSync(record,"utf8"); writeFileSync(record,JSON.stringify({...JSON.parse(answered),projects:{}}));
    let server = await t.serve(project);
    const {open} = await t.browser(), page = await open(server.url), main = page.getByLabel("메인 대화",{exact:true}).first(), log = main.getByRole("log",{name:"대화"}), field = main.getByRole("textbox").first(), view = page.locator(".several");
    const write = async (box, text) => { await box.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
    await t.step("the menu of the AI offers to ask several",async () => {
        await page.getByText("가게 shop").first().click(); await field.waitFor();
        await main.getByLabel("메인 대화의 AI").click(); await page.getByRole("option",{name:"여러 AI에게 함께 묻기"}).click();
        await main.getByRole("group",{name:"함께 물어볼 AI"}).waitFor();
        assert.equal(await main.locator(".several-pick[aria-pressed=true]").count(),3); await t.picture(page,"1-chosen");
    });
    // Its own card shows the question. No list shows a run of it as a conversation of the user, not even for a moment.
    await page.evaluate(() => { globalThis.listed = false; new MutationObserver(() => { globalThis.listed ||= document.body.innerText.includes("이어갈 수 있음"); }).observe(document.body,{subtree:true,childList:true,characterData:true}); });
    await t.step("the question goes to all three, once",async () => {
        await write(field,"장바구니를 어디에 저장할까?");
        // The next words are for the main conversation again, also while these are still on their way.
        assert.equal(await main.getByRole("group",{name:"함께 물어볼 AI"}).count(),0);
        await page.getByRole("button",{name:"이 컴퓨터에서 실행"}).click();
        await log.locator(".several-card").waitFor(); await t.picture(page,"2-asked");
        await log.locator(".several-card").click(); await view.locator(".several-column[data-state=working]").getByRole("button",{name:"빼고 계속"}).first().waitFor(); await t.picture(page,"2-working");
        await view.getByRole("button",{name:"메인 대화로",exact:true}).click();
        assert.equal(await log.getByText("장바구니를 어디에 저장할까?").count(),2, "the bubble and the title of the card");
        assert.equal(await main.getByRole("group",{name:"함께 물어볼 AI"}).count(),0);
    });
    await t.step("one without an answer is named, and asked again",async () => {
        await log.locator(".several-card .thread-waits").waitFor(); await log.locator(".several-card").click();
        await view.getByText("Quota exceeded").waitFor(); await t.picture(page,"3-failed");
        assert.equal(compared.length,0);
        const claude = view.locator(".several-column",{hasText:"Claude가 이 폴더를 믿어도 되는지"}); await claude.getByRole("button",{name:"터미널에서 열기"}).waitFor();
        writeFileSync(record,answered); await claude.getByRole("button",{name:"다시 묻기"}).click(); await view.getByText("브라우저에 저장하는 편이").waitFor();
        await view.getByRole("button",{name:"다시 묻기"}).click();
        await view.getByText("알림도 넣습니다.").waitFor(); await t.picture(page,"4-answers");
    });
    await t.step("their answers are compared",async () => {
        await view.getByRole("tab",{name:"한눈에 비교"}).click(); await view.getByText("서버에 저장하세요.").waitFor(); await t.picture(page,"5-compared");
        assert.equal(await page.evaluate(() => globalThis.listed),false,"no run is listed as a conversation");
        assert.equal(compared.length,1); assert.ok(!/claude|codex|antigravity/i.test(compared[0].slice(compared[0].indexOf("=== Answer"))),"nobody is named");
    });
    await t.step("an own decision is there after a reload",async () => {
        const mine = view.getByRole("textbox",{name:"어디에 저장할까요? 직접 쓰기"}); await mine.fill("우리 창고에"); await page.waitForTimeout(700);
        await page.reload(); await log.locator(".several-card").click(); await mine.waitFor(); await until(async () => await mine.inputValue() === "우리 창고에","the own words");
    });
    await t.step("more words reach each in its own conversation",async () => {
        const box = view.getByRole("textbox",{name:"함께 더 묻기"}); let go; const held = new Promise(done => { go = done; });
        await page.route("**/*",async route => { if (route.request().postData()?.includes("severalMore")) await held; await route.continue(); });
        await write(box,"알림은 얼마나 자주?"); await box.pressSequentially("그리고"); go();
        await until(async () => await box.isDisabled(),"the words on their way"); assert.equal(await box.inputValue(),"그리고","what was written meanwhile stays"); await page.unroute("**/*");
        await view.getByText("더: 알림은 하루 한 번이면 됩니다.").waitFor(); await t.picture(page,"6-more");
        await until(() => compared.length === 2,"the second comparison");
        for (const [who,said] of [["claude",t.said.claude],["codex",t.said.codex]]) assert.equal(said.filter(s => { const words = typeof s === "string" ? s : JSON.stringify(s); return words.includes("알림은 얼마나 자주?") && !words.includes("Several AIs"); }).length,1,who);
        assert.ok(kept.claude,"Claude knows what came before"); assert.ok(kept.codex,"Codex knows what came before");
    });
    await t.step("the result goes to the main conversation",async () => {
        // Although the next words that they type would go to several.
        await view.getByRole("button",{name:"메인 대화로",exact:true}).click(); await main.getByLabel("메인 대화의 AI").click(); await page.getByRole("option",{name:"여러 AI에게 함께 묻기"}).click();
        await log.locator(".several-card").click(); await view.getByRole("tab",{name:"한눈에 비교"}).click(); await view.getByText("서버에 저장하세요.").waitFor();
        await view.getByRole("button",{name:"메인 대화로 보내기"}).click(); await main.getByRole("button",{name:"함께 묻기 취소"}).click();
        // It may change files, so where it works is asked once more.
        await page.getByRole("button",{name:"이 컴퓨터에서 실행"}).click();
        await log.getByText("잘 받았습니다.").waitFor(); await t.picture(page,"7-main");
        assert.equal(await log.locator(".several-card").count(),1);
    });
    for (const [name,word] of [["Codex","코덱스에게"],["Claude","클로드에게"]]) await t.also("on with " + name + " alone, as a thread",async () => {
        await log.locator(".several-card").click(); await view.getByRole("tab",{name:"답변 나란히 보기"}).click();
        await view.locator(".several-column",{hasText:name}).getByRole("button",{name:"따로 대화"}).click(); await view.waitFor({state:"hidden"});
        const beside = page.locator(".thread-open").getByRole("textbox"); await beside.waitFor(); await t.picture(page,"8-" + name);
        await write(beside,word); await page.locator(".thread-open").getByText("답: " + word).first().waitFor(); await t.picture(page,"9-" + name);
    });
    await t.step("everything is there after a restart",async () => {
        await server.stop(); server = await t.serve(project); await page.goto(server.url); await page.getByText("가게 shop").first().click();
        await log.locator(".several-card").click(); await view.getByText("서버에 저장하세요.").waitFor(); await t.picture(page,"10-again");
        assert.equal(compared.length,2); assert.equal(t.git(project,"status","--porcelain"),"");
    });
    await server.stop(); leaveNone(t.home);
},{claude:({text,request}) => script("claude",text,JSON.stringify(request.messages),"브라우저에 저장하는 편이 간단합니다."),codex:({text,request}) => script("codex",text,JSON.stringify(request.input),"서버에 저장하세요. 기기를 바꿔도 남습니다.")});
