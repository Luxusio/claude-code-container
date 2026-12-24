// 홈 with everything on it at once: the conversation, work that goes on, a list of issues and automations. Says once what belongs together
// and keeps to its lines. With a folder it leaves the pictures that show the page to people.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/home-look.mjs [screenshot folder]
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { jira } from "./integration-standins.mjs";
import { sandbox, until } from "./messages-support.mjs";

/** Sessions take the next piece of work of this list. */
const pieces = [
    {title:"결제 실패 시 재시도 추가",steps:["실패 원인 나누기","재시도 규칙 만들기","주문 상태 맞추기","테스트 작성","문서 고치기"],done:3},
    {title:"로그인 오류 고치기",steps:["원인 찾기","고치기","테스트 작성"],done:3,result:"테스트 48개 통과",evidence:["npm test: 48 passed"]},
    {title:"장바구니 수량이 두 번 더해지는 문제",steps:["다시 일어나게 하기","고치기","테스트 작성","화면 확인"],done:1},
];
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
 if(text.startsWith("CCC reports")){await call("ask_user",{question:"결제 재시도를 몇 번까지 할까요?",choices:["3번","5번"]});return "**로그인 오류를 고쳤습니다.** 세션이 만료되면 다시 로그인 화면으로 보냅니다. 테스트 48개가 통과했고, 변경은 이 컴퓨터에만 커밋했습니다."}
 const {projects}=await call("list_projects",{});
 for(const title of ["결제 실패 시 재시도 추가","로그인 오류 고치기"]){await call("start_session",{project:projects[0].id,title,task:title,request_id:randomUUID()});await pause(1500)}
 return "두 가지로 나눠서 시작했습니다. 끝나거나 정할 것이 생기면 알려 드리겠습니다.";
}
async function work(){const pieces=JSON.parse(fs.readFileSync(HOME+"/pieces")),n=fs.readFileSync(HOME+"/started","utf8").split("\\n").filter(l=>l&&!JSON.parse(l).isMain).length;
 const {title,steps,done,result,evidence}=pieces[n-1],{id,revision}=await call("task_add",{title,steps});
 await pause(result?4000:300);
 await call("task_update",{id,revision,finished_steps:steps.slice(0,done).map((_,i)=>"s"+(i+1)),...(result?{state:"done",result,evidence}:{})})}
(async()=>{if(!isMain){await hook();await work().catch(e=>fs.appendFileSync(HOME+"/problems",e.stack+"\\n"))}
 for(;;){let order={op:"none"};try{order=await (await post("/link/next",{busy})).json()}catch{await pause(200)}
  if(order.op==="stop")stopped=true;
  if(order.op!=="prompt")continue;
  busy=true;stopped=false;
  void(async()=>{await post("/link/entered",{ids:order.ids});await pause(isMain?250:0);const text=await answer(order.text).catch(e=>"error "+e.message);busy=false;await post("/link/ended",{answer:text,reason:stopped?"aborted":"answer"})})();
 }})();
