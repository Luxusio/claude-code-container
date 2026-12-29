// B16: the user asks in plain words what other AIs think. The AI of the conversation asks them through CCC, hears all answers at once and puts them together there.
import { strict as assert } from "node:assert";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { leaveNone } from "./containers.mjs";
import { task, windows } from "./kit.mjs";

// There is no model to put behind Antigravity, so the whole program is a stand-in. It fails when it is asked for the second time.
const agy = `const {existsSync,mkdirSync,readFileSync,writeFileSync} = require("node:fs"), {join} = require("node:path"), args = process.argv.slice(2), at = name => args[args.indexOf(name) + 1];
if (args.includes("--version")) { console.log("1.1.5"); process.exit(0); }
const file = join(__dirname,"said.json"), said = existsSync(file) ? JSON.parse(readFileSync(file,"utf8")) : [];
said.push(args); writeFileSync(file,JSON.stringify(said));
const known = args.find(a => a.startsWith("--conversation")), id = known ? known.split("=")[1] ?? at("--conversation") : "7c1f0d52-5d5c-4d0e-9a55-1d1f0a8f7a10", text = at("-p");
// Where the real one keeps its conversations.
const {DatabaseSync} = require("node:sqlite"), folder = join(require("node:os").homedir(),".gemini/antigravity-cli"); mkdirSync(folder,{recursive:true});
const db = new DatabaseSync(join(folder,"conversation_summaries.db")); db.exec("create table if not exists conversation_summaries (conversation_id text primary key, title text, preview text, last_modified_time text, workspace_uris text, parent_conversation_id text, step_count integer)");
db.prepare("insert or replace into conversation_summaries values (?,?,?,?,?,'',2)").run(id,"",text,new Date().toISOString(),JSON.stringify([require("node:url").pathToFileURL(process.cwd()).href])); db.close();
setTimeout(() => { if (said.length === 2) { console.log(JSON.stringify({conversation_id:id,status:"ERROR",response:"",error:"Quota exceeded"},null,2)); process.exit(1); }
console.log(JSON.stringify({conversation_id:id,status:"SUCCESS",response:"서버에 저장하고 알림도 넣으세요."},null,2)); },2500);`;
const names = {claude:"Claude",codex:"Codex",antigravity:"Antigravity"}, words = "장바구니를 어디에 저장할지", asked = [], woken = [];
/** What a model would do that was asked for the view of others, or that is one of these. `call`: a tool of CCC. */
function script(who, text, given, call, others) {
    if (text.includes("Delegated task:")) { asked.push(who); return who === "claude" ? "브라우저에 저장하는 편이 간단합니다." : "서버에 저장하세요. 기기를 바꿔도 남습니다."; }
    if (text.includes(words)) return call("ask_agents",{agents:others,question:words + " 의견을 주세요.",request_id:crypto.randomUUID()});
    const results = given.flatMap(g => { const found = /\{"(?:asked|id)":.*\}/s.exec(g); try { return [JSON.parse(found[0])]; } catch { return []; } });
    const sent = results.find(r => r.asked);
    if (sent) { script[who] = {left:sent.asked.map(a => a.id),got:[]}; return "세 곳에 물었습니다. 답이 오면 정리하겠습니다."; }
    const own = script[who];
    if (text.includes("CCC delivered a message")) { woken.push(who); return call("get_agent_result",{id:own.left[0]}); }
    if (results[0]?.phase && own) {
        own.got.push(results[0]); own.left.shift();
        return own.left.length ? call("get_agent_result",{id:own.left[0]}) : "정리: " + own.got.map(r => names[r.provider] + (r.phase === "completed" ? ": " : "는 답하지 못했습니다: ") + r.result).join(" / ");
    }
    return undefined;
}
await task("B16","다른 AI의 의견을 말로 부탁하기",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}}), own = join(t.home,"agy-bin"), path = Object.keys(t.env).find(n => n.toUpperCase() === "PATH");
    mkdirSync(own); writeFileSync(join(own,"agy.cjs"),agy);
    if (windows) writeFileSync(join(own,"agy.cmd"),`@"${process.execPath}" "%~dp0agy.cjs" %*\r\n`); else { writeFileSync(join(own,"agy"),`#!/bin/sh\nexec "${process.execPath}" "${join(own,"agy.cjs")}" "$@"\n`); chmodSync(join(own,"agy"),0o755); }
    t.env[path] = own + delimiter + t.env[path];
    t.settleClaude(project); t.settleCodex(project);
    const server = await t.serve(project);
    const {open} = await t.browser(), page = await open(server.url), main = page.getByLabel("메인 대화",{exact:true}).first(), log = main.getByRole("log",{name:"대화"}), field = main.getByRole("textbox").first();
    const say = async (box, text) => { await box.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
    // No list shows what was asked as a conversation of the user, not even for a moment.
    await page.evaluate(() => { globalThis.listed = false; new MutationObserver(() => { globalThis.listed ||= document.body.innerText.includes("이어갈 수 있음"); }).observe(document.body,{subtree:true,childList:true,characterData:true}); });
    await t.step("the main conversation asks all three, without a question for permission",async () => {
        await page.getByText("가게 shop").first().click(); await field.waitFor();
        await say(field,words + " Codex랑 agy, 다른 Claude한테도 물어보고 정리해 줘"); await page.getByRole("button",{name:"이 컴퓨터에서 실행"}).click();
        await log.getByText("세 곳에 물었습니다.").waitFor(); await t.picture(page,"1-asked");
    });
    await t.step("it hears all answers at once and puts them together",async () => {
        await log.getByText("정리: Codex: 서버에 저장하세요. 기기를 바꿔도 남습니다. / Antigravity: 서버에 저장하고 알림도 넣으세요. / Claude: 브라우저에 저장하는 편이 간단합니다.").waitFor(); await t.picture(page,"2-together");
        assert.deepEqual([[...asked].sort(),woken],[["claude","codex"],["claude"]]);
        assert.equal(await page.evaluate(() => globalThis.listed),false,"no run is listed as a conversation"); assert.equal(t.git(project,"status","--porcelain"),"");
    });
    await t.step("Codex can be the one that is told, in a thread, and names who gave no answer",async () => {
        await t.session(page,"가게 shop","codex"); const box = page.locator(".term").getByLabel("세션에 할 말"); await box.waitFor();
        await say(box,words + " 클로드랑 agy한테도 물어봐 줘");
        await page.getByText("정리: Claude: 브라우저에 저장하는 편이 간단합니다. / Antigravity는 답하지 못했습니다: Quota exceeded").waitFor(); await t.picture(page,"3-codex");
        assert.deepEqual(woken,["claude","codex"]);
    });
    const [first] = JSON.parse(readFileSync(join(own,"said.json"),"utf8")); assert.ok(first.at(-1).includes(words)); assert.equal(first.some(a => a.includes("dangerously")),false);
    await server.stop(); leaveNone(t.home);
},{claude:({text,results,use}) => { const made = script("claude",text,results,(name,input) => use("mcp__ccc_agent__" + name,input),["codex","antigravity","claude"]); return typeof made === "object" ? [made] : made; },
    codex:({text,request,use}) => { const last = request.input.at(-1), given = last.type === "function_call_output" ? [typeof last.output === "string" ? last.output : last.output.map(o => o.text ?? "").join("")] : []; return script("codex",text,given,(name,input) => use(name,input,"mcp__ccc_agent"),["claude","antigravity"]); }});
