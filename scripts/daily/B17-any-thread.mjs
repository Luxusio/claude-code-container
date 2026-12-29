// B17: a session of Antigravity or OpenCode is a thread like any other. The user writes in it, answers what it asks, stops it and goes on later, and a main conversation gives it work.
//   DAILY_OPENCODE  the program of OpenCode, 1 or 2. Without it only Antigravity is tried. DAILY_OPENCODE_CONFIG: the folder of its settings after a first start, in which version 1 installs packages. Needed without a way to npm
import { strict as assert } from "node:assert";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { leaveNone } from "./containers.mjs";
import { task, until, windows } from "./kit.mjs";
import { agy, opencodeModel } from "./other-tools.mjs";

const program = process.env.DAILY_OPENCODE, filled = process.env.DAILY_OPENCODE_CONFIG;
await task("B17","어떤 AI든 스레드로",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}}), own = join(t.home,"own-bin"), path = Object.keys(t.env).find(n => n.toUpperCase() === "PATH");
    mkdirSync(own); writeFileSync(join(own,"agy.cjs"),agy);
    if (windows) writeFileSync(join(own,"agy.cmd"),`@"${process.execPath}" "%~dp0agy.cjs" %*\r\n`); else { writeFileSync(join(own,"agy"),`#!/bin/sh\nexec "${process.execPath}" "${join(own,"agy.cjs")}" "$@"\n`); chmodSync(join(own,"agy"),0o755); }
    if (program) { if (windows) writeFileSync(join(own,"opencode.cmd"),`@"${program}" %*\r\n`); else { writeFileSync(join(own,"opencode"),`#!/bin/sh\nexec "${program}" "$@"\n`); chmodSync(join(own,"opencode"),0o755); } }
    t.env[path] = own + delimiter + t.env[path]; t.env.OPENCODE_DISABLE_MODELS_FETCH = "1";
    const model = await opencodeModel(); t.after(() => model.close());
    mkdirSync(join(t.home,".config/opencode"),{recursive:true}); if (filled) cpSync(filled,join(t.home,".config/opencode"),{recursive:true}); writeFileSync(join(t.home,".config/opencode/opencode.json"),JSON.stringify(model.settings()));
    t.settleClaude(project);
    let server = await t.serve(project);
    const {open} = await t.browser(), page = await open(server.url), started = () => readFileSync(join(own,"started.jsonl"),"utf8").trim().split("\n").map(l => JSON.parse(l));
    const term = page.locator(".term"), box = term.getByLabel("세션에 할 말"), log = term.getByRole("log",{name:"대화"});
    const say = async (field, text) => { await field.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
    const toTerminal = () => page.getByRole("button",{name:"터미널로 보기"}).first().click(), toTalk = () => page.getByRole("button",{name:"대화로 보기"}).first().click();
    await page.getByText("가게 shop").first().click();
    async function basics(tool, name) {
        await t.step(name + " answers in the conversation of its session",async () => {
            await t.session(page,"가게 shop",tool); await box.waitFor(); await say(box,"안녕 하나"); await log.getByText(name + "의 답: 안녕 하나").waitFor(); await t.picture(page,tool + "-1-answer");
            assert.equal(await log.getByText("안녕 하나",{exact:true}).count(),1,"the words stand there once");
        });
        await t.step(name + " takes the next words while it works, and does them afterwards",async () => {
            await say(box,"안녕 둘"); await say(box,"안녕 셋"); await log.getByText(name + "의 답: 안녕 셋").waitFor(); assert.equal(await log.getByText(name + "의 답: 안녕 둘").count(),1);
        });
        await t.step(name + " is stopped from the page",async () => {
            await say(box,"천천히 해 줘"); const stop = term.getByRole("button",{name:/멈추기|중지/}).first(); await stop.click(); await stop.waitFor({state:"hidden"});
            await say(box,"안녕 넷"); await log.getByText(name + "의 답: 안녕 넷").waitFor(); await t.picture(page,tool + "-2-stopped");
        });
    }
    await basics("antigravity","agy");
    await t.step("words wait while the user writes something in the terminal of agy",async () => {
        await toTerminal(); await t.sees(page,"agy의 답: 안녕 넷"); await page.locator(".term-screen:not([hidden]) .xterm-helper-textarea").first().focus(); await page.keyboard.type("draft"); await t.sees(page,"> draft");
        await toTalk(); await say(box,"안녕 다섯"); await term.getByText("쓰다 만 글이 있어 기다립니다").waitFor(); await t.picture(page,"agy-3-draft");
        await toTerminal(); await page.locator(".term-screen:not([hidden]) .xterm-helper-textarea").first().focus(); for (let i = 0; i < 5; i++) await page.keyboard.press("Backspace");
        await toTalk(); await log.getByText("agy의 답: 안녕 다섯").waitFor();
    });
    await t.step("what agy asks is answered in its terminal, and the page says so",async () => {
        await say(box,"허락 받을 일"); await term.getByText("승인이나 답변을 기다립니다").waitFor(); await t.picture(page,"agy-4-asks");
        await toTerminal(); await page.locator(".term-screen:not([hidden]) .xterm-helper-textarea").first().focus(); await page.keyboard.type("y"); await toTalk(); await log.getByText("agy의 답: 허락받아 했습니다").waitFor();
    });
    const main = page.getByLabel("메인 대화",{exact:true}).first(), field = main.getByRole("textbox").first(), words = main.getByRole("log",{name:"대화"}), beside = page.getByRole("textbox").last();
    if (!program) t.skip("OpenCode","DAILY_OPENCODE names no program");
    else {
        await basics("opencode","OpenCode");
        await t.step("what OpenCode asks is answered in the page",async () => {
            await say(box,"허락 받을 일"); await term.getByRole("button",{name:"허락",exact:true}).click(); await until(() => existsSync(join(project,"made-by-opencode")),"its command"); await log.getByText("OpenCode의 답: 도구를 썼습니다.").first().waitFor();
            await say(box,"색 골라 줘"); await term.getByText("눈에 띔").first().waitFor(); await t.picture(page,"opencode-3-question"); await term.getByText("파랑",{exact:true}).first().click(); await page.waitForTimeout(300);
            const send = term.getByRole("button",{name:/답하기|보내기/}).first(); if (await send.isVisible()) await send.click(); await log.getByText(/도구를 썼습니다.*파랑/).waitFor();
        });
        await t.step("OpenCode holds the main conversation and gives a thread of agy its work",async () => {
            await page.getByText("가게 shop").first().click(); await field.waitFor(); await main.getByRole("combobox",{name:"메인 대화의 AI"}).or(main.getByRole("button",{name:"메인 대화의 AI"})).first().click(); await page.getByRole("option",{name:"OpenCode"}).click();
            await say(field,"맡겨 antigravity: 장바구니 보기"); await page.getByRole("button",{name:"이 컴퓨터에서 실행"}).click();
            await words.getByText("소식: agy의 답: 장바구니 보기").waitFor({timeout:60000}); await t.picture(page,"main-1-news");
            assert.equal(model.seen.filter(s => s.includes("answered")).length >= 1,true,"the main conversation hears that it answered");
        });
        await t.step("the user goes on in that thread",async () => {
            await words.getByRole("button",{name:/장바구니 보기/}).last().click(); await page.waitForTimeout(1000); await say(beside,"안녕 스레드"); await page.getByText("agy의 답: 안녕 스레드",{exact:true}).waitFor(); await t.picture(page,"main-2-thread");
        });
    }
    await t.step("after a restart of the server the conversations go on in the same programs",async () => {
        const before = started().length; await server.stop(); server = await t.serve(project); const again = await open(server.url); await again.getByText("가게 shop").first().click(); await again.locator(".thread-main-button").filter({hasText:"안녕 하나"}).last().click();
        const last = again.getByPlaceholder("안녕 하나에 말하기"); await last.click(); await again.keyboard.insertText("안녕 여섯"); await again.keyboard.press("Enter");
        await again.getByText("agy의 답: 안녕 여섯",{exact:true}).waitFor(); assert.equal(started().length,before); await t.picture(again,"after-restart");
    });
    await server.stop(); leaveNone(t.home);
});
