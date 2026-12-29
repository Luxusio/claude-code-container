// G21: a day with Codex in the conversation view. What Codex did and could not do is told there, and nobody has to guess why no answer came.
import { strict as assert } from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { delay, task, until, windows } from "./kit.mjs";

const patch = (...lines) => "apply_patch <<'EOF'\n*** Begin Patch\n" + lines.join("\n") + "\n*** End Patch\nEOF\n", summary = "이어받을 모델에게 남기는 요약";
/** What the model does, by the words of the user. */
function codex({text,request,use}) {
    if (request.input.at(-1)?.type?.endsWith("_output")) return "다 했습니다";
    const run = (cmd, more = {}) => use("exec_command",{cmd,...more}), outside = {sandbox_permissions:"require_escalated",justification:"폴더 밖에 쓰기"};
    if (text.includes("handoff summary")) return summary;
    if (text === "세 파일 고쳐 줘") return run(patch("*** Update File: 읽어보기.md","@@","-# 가게","+# 새 가게","*** Add File: src/장바구니.js","+export const a = 1;","*** Add File: 메모.txt","+메모"));
    if (text === "규칙 써 줘") return run(patch("*** Add File: .codex/규칙.md","+한국어로 답하기","+짧게 답하기"));
    if (text === "없는 파일 읽어 줘") return run("cat 없는파일.txt");
    if (text === "많이 찍어 줘") return run(windows ? "1..20000" : "seq 1 20000");
    if (text === "길게 답해 줘") return Array.from({length:300},(_,i) => i + 1 + "번째 줄").join("\n\n");
    if (text.startsWith("밖에 써")) return run("echo 밖 >> ../밖.txt",outside);
    if (text === "한참 도는 일") return run("sleep 30");
    if (text.startsWith("계획부터")) return "<proposed_plan>\n# 배송 고치기\n- 살펴보기\n- 고치기\n</proposed_plan>";
    if (text.startsWith("골라")) return use("request_user_input",{questions:[{id:"where",header:"서버",question:"어디에 올릴까요?",options:[{label:"운영",description:"진짜"},{label:"시험",description:"연습"}]}]});
    if (text === "한도 넘었나") return {refused:429,error:{type:"usage_limit_reached",message:"The usage limit has been reached",plan_type:"plus",resets_in_seconds:7200}};
    if (text === "로그인 됐나") return {refused:401,error:{message:"Your authentication token has been invalidated.",code:"token_invalidated"}};
    if (text === "이상한 요청") return {refused:400,error:{message:"Invalid request",type:"invalid_request_error"}};
    return undefined;
}

