// The main agent offers an automation the third time the user asks for the same work, and makes it after one press.
// Real server, page and terminal owner, in a temporary HOME. The Claude CLI is a stand-in; the two earlier requests are written into the conversation.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/assistant-repeat.mjs [screenshot folder]
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { sandbox, until } from "./messages-support.mjs";

const standIn = `
const fs=require("node:fs"),{execFile}=require("node:child_process"),{randomUUID}=require("node:crypto"),args=process.argv.slice(2);
const {CCC_AGENT_URL:url,CCC_AGENT_KEY:key,HOME}=process.env,isMain=args.includes("--tools="),settings=JSON.parse(args[args.indexOf("--settings")+1]);
const post=(path,body)=>fetch(url+path,{method:"POST",headers:{Authorization:"Bearer "+key,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},body:JSON.stringify(body)});
async function call(tool,input){fs.appendFileSync(HOME+"/calls",tool+"\\n");const r=(await (await post("/mcp",{jsonrpc:"2.0",id:1,method:"tools/call",params:{name:tool,arguments:input}})).json()).result;if(r.isError)throw new Error(tool+" "+r.content[0].text);return JSON.parse(r.content[0].text)}
const hook=prompt=>Promise.all(settings.hooks.UserPromptSubmit.flatMap(h=>h.hooks).map(h=>new Promise(done=>{const c=execFile("/bin/sh",["-c",h.command],()=>done());c.stdin.end(JSON.stringify({hook_event_name:"UserPromptSubmit",prompt}))})));
process.stdin.setRawMode(true);process.stdin.resume();process.stdout.write("<<ready>>\\r\\n");
async function answer(text){
 if(text.startsWith("You offered")){const wish=JSON.parse(/What I want: (".*")/.exec(text)[1]),project=/Project (\\S+)\\./.exec(text)[1];
  await call("automation_show",{});
  await call("automation_save",{words:wish,name:"의존성 점검",project,definition:{trigger:{type:"schedule",settings:{zone:"Asia/Seoul",time:wish.includes("10시")?"10:00":"09:00",days:[1],missed:"once"}},limit:1,steps:[{id:"job",type:"session.delegate",title:"의존성 점검",input:{runtime:"claude",environment:"local",prompt:"의존성을 점검해 줘"}}]}});
  return "월요일마다 의존성을 점검하고 결과를 알려 드리겠습니다."}
 const {projects}=await call("list_projects",{}),project=projects[0].id,{earlier=[],sessions}=await call("list_sessions",{project});
 const word=text.split(" ")[0],same=[...earlier.filter(e=>e.asked.startsWith(word)).map(e=>e.session),...sessions.filter(s=>s.title.startsWith(word)).map(s=>s.id)];
 const {repeated}=await call("start_session",{project,title:word+" 점검",task:"Check it.",request_id:randomUUID(),...(same.length?{same_as:same}:{})});
 if(repeated){await call("automation_show",{});await call("offer_automation",{repeated:repeated.id,request:"매주 월요일 아침 9시에 app의 의존성을 점검하고 결과를 알려 줘."})}
 return "세션을 열어 맡겼습니다. 끝나면 알려 드리겠습니다."}
(async()=>{for(;;){let order={op:"none"};try{order=await (await post("/link/next",{busy:false})).json()}catch{await new Promise(r=>setTimeout(r,200))}
  if(order.op!=="prompt"||!isMain)continue;
  await hook(order.text);await post("/link/entered",{ids:order.ids});
  const text=await answer(order.text).catch(e=>{fs.appendFileSync(HOME+"/problems",e.stack+"\\n");return "error "+e.message});
  await post("/link/ended",{answer:text,reason:"answer"})}})();
`;
const {chromium} = createRequire(import.meta.url)(process.env.PW ?? "playwright-core");
await sandbox(async ({serve,home}) => {
    let server = await serve();
    const project = (await server.api("projectList")).projects[0].id;
    await server.api("environmentChoose",{project,choice:{environment:"local",profile:"default"}});
    await server.end("SIGTERM");
    const claude = join(home,"bin/claude"), folder = join(home,".ccc/server/assistant"), day = 86400000;
    writeFileSync(claude,"#!" + process.execPath + "\n" + standIn); chmodSync(claude,0o755);
    mkdirSync(folder,{recursive:true});
    const lines = [14,7].flatMap((ago,i) => {
        const user = randomUUID(), session = randomUUID(), at = Date.now() - ago * day, text = ["의존성 점검해 줘","의존성 오래된 거 있는지 봐 줘"][i];
        return [{id:user,at,kind:"user",text,reach:"read"},{id:"work:" + randomUUID(),at:at + 1,kind:"work",what:"started",text:"의존성 점검",project,session,request:user},
            {id:randomUUID(),at:at + 2,kind:"answer",text:"맡겼습니다."}];
    });
    writeFileSync(join(folder,"conversation.jsonl"),lines.map(l => JSON.stringify(l) + "\n").join(""),{mode:0o600});
    server = await serve();
    const browser = await chromium.launch({executablePath:process.env.BIN,headless:true});
    try {
        const page = await browser.newPage({viewport:{width:1360,height:900},deviceScaleFactor:Number(process.env.SCALE ?? 1)}), errors = [];
        page.setDefaultTimeout(15000);
        page.on("pageerror",e => errors.push(e.message));
        const shot = async name => { if (process.argv[2]) await page.screenshot({path:join(process.argv[2],name + ".png")}); };
        const part = page.locator("[data-part=assistant]"), field = part.getByLabel("메인 에이전트에게 부탁하기"), log = part.getByRole("log"), box = page.locator("dialog[open]");
        const ask = async text => { await field.fill(text); await field.press("Enter"); }, calls = () => readFileSync(join(home,"calls"),"utf8").split("\n");
        const rules = async () => (await server.api("automationList")).rules;
        // With automations 홈 is made of tiles, and the conversation opens from the field.
        const goHome = async () => {
            await page.goto(server.url + "#v/home");
            await field.waitFor();
            if (await part.locator("[data-aside]").count()) await part.getByRole("button",{name:"메인 에이전트와 나눈 대화"}).click();
        };
        await goHome();
        await log.getByText("의존성 점검해 줘").waitFor();
        await ask("의존성 점검 부탁해");
        await box.getByRole("button",{name:"시작"}).click();
        const offer = log.locator("[data-offer]");
        await offer.getByText("비슷한 일을 3번 부탁하셨습니다.",{exact:false}).waitFor();
        await log.getByText("세션을 열어 맡겼습니다.",{exact:false}).waitFor();
        await offer.locator("summary").click();
        assert.deepEqual((await offer.locator("li").allTextContents()).map(t => /의존성.*/.exec(t)[0]),["의존성 점검해 줘","의존성 오래된 거 있는지 봐 줘","의존성 점검 부탁해"]);
        assert.equal((await server.api("inboxList")).notices.filter(n => n.feature === "assistant").length,0,"an offer is no notice");
        assert.equal((await rules()).length,0,"nothing is made before the user says so");
        await shot("repeat-offer");
        console.log("PASS the third request brings one offer with the earlier ones, after the answer about the work that was asked for");

        await offer.getByRole("button",{name:"고치기"}).click();
        await offer.getByLabel("자동으로 할 일").fill("매주 월요일 아침 10시에 app의 의존성을 점검하고 결과를 알려 줘.");
        await shot("repeat-edit");
        await offer.getByRole("button",{name:"자동화로 만들기"}).click();
        await box.getByRole("button",{name:"허용하고 계속"}).click();
        const made = log.locator("[data-automation]");
        await made.getByText("자동화 켜짐",{exact:false}).waitFor();
        await log.getByText("월요일마다 의존성을 점검하고",{exact:false}).waitFor();
        const [rule] = await rules();
        assert.deepEqual([rule.name,rule.enabled],["의존성 점검",true]);
        await shot("repeat-made");
        await server.api("automationEnable",{rule:rule.id,enabled:false});
        await made.getByText("자동화 꺼짐",{exact:false}).waitFor();
        await made.click();
        await page.getByText("매주 월요일 10:00",{exact:false}).first().waitFor();
        await page.getByRole("button",{name:"삭제",exact:true}).first().waitFor();
        console.log("PASS one press makes the automation with the words of the user, on, and with the way back");

        await goHome();
        await ask("의존성 점검 한 번 더");
        await until(() => calls().filter(c => c === "start_session").length === 2,"the work is given away again");
        await until(async () => (await server.api("assistantRead")).status.state === "idle","the turn ends");
        assert.equal(calls().filter(c => c === "offer_automation").length,1,"it is offered once");
        for (const width of [430,1360]) {
            await page.setViewportSize({width,height:900});
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),width + " does not scroll sideways");
        }
        console.log("PASS the same work is never offered again");
        assert.equal(existsSync(join(home,"problems")),false,existsSync(join(home,"problems")) ? readFileSync(join(home,"problems"),"utf8") : "");
        assert.deepEqual(errors,[]);
    } catch (error) { if (process.env.DEBUG && process.argv[2]) for (const p of browser.contexts().flatMap(c => c.pages())) await p.screenshot({path:join(process.argv[2],"dbg.png")});
        if (process.env.DEBUG) console.log(existsSync(join(home,"problems")) && readFileSync(join(home,"problems"),"utf8"),JSON.stringify(await server.api("assistantRead").catch(String)).slice(-2500)); throw error; }
    finally { await browser.close(); }
});
