// G41: threads that the user starts by hand with a changed mind about the AI, pictures and files both ways, and questions of several threads at once,
// while the user goes on elsewhere. Everything arrives once, at the right one, and is there after a reload and a restart.
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { delay, task, until } from "./kit.mjs";

/** A plain picture. Its size tells which one it is. */
function png(width, height, color) {
    const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type),data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length); body.copy(out,4); out.writeUInt32BE(crc32(body),body.length + 4); return out; };
    const head = Buffer.alloc(13), row = Buffer.concat([Buffer.alloc(1),...Array(width).fill(Buffer.from(color))]);
    head.writeUInt32BE(width); head.writeUInt32BE(height,4); head.set([8,2],8);
    return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n","latin1"),chunk("IHDR",head),chunk("IDAT",deflateSync(Buffer.concat(Array(height).fill(row)))),chunk("IEND",Buffer.alloc(0))]);
}
const sizeOf = ({data}) => data.readUInt32BE(16) + "x" + data.readUInt32BE(20);

const ccc = "mcp__ccc_agent__", news = [];
const threadOf = all => all.includes("From the main conversation of this project");
/** What a thread does that is to show something: it shows its picture and its file, then reports its task. The same behind both tools. */
function shows({all,result,use}) {
    const title = /할 일: (그림[^"\\\n]*)/.exec(all)?.[1], work = [...all.matchAll(/"id\\*":\\*"([0-9a-f-]{36})\\*"[^{}]*?revision\\*":(\d+)/g)].at(-1);
    if (!title) return undefined;
    if (!result) return use("task_add",{title,steps:["보여 주기"]});
    if (/state\\*":\\*"done/.test(result)) return "다 보여 드렸습니다: " + title;
    if (/state\\*":\\*"shown/.test(result)) return use("task_update",{id:work[1],revision:Number(work[2]),finished_steps:["s1"],state:"done",result:title + " 끝",evidence:["확인함"]});
    if (/state\\*":\\*"not shown/.test(result)) return "보여 주지 못했습니다: " + result.slice(0,200);
    const tool = title.includes("코덱스") ? "codex" : "claude";
    return use("file_show",{files:[tool + "-screen.png",tool + "-report.txt"],caption:title + " 결과",request_id:crypto.randomUUID()});
}
/** A command that asks first: "만들어: name". */
const wanted = text => /만들어: (\S+)/.exec(text)?.[1];
const heard = messages => {
    const fresh = JSON.stringify(messages.slice(messages.findLastIndex(m => m.role === "assistant" || m.type === "function_call") + 1)).replace(/\\+n/g,"\n").replace(/\\+"/g,'"');
    const files = [...fresh.matchAll(/^- (\/[^"\n]+)/gm)].map(m => m[1]), about = /The thread "([^"]+)/.exec(fresh)?.[1];
    news.push({about,files});
    return files.length && {files,caption:about + "에서 온 것",request_id:crypto.randomUUID()};
};
function claude({text,results,request,use}) {
    const all = JSON.stringify(request.messages), known = results.join("\n");
    if (threadOf(all)) { const own = shows({all,result:known,use:(name,input) => use(ccc + name,input)}); return own && typeof own !== "string" ? [own] : own; }
    const name = wanted(text), [,title,tool] = /맡겨: (.+) = (\w+)/.exec(text) ?? [];
    if (name) return [use("Bash",{command:"touch " + name,description:name + " 만들기"})];
    if (title) return [use(ccc + "thread_start",{title,tool,task:"할 일: " + title,request_id:crypto.randomUUID()})];
    if (known.includes('"thread"')) return "맡겼습니다.";
    if (/state":"shown/.test(known)) return "스레드가 만든 것입니다.";
    if (text.includes("CCC")) { const show = heard(request.messages); return show ? [use(ccc + "file_show",show)] : "소식을 들었습니다."; }
    return undefined;
}
function codex({text,request,use}) {
    const all = JSON.stringify(request.input), last = request.input.at(-1), result = last.type === "function_call_output" ? JSON.stringify(last.output) : "";
    if (threadOf(all)) return shows({all,result,use:(name,input) => use(name,input,"mcp__ccc_agent")});
    const name = !result && wanted(text), [,title,tool] = !result && /맡겨: (.+) = (\w+)/.exec(text) || [];
    if (title) return use("thread_start",{title,tool,task:"할 일: " + title,request_id:crypto.randomUUID()},"mcp__ccc_agent");
    if (/thread\\*":/.test(result)) return "코덱스가 맡겼습니다.";
    if (/state\\*":\\*"shown/.test(result)) return "스레드가 만든 것입니다.";
    if (!result && text.includes("CCC")) { const show = heard(request.input); return show ? use("file_show",show,"mcp__ccc_agent") : "소식을 들었습니다."; }
    return name ? use("exec_command",{cmd:"touch " + name,sandbox_permissions:"require_escalated",justification:name + " 만들기"}) : undefined;
}

// Without a language that knows Korean, Chromium cannot open a chosen file with a Korean name.
if (process.platform === "linux") process.env.LC_ALL ||= "C.UTF-8";
await task("G41","스레드와 주고받기",async t => {
    const shown = {"claude-screen.png":png(320,180,[230,120,30]),"codex-screen.png":png(330,190,[30,120,230])};
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n","claude-report.txt":"클로드의 보고\n둘째 줄\n","codex-report.txt":"코덱스의 보고\n둘째 줄\n"}}), given = join(t.home,"내 파일");
    for (const [name,bytes] of Object.entries(shown)) writeFileSync(join(project,name),bytes);
    t.settleClaude(project); t.settleCodex(project); mkdirSync(given);
    let count = 0, shots = 0, server = await t.serve(project);
    const user = await t.browser(), page = await user.open(server.url);
    const main = page.getByLabel("메인 대화",{exact:true}).first(), log = main.getByRole("log",{name:"대화"}), field = main.getByLabel("세션에 할 말");
    const side = page.getByLabel("스레드",{exact:true}).first(), list = side.locator(".thread-list").first(), beside = side.locator(".thread-open"), its = beside.getByRole("log",{name:"대화"}), words = beside.getByLabel("세션에 할 말");
    const single = page.locator(".term"), sfield = single.getByLabel("세션에 할 말"), slog = single.getByRole("log",{name:"대화"});
    const shot = async name => { await delay(400); await t.picture(page,String(++shots).padStart(2,"0") + "-" + name); };
    const write = async (where, text) => { await where.click(); await page.keyboard.insertText(text); }, say = async (where, text) => { await write(where,text); await page.keyboard.press("Enter"); };
    const home = async () => { await page.locator(".tree .project",{hasText:"가게 shop"}).click(); await field.waitFor(); };
    const row = title => list.locator(".thread-row").filter({hasText:title}).first();
    const back = async () => { if (await beside.isVisible()) await beside.locator('[data-action="thread-list"]').click(); await list.waitFor(); };
    const show = async title => {
        await back();
        const done = list.locator('[data-action="done-threads"][aria-expanded="false"]');
        await until(async () => await row(title).isVisible() || await done.isVisible() && (await done.click(),false),"the thread " + title,10000);
        await row(title).locator(".thread-main-button").click(); await words.waitFor();
    };
    /** How often these words of the user reached the model of this tool. */
    const got = (tool, text) => t.said[tool].map(s => tool === "claude" ? s.raw.at(-1) ?? "" : s).filter(s => s.split("\n").includes(text));
    const once = async (where, text) => { await where.getByText(text,{exact:true}).first().waitFor(); assert.equal(await where.getByText(text,{exact:true}).count(),1,"once: " + text); };
    const isSeen = image => image.evaluate(e => e.complete && e.naturalWidth > 0 && e.getBoundingClientRect().width >= 24);
    /** A picture and a text that nobody had before, under names that tell them apart. */
    const pair = name => {
        const width = 200 + ++count, picture = join(given,name + " 그림.png"), text = join(given,name + " 메모.txt");
        writeFileSync(picture,png(width,120,[40 * (count % 6),90,160])); writeFileSync(text,name + "의 메모 " + count + "\n");
        return {name,picture,text,size:width + "x120"};
    };
    /** The picture is pasted as after a screenshot, the text is chosen with the clip. */
    const attach = async (box, where, {picture,text}) => {
        const chips = box.locator(".talk-files .talk-file"), before = await chips.count();
        await where.click();
        await page.evaluate(data => navigator.clipboard.write([new ClipboardItem({"image/png":new Blob([Uint8Array.from(atob(data),c => c.charCodeAt(0))],{type:"image/png"})})]),readFileSync(picture).toString("base64"));
        // The browser writes the picture anew when it goes into the clipboard. What lies there is what the user pastes.
        writeFileSync(picture,Buffer.from(await page.evaluate(async () => { const [item] = await navigator.clipboard.read(), bytes = new Uint8Array(await (await item.getType("image/png")).arrayBuffer()); return btoa(String.fromCharCode(...bytes)); }),"base64"));
        await page.keyboard.press("ControlOrMeta+v");
        await until(async () => await chips.count() === before + 1,"the pasted picture");
        const asked = page.waitForEvent("filechooser"); await box.getByRole("button",{name:"파일 첨부"}).click(); await (await asked).setFiles(text);
        await until(async () => await chips.count() === before + 2 && !await box.locator(".talk-files").getByText("전달하는 중").count(),"both are there");
        assert.ok(await isSeen(chips.locator("img").last()));
    };
    /** The model was told of exactly these two, once, and they are what the user has. */
    const arrived = async (tool, text, {picture,text:note,size}) => {
        const [one] = await until(() => { const all = got(tool,text); return all.length && all; },text + " arrives at " + tool), paths = [...one.matchAll(/^- (.*)$/gm)].map(m => m[1]);
        assert.equal(paths.length,2,one); for (const [i,file] of [picture,note].entries()) assert.deepEqual(readFileSync(paths[i]),readFileSync(file),paths[i]);
        await until(() => t.pictures[tool].map(sizeOf).includes(size),tool + " sees the picture " + size);
        assert.equal(t.pictures[tool].map(sizeOf).filter(s => s === size).length,1,"the picture once"); assert.equal(got(tool,text).length,1,text + " once");
    };
    const gave = [];
    /** What the user gave stands in the conversation. */
    const stands = async (where, text, name) => {
        const turn = where.locator(".talk-own").filter({hasText:text}); await turn.first().waitFor(); assert.equal(await turn.count(),1,text);
        await until(() => isSeen(turn.locator(".talk-picture img").first()),"the picture of " + text,10000); assert.equal(await turn.locator(".talk-picture").count(),1,text);
        assert.equal(await turn.locator(".talk-file").filter({hasText:name + " 메모.txt"}).count(),1,text);
    };
    const idle = box => box.getByRole("button",{name:"멈추기"}).waitFor({state:"hidden"});

    await page.getByText("가게 shop").first().click(); await field.waitFor();
    // What threads give the user.
    const gifts = [["그림 클로드","claude","320"],["그림 코덱스","codex","330"]];
    const isGiven = async (where, caption, tool, width) => {
        const figure = where.locator(".talk-shown").filter({hasText:caption}); await figure.first().waitFor(); assert.equal(await figure.count(),1,caption);
        const image = figure.locator(".talk-picture img"); await until(async () => await image.count() === 1 && await isSeen(image),"the picture of " + caption,10000);
        assert.equal(await image.evaluate(e => String(e.naturalWidth)),width); assert.equal(await figure.locator(".talk-file").filter({hasText:tool + "-report.txt"}).count(),1);
        return figure;
    };
    const gift = ([title,tool,width]) => t.also("a thread of " + tool + " shows a picture and a file, and the news in the main conversation has them",async () => {
        await home(); await back(); await say(field,"맡겨: " + title + " = " + tool); await log.locator(".thread-card").filter({hasText:title}).waitFor(); await until(() => news.some(n => n.about === title),"the news",40000);
        const figure = await isGiven(log,title + "에서 온 것",tool,width); assert.ok((await figure.innerText()).includes("‘" + title + "’ 스레드에서")); await idle(main); await shot("news-" + tool);
        await show(title); const own = await isGiven(its,title + " 결과",tool,width); await shot("shown-" + tool); await own.locator(".talk-file").click(); await page.getByText(tool === "claude" ? "클로드의 보고" : "코덱스의 보고").last().waitFor(); await shot("file-" + tool); await page.keyboard.press("Escape");
        await own.locator(".talk-picture").click(); await until(() => page.locator("dialog[open] img").first().isVisible(),"the picture large"); await shot("large-" + tool); await page.keyboard.press("Escape"); await page.locator("dialog[open]").waitFor({state:"detached"});
        await delay(1500); assert.equal(news.filter(n => n.about === title).length,1,"told once");
    });
    // 1. Threads by hand.
    const picks = async (...tools) => { for (const tool of tools) await page.locator(`dialog[open] label:has(input[name=runtime][value=${tool}])`).click(); };
    const byHand = async (first, ...tools) => {
        await home(); await back(); await side.locator('[data-action="new-session"]').click(); await page.locator("dialog[open] input[name=runtime]").first().waitFor({state:"attached"});
        await picks(...tools); await shot("dialog-" + tools.at(-1)); await page.locator("dialog[open] button[type=submit]").click(); await page.locator("dialog[open]").waitFor({state:"detached"});
        await sfield.waitFor(); await say(sfield,first); await once(slog,"답: " + first); assert.equal(got(tools.at(-1),first).length,1); assert.equal(got(tools.at(-1) === "claude" ? "codex" : "claude",first).length,0); await shot("first-" + tools.at(-1));
    };
    await t.step("a thread by hand: the AI is changed back and forth, and it opens with the last one",async () => {
        await byHand("사과 이야기","codex","claude","codex","claude"); await byHand("배 이야기","claude","codex"); await byHand("포도 이야기","codex","claude"); await byHand("감 이야기","claude","codex","claude","codex");
        await home(); await shot("four");
    });
    const [apple,pear,grape,persimmon] = ["사과 이야기","배 이야기","포도 이야기","감 이야기"];
    const ai = main.locator(".talk-tools .ui-select"), { pickFrom } = (await import("../real-tests/pick.cjs")).default;
    const here = page.getByRole("button",{name:"이 컴퓨터에서 실행"});
    await t.step("the main conversation: the AI is changed with words in the box, and the words go once to the last one",async () => {
        await write(field,"처음 하는 말"); await pickFrom(ai,"codex"); assert.equal(await field.inputValue(),"처음 하는 말"); await pickFrom(ai,"claude"); await pickFrom(ai,"codex"); await shot("main-codex");
        await field.click(); await page.keyboard.press("End"); await page.keyboard.insertText(" 하나"); await page.keyboard.press("Enter");
        await here.waitFor(); await shot("main-where"); await here.click();
        await once(log,"답: 처음 하는 말 하나"); assert.equal(got("codex","처음 하는 말 하나").length,1); assert.equal(got("claude","처음 하는 말 하나").length,0);
    });
    await gift(gifts[1]);
    await t.step("another AI for the main conversation begins a new one, and nothing of the earlier one stays in it",async () => {
        await home();
        await write(field,"이제 클로드와"); await pickFrom(ai,"claude"); await pickFrom(ai,"codex"); await pickFrom(ai,"claude"); assert.equal(await field.inputValue(),"이제 클로드와"); await shot("main-to-claude");
        await field.click(); await page.keyboard.press("Enter"); if (await here.waitFor({timeout:4000}).then(() => true,() => false)) await here.click();
        await once(log,"답: 이제 클로드와"); assert.equal(got("claude","이제 클로드와").length,1); assert.equal(got("codex","이제 클로드와").length,0); await delay(2000); await shot("main-claude");
        assert.equal(await main.getByText("처음 하는 말 하나",{exact:true}).count(),0,"the first words belong to the conversation that is a thread now"); await show("메인 대화"); await once(its,"처음 하는 말 하나"); await once(its,"답: 처음 하는 말 하나"); await shot("main-before");
    });
    // 2. Pictures and files of the user.
    const gives = async (box, where, text, tool, name) => { const files = pair(name); await attach(box,where,files); await say(where,text); gave.push({where:box === main ? undefined : box.at,text,name}); return files; };
    const side2 = title => Object.assign(Object.create(beside),{at:title});
    await t.also("a picture and a text file in the main conversation",async () => { const files = await gives(main,field,"메인 그림이야","claude","메인"); await arrived("claude","메인 그림이야",files); await stands(log,"메인 그림이야","메인"); await idle(main); await shot("main-files"); });
    for (const [title,tool] of [[apple,"claude"],[pear,"codex"]]) {
        await t.also("the same in an idle thread of " + tool,async () => {
            await show(title); const text = title + " 그림이야", files = await gives(side2(title),words,text,tool,title); await arrived(tool,text,files); await stands(its,text,title); await idle(beside); await shot("idle-" + tool);
        });
        await t.also("in a busy thread of " + tool + " it waits and arrives once",async () => {
            await show(title); await say(words,"오래 걸리는 " + title); await until(() => got(tool,"오래 걸리는 " + title).length,"the long work");
            const text = title + " 바쁠 때", files = await gives(side2(title),words,text,tool,title + " 바쁜"); await shot("busy-" + tool); const from = Date.now(); await beside.getByText("지금 하는 일이 끝나면 전달합니다").waitFor(); console.log("     says that it waits after " + (Date.now() - from) + " ms"); assert.equal(got(tool,text).length,0); await arrived(tool,text,files); await stands(its,text,title + " 바쁜"); await idle(beside);
        });
        await t.also("after a stop in a thread of " + tool,async () => {
            await show(title); await say(words,"오래 걸리는 둘째 " + title); await until(() => got(tool,"오래 걸리는 둘째 " + title).length,"the long work"); const from = Date.now(), took = what => { console.log("     " + what + " after " + (Date.now() - from) + " ms"); }; await beside.getByRole("button",{name:"멈추기"}).click(); await idle(beside); took("idle");
            const text = title + " 멈춘 뒤", files = await gives(side2(title),words,text,tool,title + " 멈춘"); took("sent"); await arrived(tool,text,files); took("arrived"); await stands(its,text,title + " 멈춘"); await idle(beside); await shot("stopped-" + tool);
        });
    }
    for (const [title,tool] of [[grape,"claude"],[persimmon,"codex"]]) await t.also("in a closed thread of " + tool + ", which opens again for it",async () => {
        await back(); await row(title).click({button:"right"}); await page.locator('[data-action="close"]:visible').last().click(); await delay(500);
        if (await page.locator("dialog[open]").isVisible()) await page.locator("dialog[open]").getByRole("button",{name:"닫기",exact:true}).last().click();
        // While it can be taken back, the thread is not open for words.
        await row(title).locator(".thread-main-button").click(); await beside.waitFor(); await shot("closed-" + tool); const from = Date.now(); await until(() => words.isVisible(),"the box",45000); console.log("     the box was back after " + (Date.now() - from) / 1000 + " s"); await shot("ended-" + tool);
        const text = title + " 닫은 뒤", files = await gives(side2(title),words,text,tool,title + " 닫은"); await arrived(tool,text,files); await stands(its,text,title + " 닫은"); await idle(beside); await shot("reopened-" + tool);
    });
    await gift(gifts[0]);
    const everything = async () => {
        for (const {where,text,name} of gave) if (!where) await stands(log,text,name);
        await isGiven(log,"그림 클로드에서 온 것","claude","320"); await show("메인 대화"); await isGiven(its,"그림 코덱스에서 온 것","codex","330");
        for (const {where,text,name} of gave) if (where) { await show(where); await stands(its,text,name); }
        for (const [title,tool,width] of gifts) { await show(title); await isGiven(its,title + " 결과",tool,width); }
        assert.equal(await page.getByText(/보내는 중|보내지 못했습니다|끝나면 전달/).count(),0);
    };
    await t.also("all of it is there after the page was loaded anew",async () => { await page.reload(); await home(); await everything(); await shot("reloaded"); });
    // 3. Questions of several threads.
    const asks = title => main.locator(".thread-ask").filter({hasText:title}), made = name => existsSync(join(project,name));
    const ask = async (title, name) => { await show(title); await say(words,"만들어: " + name); await its.locator(".talk-ask pre").getByText("touch " + name).waitFor(); };
    await t.step("two threads ask at the same time while the user goes on, and every answer goes to the right one",async () => {
        await ask(apple,"from-apple"); await shot("asks-claude"); await ask(pear,"from-pear"); await shot("asks-codex"); await back();
        for (const title of [apple,pear]) assert.equal(await list.locator('.thread-row[data-state="waiting"]').filter({hasText:title}).count(),1,title + " waits in the list");
        assert.equal(await main.locator(".thread-ask").count(),2); await shot("both-ask");
        await say(field,"그동안 다른 얘기"); await once(log,"답: 그동안 다른 얘기"); await show(grape); await say(words,"포도는 어때"); await once(its,"답: 포도는 어때"); await shot("goes-on");
        await page.locator('[data-key="v:home"]').click(); const jobs = page.locator('.home-job[data-tone="wait"]'); await until(async () => await jobs.count() === 2,"both wait on the home page",10000); await shot("home"); await jobs.first().click(); await delay(1000); await shot("from-home");
        assert.equal(made("from-apple") || made("from-pear"),false); await home();
        await asks(pear).getByRole("button",{name:"허락",exact:true}).click(); await until(() => made("from-pear"),"the command of the pear"); await asks(pear).waitFor({state:"detached"}); assert.equal(await asks(apple).count(),1); assert.equal(made("from-apple"),false); await shot("one-left");
        await asks(apple).getByRole("button",{name:"거절",exact:true}).click(); await asks(apple).waitFor({state:"detached"}); await shot("none-left"); await show(apple); await idle(beside); await shot("refused-claude"); assert.equal(made("from-apple"),false);
    });
    await t.step("the other way round, answered in the threads: Claude is allowed, Codex is refused",async () => {
        await ask(persimmon,"from-persimmon"); await ask(grape,"from-grape"); await its.getByRole("button",{name:"허락",exact:true}).click(); await until(() => made("from-grape"),"the command of the grape");
        await show(persimmon); assert.equal(await its.locator(".talk-ask").count(),1); await its.getByRole("button",{name:"거절",exact:true}).click(); await its.locator(".talk-ask").waitFor({state:"detached"}); await idle(beside); await shot("refused-codex"); assert.equal(made("from-persimmon"),false);
        for (const title of [apple,pear,grape,persimmon]) { await show(title); await say(words,title + " 끝인사"); await once(its,"답: " + title + " 끝인사"); }
        for (const [tool,name] of [["claude","from-apple"],["codex","from-pear"],["claude","from-grape"],["codex","from-persimmon"]]) assert.equal(got(tool,"만들어: " + name).length,1,name);
    });
    await t.also("a question waits over a restart of the server, and all pictures and files are there",async () => {
        await ask(pear,"after-restart"); await server.stop(); await delay(1000); await shot("away"); server = await t.serve(project); await page.goto(server.url); await home(); await shot("back");
        await everything(); await home(); await asks(pear).getByRole("button",{name:"허락",exact:true}).click(); await until(() => made("after-restart"),"the command after the restart"); await asks(pear).waitFor({state:"detached"}); await back(); await shot("end");
        assert.equal(news.length,2,JSON.stringify(news.map(n => n.about)));
    });
    await server.stop();
},{claude,codex});