await task("G21","Codex와 보내는 하루",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}}), outside = join(t.home,"밖.txt"), written = () => existsSync(outside) ? readFileSync(outside,"utf8").trim().split("\n").length : 0;
    t.settleCodex(project);
    const server = await t.serve(project), {open} = await t.browser(), page = await open(server.url);
    const log = page.getByRole("log",{name:"대화"}), field = page.locator(".term").getByLabel("세션에 할 말"), stop = page.getByRole("button",{name:"멈추기"}), last = log.locator(".talk-entry").last(), mark = last.locator(".talk-mark"), status = page.locator(".talk-now:visible");
    const yes = log.getByRole("button",{name:"허락",exact:true}), no = log.getByRole("button",{name:"거절",exact:true}), screen = page.locator(".term-screen:not([hidden])");
    let shots = 0; const shot = name => t.picture(page,String(++shots).padStart(2,"0") + "-" + name);
    const type = async text => { await field.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
    const given = text => t.said.codex.filter(s => s === text).length, answers = () => log.locator(".talk-answer").count();
    /** Says it, and waits until Codex has it. */
    const say = async text => { const before = given(text); await type(text); await until(() => given(text) > before,"Codex has: " + text,10000); };
    const over = async (ms = 10000) => { await until(async () => !await stop.isVisible() && !await status.innerText().then(s => s.trim(),() => ""),"the end of the turn",ms); };
    const done = async text => { const before = await answers(); await say(text); await until(async () => await answers() > before,"the answer to " + text,10000); await over(); };
    const toTerminal = async () => {
        await page.getByRole("button",{name:"터미널로 보기"}).click(); await screen.waitFor(); await delay(1000);
        const take = page.getByRole("button",{name:"여기서 입력하기"}); if (await take.isVisible()) { await take.click(); await delay(500); }
        await screen.click();
    }, toTalk = async () => { await page.getByRole("button",{name:"대화로 보기"}).click(); await log.waitFor(); };
    const command = async text => { await page.keyboard.type(text,{delay:30}); await delay(700); await page.keyboard.press("Enter"); };
    const api = (action, more = {}) => page.evaluate(body => fetch(location.pathname.replace(/\/$/,"") + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}).then(r => r.json()),{action,...more});
    const activity = async () => { const {projects:[{id}]} = await api("projectList"); return (await api("sessionList",{project:id})).sessions.map(s => s.activity?.state); };
    /** The last steps, unfolded. */
    const steps = async () => { const all = log.locator("details").last(); if (!await all.evaluate(d => d.open)) await all.locator("summary").click(); await delay(400); return all; };

    await t.step("a first word",async () => { await t.session(page,"가게 shop","codex"); await field.waitFor(); await done("안녕"); await log.getByText("답: 안녕",{exact:true}).waitFor(); });
    const its = page.url();
    await t.also("a patch of three files names all three",async () => {
        await done("세 파일 고쳐 줘");
        assert.equal(readFileSync(join(project,"src/장바구니.js"),"utf8"),"export const a = 1;\n");
        const all = await steps(); await shot("patch"); const text = await all.innerText();
        for (const name of ["파일 고치기","읽어보기.md","장바구니.js","메모.txt"]) assert.ok(text.includes(name),name + " in: " + text);
    });
    await t.also("a file that Codex may only change when it is allowed: the question names it and shows what goes into it",async () => {
        const rules = join(project,".codex/규칙.md"); await say("규칙 써 줘"); await yes.waitFor(); await shot("asks-file"); const asks = await log.locator(".talk-ask").innerText();
        for (const part of ["규칙.md","한국어로 답하기","짧게 답하기"]) assert.ok(asks.includes(part),part + " in: " + asks);
        assert.doesNotMatch(asks,/전부가 아닙니다/); assert.equal(existsSync(rules),false); await yes.click(); await until(() => existsSync(rules),"the file",10000); await over();
    });
    await t.also("a command that fails is marked",async () => { await done("없는 파일 읽어 줘"); const all = await steps(); await shot("fails"); assert.match(await all.innerText(),/실패 1[\s\S]*없는파일\.txt[\s\S]*실패/); });
    await t.also("long output and a long answer leave the end in sight",async () => {
        await done("많이 찍어 줘"); assert.doesNotMatch(await (await steps()).innerText(),/실패/);
        await done("길게 답해 줘"); await delay(500); assert.ok(await log.getByText("300번째 줄",{exact:true}).evaluate(e => { const {top,bottom} = e.getBoundingClientRect(); return top > 0 && bottom < innerHeight; }),"the last line is in sight"); await shot("long");
    });
    await t.also("no, once and always",async () => {
        await say("밖에 써 1"); await no.click(); await no.waitFor({state:"detached"}); await over(); assert.equal(written(),0); await steps(); await shot("no");
        await say("밖에 써 2"); await yes.click(); await until(() => written() === 1,"written once"); await over();
        await say("밖에 써 3"); await yes.waitFor(); await toTerminal(); await t.sees(page,"don't ask again"); await shot("always"); await page.keyboard.press("p"); await until(() => written() === 2,"written twice"); await toTalk(); await over(); assert.equal(await yes.count(),0);
        await done("밖에 써 4"); assert.equal(written(),3);
    });
    await t.also("a running command is stopped, and what was said meanwhile and later is answered once",async () => {
        await say("한참 도는 일"); await status.getByText("sleep 30").waitFor(); await type("그동안 한 말"); await log.getByText("지금 하는 일이 끝나면 전달합니다").waitFor(); await shot("waits");
        await stop.click(); await log.getByText("멈췄습니다").waitFor({timeout:10000}); await log.getByText("답: 그동안 한 말",{exact:true}).waitFor({timeout:10000}); await over();
        await done("이어서 하자"); assert.equal(given("그동안 한 말"),1); await shot("goes-on");
    });
    await t.also("the page is left and opened again during an answer",async () => {
        await say("오래 걸리는 일"); await page.goto("about:blank"); await delay(2000); await page.goto(its); await stop.waitFor({timeout:10000}); await shot("came-back");
        await log.getByText("답: 오래 걸리는 일",{exact:true}).waitFor({timeout:12000}); assert.equal(await log.locator(".talk-bubble").getByText("오래 걸리는 일",{exact:true}).count(),1); await over();
    });
    const failure = async (words, tells, ms) => {
        await say(words); const before = Date.now();
        // Codex has the words a moment before the page shows that it works, so nothing to see does not mean the end yet.
        await mark.waitFor({timeout:ms}); await over(ms); await delay(700); await shot("failure"); console.log("     no answer after " + (Date.now() - before) / 1000 + " s");
        const works = await activity(); console.log("     the session is: " + works); assert.match(await mark.innerText({timeout:1000}),tells); assert.match(await mark.innerText(),/다시/); assert.match(String(works),/^(ready|idle)$/,"nobody works any more");
    };
    await t.also("the connection to the model is away for a moment",async () => { t.models.codex.away(true); const before = await answers(); await type("잠깐 끊긴 말"); await delay(2500); t.models.codex.away(false); await until(async () => await answers() > before,"the answer",15000); await over(); });
    await t.also("the connection is away for long: the conversation says so and what to do",async () => {
        t.models.codex.away(true); await type("끊긴 동안 한 말"); await stop.waitFor({timeout:10000}); await over(60000); await delay(700); await shot("away");
        try { console.log("     the session is: " + await activity()); assert.match(await mark.innerText({timeout:1000}),/연결/); assert.match(await mark.innerText(),/다시/); assert.match(String(await activity()),/^(ready|idle)$/,"nobody works any more"); } finally { t.models.codex.away(false); }
        await done("이제 되니"); await log.getByText("답: 이제 되니",{exact:true}).waitFor();
    });
    await t.also("the limit of the account is used up",() => failure("한도 넘었나",/한도/,10000));
    await t.also("the login is gone",() => failure("로그인 됐나",/로그인/,20000));
    await t.also("the model refuses for another reason",() => failure("이상한 요청",/답하지 못했습니다/,10000));
    await t.also("the reason is in the terminal, one click away",async () => { await last.getByRole("button",{name:"까닭 보기"}).click(); await t.sees(page,"Invalid request"); await toTalk(); await done("다시 해 보자"); });
    await t.also("a plan, and a question of it",async () => {
        await toTerminal(); await command("/plan"); await delay(1500); await toTalk(); await say("계획부터 세워 줘"); await over(); await delay(500); await shot("plan"); assert.doesNotMatch(await log.innerText(),/proposed_plan/); assert.match(await last.innerText(),/배송 고치기/);
        await toTerminal(); await delay(500); await shot("plan-terminal"); await page.keyboard.press("Escape"); await delay(500); await toTalk();
        await say("골라 줘"); await log.getByRole("button",{name:/시험/}).click(); await status.getByText("질문 · 어디에 올릴까요?").waitFor(); await shot("question"); await log.getByRole("button",{name:"답하기",exact:true}).click(); await until(() => t.said.codex.at(-1).includes("시험"),"the choice reaches Codex",10000); await over();
    });
    await t.also("/compact in the terminal: the conversation says so, without the notes of the model for itself",async () => {
        await toTerminal(); await command("/compact"); await t.sees(page,"compacted",'[data-panel="session"]',10000); await toTalk(); await log.getByText("앞의 대화를 요약했습니다").waitFor({timeout:10000}); await shot("compact");
        assert.equal(await log.getByText(summary).count(),0); await done("요약한 뒤의 말");
    });
    await t.also("/new in the terminal: the conversation is the new one, and the next words go there",async () => {
        await toTerminal(); await command("/new"); await delay(1500); await toTalk(); await log.getByText("아직 나눈 대화가 없습니다").waitFor({timeout:10000}); await done("새 대화의 첫 말"); assert.equal(await log.locator(".talk-bubble").count(),1); await shot("new");
    });
    await t.also("a second Codex in the same project: each answers its own",async () => {
        await t.session(page,"가게 shop","codex"); await until(async () => page.url() !== its && await log.getByText("아직 나눈 대화가 없습니다").isVisible(),"the second session"); const second = page.url();
        await say("둘째 오래"); await page.goto(its); await done("첫째의 말"); assert.equal(await log.getByText("둘째 오래").count(),0); await shot("first");
        await page.goto(second); await log.getByText("답: 둘째 오래",{exact:true}).waitFor({timeout:12000}); await over(); assert.equal(await log.locator(".talk-bubble").count(),1); await shot("second");
    });
    await server.stop();
},{codex});
