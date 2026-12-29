// The conversation of a session with the real Claude CLI. Only the model is a stand-in, so nothing of an account is used.
//   CLAUDE=<claude> PW=<playwright-core> BIN=<chromium> node scripts/real-tests/session-talk-claude.mjs [screenshot folder]
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { environment, model, seen, settled } from "./fixtures/claude-model.mjs";
import { sandbox, until } from "./messages-support.mjs";

function picture(width, height) {
    const part = (type,data) => { const body = Buffer.concat([Buffer.from(type),data]), size = Buffer.alloc(4), sum = Buffer.alloc(4); size.writeUInt32BE(data.length); sum.writeUInt32BE(crc32(body)); return Buffer.concat([size,body,sum]); };
    const head = Buffer.alloc(13); head.writeUInt32BE(width); head.writeUInt32BE(height,4); head.set([8,2],8);
    const rows = Buffer.concat(Array.from({length:height},(_,y) => Buffer.concat([Buffer.from([0]),Buffer.alloc(width * 3,y < 40 ? 60 : 225)])));
    return Buffer.concat([Buffer.from("89504e470d0a1a0a","hex"),part("IHDR",head),part("IDAT",deflateSync(rows)),part("IEND",Buffer.alloc(0))]);
}
const {chromium} = createRequire(import.meta.url)(process.env.PW ?? "playwright-core"), stand = await model();
await sandbox(async ({serve,home,root,env}) => {
    rmSync(join(home,"bin/claude"));
    symlinkSync(process.env.CLAUDE,join(home,"bin/claude"));
    Object.assign(env,environment(stand.port));
    writeFileSync(join(home,".claude.json"),JSON.stringify(settled(root)));
    mkdirSync(join(home,".claude"));
    writeFileSync(join(home,".claude/settings.json"),JSON.stringify({permissions:{defaultMode:"default"}}));
    let server = await serve();
    const project = (await server.api("projectList")).projects[0].id;
    const start = () => server.api("sessionStart",{project,environment:"local",runtime:"claude",client:crypto.randomUUID(),cols:100,rows:30,requestId:crypto.randomUUID()});
    const {id} = await start(), browser = await chromium.launch({executablePath:process.env.BIN,headless:true});
    try {
        const open = async () => { const page = await browser.newPage({viewport:{width:1360,height:900},deviceScaleFactor:Number(process.env.SCALE ?? 1)}); page.setDefaultTimeout(12000); await page.goto(server.url + "#p/" + project + "/" + id); return page; };
        const page = await open(), log = page.getByRole("log",{name:"대화"}), field = page.locator(".term").getByLabel("세션에 할 말");
        const shot = async name => { if (process.argv[2]) await page.screenshot({path:join(process.argv[2],name + ".png")}); };
        const say = async text => { await field.fill(text); await field.press("Enter"); };
        await field.waitFor();
        await say("안녕");
        await log.getByText("답: 안녕").waitFor();
        console.log("PASS the real CLI takes a message and its answer is in the conversation");

        await say("명령 하나 실행해 줘");
        await log.locator("pre").getByText("touch made-by-claude").waitFor();
        await shot("claude-ask");
        assert.equal(existsSync(join(root,"made-by-claude")),false);
        await log.getByRole("button",{name:"허락"}).click();
        await log.getByText("결과를 받았습니다. (Bash completed").waitFor();
        assert.ok(existsSync(join(root,"made-by-claude")));
        rmSync(join(root,"made-by-claude"));
        await say("명령 또 실행해 줘");
        await log.getByRole("button",{name:"거절"}).click();
        await until(() => seen.some(s => s.results.some(r => r.includes("declined this in CCC"))),"refusal");
        assert.equal(existsSync(join(root,"made-by-claude")),false);
        console.log("PASS a command runs once it is allowed, and does not when it is refused");

        await say("하나 골라 줘");
        await log.getByRole("button",{name:/운영 서버/}).click();
        await shot("claude-choice");
        await log.getByRole("button",{name:"답하기",exact:true}).click();
        await log.getByText('="운영 서버"').waitFor();
        console.log("PASS a question with choices is answered");

        await say("하나 더 골라 줘");
        await log.locator(".talk-choice").waitFor();
        await page.getByRole("button",{name:"터미널로 보기"}).click();
        await page.getByRole("button",{name:"여기서 입력하기"}).click().catch(() => undefined);
        await page.waitForTimeout(700);
        await page.locator(".term-screen:not([hidden])").click();
        await page.keyboard.press("Enter");
        await page.getByRole("button",{name:"대화로 보기"}).click();
        await log.getByText('="시험 서버"').waitFor();
        await until(async () => !await log.locator(".talk-choice").count(),"the question goes away");
        console.log("PASS a question answered in the terminal goes away in the conversation");

        await page.locator(".term input[type=file]").setInputFiles([{name:"화면 그림.png",mimeType:"image/png",buffer:picture(300,160)}]);
        await until(async () => await page.locator(".talk-files .talk-file").count() && !await page.locator(".talk-files").getByText("전달하는 중").count(),"upload");
        await say("이 그림 봐 줘");
        await log.getByText("결과를 받았습니다. image").waitFor();
        await shot("claude-picture");
        console.log("PASS Claude reads an attached picture without asking");

        const other = await open(), there = other.getByRole("log",{name:"대화"});
        await there.getByText("답: 안녕").waitFor();
        await other.locator(".term").getByLabel("세션에 할 말").fill("오래 걸리는 일");
        await other.locator(".term").getByLabel("세션에 할 말").press("Enter");
        await log.getByText("오래 걸리는 일").waitFor();
        await say("그다음 일");
        await there.getByText("그다음 일").waitFor();
        assert.equal(await there.getByText("오래 걸리는 일").count(),1);
        await shot("claude-two");
        const port = new URL(server.url).port;
        await server.end("SIGTERM");
        server = await serve();
        console.log("restarted, same address: " + (new URL(server.url).port === port));
        await page.goto(server.url + "#p/" + project + "/" + id);
        await log.getByText("답: 그다음 일").waitFor({timeout:25000});
        assert.equal(await log.locator(".talk-bubble").getByText("그다음 일",{exact:true}).count(),1,"a waiting message is entered once after a restart");
        assert.equal(seen.filter(s => s.text === "그다음 일").length,1);
        await shot("claude-restart");
        console.log("PASS two windows show the same, and a waiting message survives a restart of the server");

        writeFileSync(join(home,".claude/settings.json"),JSON.stringify({disableAllHooks:true}));
        const blocked = await start();
        await page.goto(server.url + "#p/" + project + "/" + blocked.id);
        await page.locator(".term-screen:not([hidden])").waitFor();
        await page.waitForTimeout(4000);
        assert.equal(await field.isVisible(),false);
        assert.ok(await page.locator(".stage").isVisible());
        await shot("claude-blocked");
        console.log("PASS where plugins are switched off the session stays a usable terminal");
    } catch (error) { await browser.contexts()[0]?.pages()[0]?.screenshot({path:join(process.argv[2] ?? home,"failed.png")}); console.log(JSON.stringify(seen.slice(-3))); throw error; }
    finally { await browser.close(); }
}).finally(() => stand.close());
