// The conversation with the main agent on 홈: a request becomes a session, its end is told unasked, and everything is there after a restart.
// Real server, page and terminal owner. The Claude CLI is a stand-in that also does what scripts/claude-link does.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/assistant-page.mjs [screenshot folder]
import { strict as assert } from "node:assert";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { sandbox, until } from "./messages-support.mjs";

/** The main agent answers by the words of the prompt. A session works until HOME/go exists. */
const standIn = `
const fs=require("node:fs"),{execFile}=require("node:child_process"),{randomUUID}=require("node:crypto"),args=process.argv.slice(2);
const {CCC_AGENT_URL:url,CCC_AGENT_KEY:key,HOME}=process.env,isMain=args.includes("--tools="),settings=JSON.parse(args[args.indexOf("--settings")+1]);
const post=(path,body)=>fetch(url+path,{method:"POST",headers:{Authorization:"Bearer "+key,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},body:JSON.stringify(body)});
async function call(tool,input){const r=(await (await post("/mcp",{jsonrpc:"2.0",id:1,method:"tools/call",params:{name:tool,arguments:input}})).json()).result;if(r.isError)throw new Error(r.content[0].text);return JSON.parse(r.content[0].text)}
const pause=ms=>new Promise(r=>setTimeout(r,ms)),hook=()=>new Promise(done=>{const c=execFile("/bin/sh",["-c",settings.hooks.UserPromptSubmit[0].hooks[0].command],()=>done());c.stdin.end("")});
fs.appendFileSync(HOME+"/started",JSON.stringify({isMain,args})+"\\n");
process.stdin.setRawMode(true);process.stdin.resume();process.stdout.write("<<ready>>\\r\\n");
let last,busy=false,stopped=false;
async function answer(text){
 if(text.startsWith("CCC reports"))return "**끝났습니다.** 시험 12개가 모두 통과했습니다.\\n\\n- 고친 파일: \`cart.ts\`\\n- 자세한 내용: https://example.org/report";
 if(text.includes("실패하는 시험")){const {projects}=await call("list_projects",{});last={project:projects[0].id};await pause(300);
  last.session=(await call("start_session",{project:last.project,title:"장바구니 시험 고치기",task:"Fix the failing test.",request_id:randomUUID()})).session;return "\`"+projects[0].name+"\`에서 세션을 열어 맡겼습니다. 끝나면 알려 드리겠습니다."}
 if(text.startsWith("배포")){await call("ask_user",{question:"어디에 배포할까요?",choices:["시험 서버","운영 서버"]});return "두 곳 모두 준비되어 있습니다."}
 if(text.includes("My decision"))return "알겠습니다. "+text.split("My decision: ")[1]+"로 진행합니다.";
 if(text.includes("오래"))while(!stopped)await pause(50);
 if(text.includes("죽어"))process.exit(1);
 return stopped?"":"<b>답</b> "+text;
}
async function work(){const task=await call("task_add",{title:"장바구니 시험 고치기",steps:["원인 찾기","고치기"]});
 let {id,revision}=task;({revision}=await call("task_update",{id,revision,finished_steps:["s1"]}));
 while(!fs.existsSync(HOME+"/go"))await pause(50);
 await call("task_update",{id,revision,finished_steps:["s2"],state:"done",result:"시험 12개 통과",evidence:["npm test: 12 passed"]})}
(async()=>{if(!isMain){await hook();await work().catch(e=>fs.appendFileSync(HOME+"/problems",e.stack+"\\n"))}
 for(;;){let order={op:"none"};try{order=await (await post("/link/next",{busy})).json()}catch{await pause(200)}
  if(order.op==="stop")stopped=true;
  if(order.op!=="prompt")continue;
  busy=true;stopped=false;
  void(async()=>{await post("/link/entered",{ids:order.ids});await pause(isMain?250:0);const text=await answer(order.text).catch(e=>"error "+e.message);busy=false;await post("/link/ended",{answer:text,reason:stopped?"aborted":"answer"})})();
 }})();
`;
const {chromium} = createRequire(import.meta.url)(process.env.PW ?? "playwright-core");
await sandbox(async ({serve,home,stored}) => {
    let server = await serve();
    const project = (await server.api("projectList")).projects[0].id;
    await server.api("environmentChoose",{project,choice:{environment:"local",profile:"default"}});
    const browser = await chromium.launch({executablePath:process.env.BIN,headless:true}), claude = join(home,"bin/claude");
    try {
        const page = await browser.newPage({viewport:{width:1360,height:900},deviceScaleFactor:Number(process.env.SCALE ?? 1)}), errors = [];
        page.setDefaultTimeout(15000);
        page.on("pageerror",e => errors.push(e.message));
        page.on("dialog",d => void d.accept());
        const shot = async name => { if (process.argv[2]) await page.screenshot({path:join(process.argv[2],name + ".png")}); };
        const part = page.locator("[data-part=assistant]"), field = part.getByLabel("메인 에이전트에게 부탁하기"), log = part.getByRole("log"), box = page.locator("dialog[open]");
        const said = text => log.locator(".talk-answer").filter({hasText:text});
        const ask = async text => { await field.fill(text); await field.press("Enter"); };
        const read = () => server.api("assistantRead");
        // With automations 홈 is made of tiles, and the conversation opens from the field.
        const goHome = async () => {
            await page.goto(server.url + "#v/home");
            await field.waitFor();
            if (await part.locator("[data-aside]").count()) await part.getByRole("button",{name:"메인 에이전트와 나눈 대화"}).click();
        };
        await goHome();
        await part.getByText("할 일을 말하면").waitFor();
        await shot("assistant-empty");
        await part.getByRole("button",{name:"지금 어떤 일이 진행 중이야?"}).click();
        assert.equal(await field.inputValue(),"지금 어떤 일이 진행 중이야?","an example is only written down");
        await field.fill("실패하는 시험 고쳐 줘");
        await field.dispatchEvent("keydown",{key:"Enter",isComposing:true});
        assert.equal(await box.count(),0,"Enter ends a composition and sends nothing");
        await field.press("Enter");
        await box.getByText("사용량을 씁니다").waitFor();
        await shot("assistant-consent");
        await box.getByRole("button",{name:"취소"}).click();
        assert.equal(await field.inputValue(),"실패하는 시험 고쳐 줘");
        assert.equal((await read()).entries.length,0);
        assert.equal(existsSync(join(home,"started")),false);
        console.log("PASS nothing starts and nothing is lost before the user agrees");

        await page.route("**/api",route => route.request().postData()?.includes("assistantSay") ? route.abort() : route.continue());
        writeFileSync(claude,"#!" + process.execPath + "\n" + standIn); chmodSync(claude,0o755);
        await field.press("Enter");
        await box.getByRole("button",{name:"시작"}).click();
        await log.getByRole("button",{name:"다시 보내기"}).waitFor();
        await page.unroute("**/api");
        await log.getByRole("button",{name:"다시 보내기"}).click();
        await said("세션을 열어 맡겼습니다").waitFor();
        assert.equal((await read()).entries.filter(e => e.kind === "user").length,1,"sent twice, it is one message");
        const row = log.locator("[data-work]");
        await row.getByText("진행 중 · 1/2 단계").waitFor();
        await part.getByText("세션 1개가 일하는 중").waitFor();
        await shot("assistant-working");
        console.log("PASS a request that was not sent is sent again once, and the session that got the work shows its steps");

        const side = page.locator("aside");
        assert.equal(await side.getByText("메인 에이전트").count(),0,"its own project and terminal are not in the list of the user");
        assert.equal(await side.getByText("장바구니 시험 고치기").count(),1);
        writeFileSync(join(home,"go"),"");
        await said("끝났습니다.").waitFor();
        await log.locator("[data-report]").getByText("작업을 마쳤습니다 · 시험 12개 통과").waitFor();
        await row.waitFor({state:"detached"}); // its report says the same and more
        assert.equal(await said("끝났습니다.").locator("a").getAttribute("href"),"https://example.org/report");
        await shot("assistant-done");
        console.log("PASS the main agent tells the end of the work without being asked");

        await ask("배포해 줘");
        const question = log.locator("[data-question]");
        await question.getByRole("button",{name:"운영 서버"}).waitFor();
        assert.equal(await page.locator("[data-part=notices]").getByText("메인 에이전트가 묻습니다").count(),0,"the page asks it once");
        assert.equal((await server.api("inboxList")).notices.filter(n => n.feature === "assistant" && n.attention).length,1);
        await part.getByText("결정을 기다립니다").waitFor();
        await shot("assistant-question");
        await question.getByRole("button",{name:"시험 서버"}).click();
        await log.getByText("내 결정: 시험 서버").waitFor();
        await said("시험 서버로 진행합니다").waitFor();
        assert.equal((await server.api("inboxList")).notices.filter(n => n.feature === "assistant" && n.attention).length,0);
        console.log("PASS one decision answers the question here and in the inbox");

        await ask("오래 걸리는 일");
        await part.getByRole("button",{name:"멈추기"}).click();
        await log.getByText("멈췄습니다.").waitFor();
        await part.getByRole("button",{name:"멈추기"}).waitFor({state:"hidden"});
        await ask("<img src=x onerror=alert(1)>");
        await said("<b>답</b> <img src=x onerror=alert(1)>").waitFor();
        assert.equal(await log.locator("img, b").count(),0,"text never becomes a part of the page");
        console.log("PASS it can be stopped, and what it writes is only text");

        await until(async () => { const {seen,entries} = await read(); return seen === entries.at(-1).id; },"the user saw everything");
        await page.goto("about:blank");
        for (let i = 0; i < 50; i++) await server.api("assistantSay",{id:crypto.randomUUID(),text:"질문 " + i});
        await until(async () => (await read()).entries.at(-1).text === "<b>답</b> 질문 49","all answers",60000);
        await server.end("SIGTERM");
        server = await serve();
        await goHome();
        await said("질문 49").waitFor();
        assert.equal(await log.getByText("실패하는 시험 고쳐 줘").count(),0);
        for (let i = 0; i < 6 && !await log.getByText("실패하는 시험 고쳐 줘").count(); i++) {
            await log.evaluate(e => { e.scrollTop = 0; });
            await page.waitForTimeout(400);
        }
        await log.getByText("실패하는 시험 고쳐 줘").waitFor();
        await log.getByText("여기부터 새 소식").waitFor();
        await shot("assistant-older");
        await part.getByRole("button",{name:"대화에서 찾기"}).click();
        await part.getByRole("searchbox").fill("장바구니");
        await log.locator(".talk-result [data-work]").waitFor();
        await shot("assistant-search");
        await part.getByRole("searchbox").press("Escape");
        await log.locator(".talk-result").first().waitFor({state:"detached"});
        console.log("PASS after a restart the whole conversation can be read and searched, with a mark where the news begins");

        await ask("죽어");
        await log.getByText("Claude가 답하지 못했습니다").waitFor();
        assert.equal(await log.getByRole("button",{name:"다시 시도"}).count(),1);
        await ask("다시 있어?");
        await said("다시 있어?").waitFor();
        assert.equal((await read()).entries.filter(e => e.text === "죽어").length,1);
        assert.equal(await log.getByRole("button",{name:"다시 시도"}).count(),0,"only the end of the conversation offers something");
        console.log("PASS the end of the CLI is told, and another one goes on with the next message");

        assert.equal(await side.getByText("메인 에이전트").count(),0);
        assert.equal(await page.locator(":is(.home-part,.tile):not([data-part=assistant])").getByText("메인 에이전트").count(),0,"neither its session nor its end is listed as work of the user");
        await part.getByRole("button",{name:"터미널에서 보기"}).click();
        await page.locator(".xterm:visible").first().waitFor();
        await shot("assistant-terminal");
        for (const [width,name] of [[1360,"wide"],[430,"narrow"]]) {
            await page.setViewportSize({width,height:900});
            await goHome();
            await said("다시 있어?").waitFor();
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),name + " does not scroll sideways");
            await shot("assistant-" + name);
        }
        console.log("PASS its terminal can be opened, and the conversation fits a narrow window");
        const starts = readFileSync(join(home,"started"),"utf8").trim().split("\n").map(l => JSON.parse(l)).filter(s => s.isMain);
        assert.ok(starts.every(s => !s.args.includes("-p") && s.args.includes("--strict-mcp-config")));
        assert.ok(stored("질문 49").every(f => /conversation\.jsonl$|\/pty\//.test(f)),stored("질문 49").join());
        assert.deepEqual(errors,[]);
    } catch (error) { if (process.env.DEBUG) console.log(server.text().slice(-3000),existsSync(join(home,"problems")) && readFileSync(join(home,"problems"),"utf8"),JSON.stringify(await server.api("assistantRead").catch(String)).slice(-2500)); throw error; }
    finally { await browser.close(); }
});