`;
const {chromium} = createRequire(import.meta.url)(process.env.PW ?? "playwright-core");
await sandbox(async ({serve,home,root,env}) => {
    const git = (...args) => execFileSync("git",args,{cwd:root,encoding:"utf8",env:{...env,GIT_AUTHOR_NAME:"T",GIT_AUTHOR_EMAIL:"t@example.invalid",GIT_COMMITTER_NAME:"T",GIT_COMMITTER_EMAIL:"t@example.invalid"}});
    git("init","-q","-b","main"); writeFileSync(join(root,"a.txt"),"a\n"); git("add","."); git("commit","-qm","first");
    const claude = join(home,"bin/claude");
    writeFileSync(claude,"#!" + process.execPath + "\n" + standIn); chmodSync(claude,0o755);
    writeFileSync(join(home,"pieces"),JSON.stringify(pieces));
    const token = "tok-look", tracker = await jira(token,[{key:"SHOP-142",title:"장바구니 수량이 두 번 더해지는 문제"},{key:"SHOP-138",title:"주문 내역에서 영수증 내려받기"},{key:"SHOP-131",title:"검색 결과가 느리게 열리는 문제 개선"}]);
    const server = await serve(), {id:project} = (await server.api("projectList")).projects[0];
    await server.api("projectRename",{project,name:"shop-api"});
    await server.api("environmentChoose",{project,choice:{environment:"local",profile:"default"}});
    const {id} = await server.api("integrationConnectionSave",{kind:"jira-server",name:"회사 Jira",baseUrl:tracker.url});
    await server.api("integrationTokenSet",{id,token,baseUrl:tracker.url});
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const rule = await server.api("automationCreate",{requestId:randomUUID(),name:"아침 이슈 정리",project,draft:{trigger:{type:"schedule",settings:{time:"08:30",days:[1,2,3,4,5],zone,missed:"skip"}},limit:1,steps:[{id:"note",type:"transform",input:{text:"x"}}]}});
    await server.api("automationActivate",{rule:rule.id,revision:rule.revision});
    const browser = await chromium.launch({executablePath:process.env.BIN,headless:true});
    try {
        const page = await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:Number(process.env.SCALE ?? 1),colorScheme:process.env.THEME ?? "light"}), errors = [];
        page.setDefaultTimeout(20000);
        page.on("pageerror",e => errors.push(e.message));
        const shot = async name => { if (process.argv[2]) await page.screenshot({path:join(process.argv[2],name + ".png")}); };
        const part = id => page.locator(`[data-part=${id}]`), box = page.locator("dialog[open]"), log = part("assistant").getByRole("log");
        await page.goto(server.url + "#v/home");
        await page.waitForTimeout(500);
        await shot("home-empty");
        await part("issues").getByRole("button",{name:"목록 만들기"}).click();
        await box.getByRole("button",{name:"만들기"}).click();
        // Its button starts an automation, so the project is asked about once.
        await page.getByRole("button",{name:"허용하고 계속"}).click();
        await page.locator('[data-key="SHOP-142:start"]').waitFor();
        await shot("home-first");
        await part("assistant").getByLabel("메인 에이전트에게 부탁하기").fill("결제 실패하면 다시 시도하게 해 주고, 로그인 오류도 같이 봐 줘");
        await part("assistant").getByRole("button",{name:"보내기"}).click();
        await box.getByRole("button",{name:"시작"}).click();
        await log.getByText("두 가지로 나눠서").waitFor();
        await log.locator("[data-question]").waitFor();
        await shot("home-talk");
        await part("assistant").getByRole("button",{name:"돌아가기"}).click();
        await page.locator('[data-key="SHOP-142:start"]').click();
        const jobs = part("work").locator(".home-job");
        await page.locator('[data-issue="SHOP-142"]').getByText("1/4 단계").waitFor();
        assert.equal(await jobs.filter({hasText:"장바구니 수량이"}).count(),0,"the list of issues shows it");
        await page.waitForTimeout(500);
        await page.mouse.move(700,5);
        await shot("home-all");
        const seen = async text => page.locator("main").getByText(text,{exact:true}).filter({visible:true}).count();
        assert.equal(await seen("결제 재시도를 몇 번까지 할까요?"),1,"a question is asked in one place");
        assert.equal(await jobs.filter({hasText:"결제 실패 시 재시도 추가"}).count(),1);
        assert.equal(await part("work").getByText("app 이슈 개발").count(),0,"a session, its task and its automation are one piece of work");
        assert.equal(await part("plan").getByText("이슈 개발").count(),0,"what only a list of issues can start is not offered here");
        const board = await page.evaluate(() => {
            const write = document.querySelector(".talk-write").getBoundingClientRect(), all = [...document.querySelectorAll(".tile")].map(t => t.getBoundingClientRect());
            return {left:Math.round(write.left - Math.min(...all.map(r => r.left))),right:Math.round(write.right - Math.max(...all.map(r => r.right))),
                over:all.some((a,i) => all.some((b,k) => k > i && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)),
                heights:[...new Set(all.map(r => Math.round(r.height)))].sort((a,b) => a - b),wide:document.documentElement.scrollWidth > innerWidth};
        });
        assert.deepEqual(board,{left:0,right:0,over:false,heights:[196,412],wide:false});
        await page.emulateMedia({colorScheme:"dark"});
        await page.waitForTimeout(600);
        await shot("home-dark");
        await page.emulateMedia({colorScheme:"light"});
        await page.waitForTimeout(600);
        await page.setViewportSize({width:900,height:900});
        await page.waitForTimeout(400);
        await shot("home-middle");
        await page.setViewportSize({width:390,height:844});
        await page.waitForTimeout(400);
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await shot("home-narrow");
        assert.deepEqual(errors,[]);
        console.log("PASS 홈 says everything once and keeps to its lines");
    } catch (error) {
        if (process.env.DEBUG) {
            console.log(server.text?.().slice(-1500));
            if (existsSync(join(home,"problems"))) console.log(readFileSync(join(home,"problems"),"utf8"));
            for (const page of browser.contexts().flatMap(c => c.pages())) await page.screenshot({path:join(process.argv[2] ?? "/tmp","failed.png")});
        }
        throw error;
    } finally { await browser.close(); await tracker.close?.(); }
});
