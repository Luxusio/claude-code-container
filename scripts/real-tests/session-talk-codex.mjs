// The conversation of a session with the real Codex CLI. Only the model is a stand-in, so nothing of an account is used.
//   CODEX=<codex> PW=<playwright-core> BIN=<chromium> node scripts/real-tests/session-talk-codex.mjs [screenshot folder]
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { model, seen, settings } from "./fixtures/codex-model.mjs";
import { sandbox, until } from "./messages-support.mjs";

const {chromium} = createRequire(import.meta.url)(process.env.PW ?? "playwright-core"), stand = await model();
await sandbox(async ({serve,home,root,env}) => {
    rmSync(join(home,"bin/codex"),{force:true});
    symlinkSync(process.env.CODEX,join(home,"bin/codex"));
    mkdirSync(join(home,".codex"),{recursive:true});
    writeFileSync(join(home,".codex/config.toml"),settings(stand.port,"/another"));
    execFileSync("git",["init","-q",root]);
    // The installed `codex` is a program of Node.
    env.PATH += ":" + dirname(process.execPath);
    let server = await serve();
    const project = (await server.api("projectList")).projects[0].id;
    const {id} = await server.api("sessionStart",{project,environment:"local",runtime:"codex",client:crypto.randomUUID(),cols:100,rows:30,requestId:crypto.randomUUID()});
    const browser = await chromium.launch({executablePath:process.env.BIN,headless:true});
    try {
        const page = await browser.newPage({viewport:{width:1360,height:900},deviceScaleFactor:Number(process.env.SCALE ?? 1)});
        page.setDefaultTimeout(12000);
        await page.goto(server.url + "#p/" + project + "/" + id);
        const log = page.getByRole("log",{name:"대화"}), field = page.locator(".term").getByLabel("세션에 할 말");
        const shot = async name => { if (process.argv[2]) await page.screenshot({path:join(process.argv[2],name + ".png")}); };
        const say = async text => { await field.fill(text); await field.press("Enter"); };
        // Codex does not know the folder yet, and must not begin before the user trusts it.
        const screen = page.locator(".term-screen:not([hidden])"), take = page.getByRole("button",{name:"여기서 입력하기"});
        await screen.getByText("Trust this folder?").waitFor();
        await shot("codex-trust");
        // The window takes over the input in a moment. A key before that goes nowhere.
        await until(async () => {
            if (await take.isVisible()) await take.click();
            if (!await screen.getByText("Trust this folder?").count()) return true;
            await screen.click();
            await page.keyboard.press("Enter");
            await page.waitForTimeout(700);
            return false;
        },"answer");
        await field.waitFor();
        assert.match(readFileSync(join(home,".codex/config.toml"),"utf8"),/trust_level = "trusted"/);
        console.log("PASS Codex asks whether the user trusts the folder, and the conversation begins after that");
        await field.waitFor();
        await say("안녕");
        await log.getByText("답: 안녕").waitFor();
        assert.equal(await log.locator(".talk-bubble").getByText("안녕",{exact:true}).count(),1);
        console.log("PASS the real CLI takes a message and its answer is in the conversation");

        await say("명령 하나 실행해 줘");
        await log.getByRole("button",{name:"허락"}).waitFor();
        await shot("codex-ask");
        assert.equal(existsSync(join(root,"made-by-codex")),false);
        await log.getByRole("button",{name:"허락"}).click();
        await log.getByText("결과를 받았습니다.").waitFor();
        assert.ok(existsSync(join(root,"made-by-codex")));
        rmSync(join(root,"made-by-codex"));
        const before = seen.length;
        await say("명령 또 실행해 줘");
        await log.getByRole("button",{name:"거절"}).click();
        await until(() => seen.length >= before + 2,"refusal");
        assert.equal(existsSync(join(root,"made-by-codex")),false);
        console.log("PASS a command runs once it is allowed, and does not when it is refused");

        await say("명령 다시 실행해 줘");
        await log.getByRole("button",{name:"허락"}).waitFor();
        await page.getByRole("button",{name:"터미널로 보기"}).click();
        await page.getByRole("button",{name:"여기서 입력하기"}).click().catch(() => undefined);
        await page.waitForTimeout(700);
        await shot("codex-terminal");
        await page.locator(".term-screen:not([hidden])").click();
        await page.keyboard.press("Enter");
        await page.getByRole("button",{name:"대화로 보기"}).click();
        await until(async () => !await log.getByRole("button",{name:"허락"}).count(),"the question goes away");
        await until(() => existsSync(join(root,"made-by-codex")),"allowed in the terminal");
        console.log("PASS a question answered in the terminal goes away in the conversation");

        await page.locator(".term input[type=file]").setInputFiles([{name:"요구 사항.txt",mimeType:"text/plain",buffer:Buffer.from("x")}]);
        await until(async () => await page.locator(".talk-files .talk-file").count() && !await page.locator(".talk-files").getByText("전달하는 중").count(),"upload");
        await say("이 파일 봐 줘");
        await until(() => seen.some(s => s.includes("이 파일 봐 줘") && /attachments\/.*요구 사항\.txt/.test(s)),"attachment");
        console.log("PASS an attached file reaches Codex as a path");

        await until(async () => !await page.getByRole("button",{name:"멈추기"}).isVisible(),"the end of the turn before");
        await say("오래 걸리는 일");
        await until(() => seen.at(-1) === "오래 걸리는 일","the long turn");
        await page.getByRole("button",{name:"멈추기"}).click();
        await until(async () => !await page.getByRole("button",{name:"멈추기"}).isVisible(),"stopped",7000);
        await say("오래 걸리는 다른 일");
        await until(() => seen.some(s => s.includes("다른 일")),"next turn");
        await say("그다음 일");
        // From then on it is with the server. One that never got there is shown with "다시 보내기".
        await log.getByText("지금 하는 일이 끝나면 전달합니다").waitFor();
        await server.end("SIGTERM");
        server = await serve();
        await page.goto(server.url + "#p/" + project + "/" + id);
        await log.getByText("답: 그다음 일").waitFor({timeout:25000});
        assert.equal(await log.locator(".talk-bubble").getByText("그다음 일",{exact:true}).count(),1);
        assert.equal(seen.filter(s => s === "그다음 일").length,1);
        await shot("codex-restart");
        console.log("PASS a turn can be stopped, and a waiting message survives a restart of the server");
    } catch (error) { await browser.contexts()[0]?.pages()[0]?.screenshot({path:join(process.argv[2] ?? home,"failed-codex.png")}); console.log(JSON.stringify(seen.slice(-4)).slice(0,900)); throw error; }
    finally { await browser.close(); }
}).finally(() => stand.close());
