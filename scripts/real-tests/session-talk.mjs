// A session as a conversation: it opens as one, takes messages, pictures and files, and shows the same session in its terminal.
// Real server, page and terminal owner. The Claude CLI is a stand-in that writes its conversation file and does what scripts/claude-link does.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/session-talk.mjs [screenshot folder]
import { strict as assert } from "node:assert";
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { sandbox, until } from "./messages-support.mjs";

const standIn = `
const fs=require("node:fs"),path=require("node:path"),{execFile}=require("node:child_process"),{randomUUID}=require("node:crypto"),args=process.argv.slice(2);
const {CCC_AGENT_URL:url,CCC_AGENT_KEY:key,HOME}=process.env,settings=JSON.parse(args[args.indexOf("--settings")+1]),id=randomUUID();
const post=(p,body)=>fetch(url+p,{method:"POST",headers:{Authorization:"Bearer "+key},body:JSON.stringify(body)}),pause=ms=>new Promise(r=>setTimeout(r,ms));
const hook=command=>new Promise(done=>{const c=execFile("/bin/sh",["-c",command],()=>done());c.stdin.on("error",()=>{});c.stdin.end(JSON.stringify({session_id:id,hook_event_name:"UserPromptSubmit"}))});
const file=path.join(HOME,".claude/projects/some-folder",id+".jsonl");fs.mkdirSync(path.dirname(file),{recursive:true});
const line=(type,message,more={})=>fs.appendFileSync(file,JSON.stringify({type,uuid:randomUUID(),timestamp:new Date().toISOString(),sessionId:id,cwd:process.cwd(),message,...more})+"\\n");
fs.appendFileSync(HOME+"/started",JSON.stringify(args)+"\\n");
process.stdin.setRawMode(true);process.stdin.resume();process.stdout.write("Do you trust this folder?\\r\\n");
let busy=false,stopped=false,typed="";
async function turn(text,ids){busy=true;stopped=false;process.stdout.write("> "+text.split("\\n")[0]+"\\r\\n");line("user",{role:"user",content:text});
 for(const g of settings.hooks.UserPromptSubmit)for(const h of g.hooks)await hook(h.command);
 if(ids)await post("/link/entered",{ids});
 const tool=async(name,input,failed)=>{const t="toolu_"+randomUUID();line("assistant",{role:"assistant",content:[{type:"tool_use",id:t,name,input}]});await pause(200);line("user",{role:"user",content:[{type:"tool_result",tool_use_id:t,content:"ok",is_error:!!failed}]})};
 await tool("Read",{file_path:"src/cart.ts"});await tool("Bash",{command:"npm test"},true);await tool("Edit",{file_path:"src/cart.ts"});await tool("Bash",{command:"npm test"});
 if(text.includes("오래"))while(!stopped)await pause(50);
 if(stopped)line("user",{role:"user",content:[{type:"text",text:"[Request interrupted by user]"}]});
 else line("assistant",{role:"assistant",content:[{type:"text",text:"**고쳤습니다.** 쿠폰을 한 번 쓰면 버튼이 꺼집니다.\\n\\n- 고친 파일: \`src/cart.ts\`\\n- 시험 12개 통과"}]});
 process.stdout.write("done\\r\\n");busy=false;await post("/link/ended",{answer:"",reason:"answer"})}
process.stdin.on("data",d=>{typed+=d;if(typed.includes("y")&&!globalThis.on){globalThis.on=1;typed="";void link()}else if(typed.endsWith("\\r")){const t=typed.slice(0,-1);typed="";if(t)void turn(t)}});
async function link(){process.stdout.write("ready\\r\\n");for(;;){let order={op:"none"};try{order=await (await post("/link/next",{busy})).json()}catch{await pause(200)}
 if(order.op==="stop")stopped=true;if(order.op==="prompt")void turn(order.text,order.ids);await pause(20)}}
`;
const {chromium} = createRequire(import.meta.url)(process.env.PW ?? "playwright-core");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC","base64");
await sandbox(async ({serve,home,root}) => {
    const claude = join(home,"bin/claude");
    writeFileSync(claude,"#!" + process.execPath + "\n" + standIn); chmodSync(claude,0o755);
    mkdirSync(join(root,"src"));
    writeFileSync(join(root,"src/cart.ts"),"");
    const server = await serve(), project = (await server.api("projectList")).projects[0].id;
    const {id} = await server.api("sessionStart",{project,environment:"local",runtime:"claude",client:crypto.randomUUID(),cols:100,rows:30,requestId:crypto.randomUUID()});
    const browser = await chromium.launch({executablePath:process.env.BIN,headless:true});
    try {
        const context = await browser.newContext({viewport:{width:1360,height:900},deviceScaleFactor:Number(process.env.SCALE ?? 1)}), page = await context.newPage(), errors = [];
        page.setDefaultTimeout(15000);
        page.on("pageerror",e => errors.push(e.message));
        const shot = async name => { if (process.argv[2]) await page.screenshot({path:join(process.argv[2],name + ".png")}); };
        const field = page.locator(".term").getByLabel("세션에 할 말"), log = page.getByRole("log",{name:"대화"}), rows = page.locator(".stage"), screen = page.locator(".term-screen:not([hidden])");
        await page.goto(server.url + "#p/" + project + "/" + id);
        await rows.getByText("Do you trust this folder?").waitFor();
        assert.equal(await field.isVisible(),false,"what the CLI asks first is on its terminal");
        const take = page.getByRole("button",{name:"여기서 입력하기"});
        await take.click();
        await take.waitFor({state:"hidden"});
        await page.waitForTimeout(500);
        await screen.click();
        await page.keyboard.type("y");
        // A line that is only half typed stays in front of the user.
        await page.keyboard.press("Enter");
        await field.waitFor();
        await page.getByText("아직 나눈 대화가 없습니다").waitFor();
        console.log("PASS a session shows its terminal until its CLI listens, and then the conversation");

        await field.fill("쿠폰을 한 번만 쓰게 해 줘");
        await field.dispatchEvent("keydown",{key:"Enter",isComposing:true});
        assert.equal(await field.inputValue(),"쿠폰을 한 번만 쓰게 해 줘","Enter ends a composition and sends nothing");
        await field.press("Enter");
        await log.getByText("쿠폰을 한 번 쓰면 버튼이 꺼집니다").waitFor();
        assert.equal(await log.locator(".talk-bubble").count(),1,"what was sent stands there once");
        await log.getByText("파일 읽기 · 명령 실행 2 · 파일 고치기 · 실패 1").waitFor();
        await shot("talk-answer");
        console.log("PASS a message begins a turn, and its steps and the answer follow");

        await page.locator(".term input[type=file]").setInputFiles([{name:"결제 화면.png",mimeType:"image/png",buffer:png},{name:"요구 사항.pdf",mimeType:"application/pdf",buffer:Buffer.from("%PDF-1.4 test")}]);
        await page.locator(".talk-files .talk-file").nth(1).waitFor();
        await until(async () => !await page.locator(".talk-files").getByText("전달하는 중").count());
        await shot("talk-files");
        await field.fill("이 화면처럼 오래 걸려도 맞춰 줘");
        await field.press("Enter");
        await log.locator(".talk-picture img").waitFor();
        await log.getByText("요구 사항.pdf").waitFor();
        const prompt = await until(() => {
            const args = readFileSync(join(home,"started"),"utf8");
            return /Read\(\/(\/[^*]+)\/\*\*\)/.exec(args)?.[1];
        });
        // The page shows only the name. Every file has a folder of its own in the one that Claude may read.
        const sent = readdirSync(prompt,{recursive:true,encoding:"utf8"}).find(name => name.endsWith("요구 사항.pdf"));
        assert.ok(sent,"Claude may read what was attached");
        assert.equal(readFileSync(join(prompt,sent),"utf8"),"%PDF-1.4 test");
        console.log("PASS a picture and a file reach the agent and stay in the conversation");

        await field.fill("그리고 문구도 바꿔 줘");
        await field.press("Enter");
        await log.getByText("지금 하는 일이 끝나면 전달합니다").waitFor();
        await shot("talk-waiting");
        await page.getByRole("button",{name:"멈추기"}).click();
        await log.getByText("멈췄습니다").waitFor();
        await until(async () => await log.locator(".talk-answer").count() === 2);
        assert.equal(await log.locator(".talk-bubble").count(),3);
        console.log("PASS a message waits for the turn that runs, and the turn can be stopped");

        await page.reload();
        await log.locator(".talk-picture img").waitFor();
        assert.equal(await log.locator(".talk-bubble").count(),3,"the conversation is there after a reload");
        await page.getByRole("button",{name:"터미널로 보기"}).click();
        await rows.getByText("문구도 바꿔").waitFor();
        await shot("talk-terminal");
        await screen.click();
        await page.keyboard.type("typed in the terminal\r");
        await page.getByRole("button",{name:"대화로 보기"}).click();
        await log.locator(".talk-bubble").getByText("typed in the terminal").waitFor();
        console.log("PASS the terminal shows the same session, and what is typed there is in the conversation");
        await field.fill("");
        await field.pressSequentially("여기 @cart");
        await page.getByRole("option",{name:/cart\.ts/}).waitFor();
        await shot("talk-names");
        await field.press("Enter");
        assert.equal(await field.inputValue(),"여기 @src/cart.ts ","Enter takes the file and sends nothing");
        const give = (type,name) => page.evaluate(({type,name}) => {
            const data = new DataTransfer(), target = document.querySelector(type === "paste" ? ".session-talk textarea" : ".session-talk");
            data.items.add(new File(["x"],name,{type:"text/plain"}));
            target.dispatchEvent(type === "paste" ? new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}) : new DragEvent("drop",{dataTransfer:data,bubbles:true,cancelable:true}));
        },{type,name});
        await give("paste","붙인 파일.txt");
        await give("drop","끌어온 파일.txt");
        await page.locator(".talk-files").getByText("끌어온 파일.txt").waitFor();
        await page.getByRole("button",{name:"붙인 파일.txt 빼기"}).click();
        assert.equal(await page.locator(".talk-files .talk-file").count(),1);
        console.log("PASS files of the project are found by @, and files can be pasted, dropped and taken out again");

        const say = () => server.api("talkSay",{project,session:id,requestId:crypto.randomUUID(),text:"사라지면 안 되는 말"}).then(() => "taken",error => String(error));
        const bubbles = await log.locator(".talk-bubble").count(), draft = await field.inputValue();
        await server.api("sessionClose",{project,id});
        await page.getByText("닫는 중 · 곧 종료됩니다").waitFor();
        // The files it was given stay in sight, too.
        await page.locator(".talk-send[aria-disabled=true][aria-description^='지금은']").waitFor();
        assert.ok(await field.isVisible());
        assert.notEqual(await say(),"taken","a session whose program is about to end takes no message");
        await shot("talk-closing");
        await page.locator(".session-view, .stage, main").getByRole("button",{name:"되살리기"}).first().click();
        await field.waitFor();
        assert.equal(await field.inputValue(),draft,"what was typed is still there");
        assert.equal(await log.locator(".talk-bubble").count(),bubbles);
        assert.equal(await say(),"taken");
        await log.locator(".talk-bubble").getByText("사라지면 안 되는 말").waitFor();
        console.log("PASS a session that is being closed takes no message until the user takes that back, and keeps the draft");
        await page.setViewportSize({width:390,height:800});
        await page.waitForTimeout(500);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await shot("talk-390");
        // The words of a closed window come in while the conversation is followed already. It goes on with them.
        await field.fill("닫기 전에 쓴 말");
        await page.waitForTimeout(700);
        const again = await context.newPage(), late = again.locator(".term").getByLabel("세션에 할 말"), spoken = again.getByRole("log",{name:"대화"});
        again.setDefaultTimeout(15000);
        again.on("pageerror",e => errors.push(e.message));
        await page.close();
        await again.goto(server.url + "#p/" + project + "/" + id);
        await until(async () => await late.isVisible() && await late.inputValue() === "닫기 전에 쓴 말");
        await spoken.getByText("사라지면 안 되는 말").waitFor();
        const answers = () => spoken.locator(".talk-answer").count(), before = await answers();
        await late.press("Enter");
        await spoken.locator(".talk-bubble").getByText("닫기 전에 쓴 말").waitFor();
        await until(async () => await answers() > before);
        console.log("PASS a conversation goes on after the words of a closed window came back");
        // Each failed try makes the next wait longer. After these 15 seconds it would be another 15.
        let away = true;
        await again.route(url => !url.pathname.startsWith("/assets/"),route => away && route.request().method() === "POST" ? route.abort("connectionrefused") : route.fallback());
        await again.waitForFunction(() => document.documentElement.hasAttribute("data-offline"),undefined,{timeout:30000});
        const tell = text => server.api("talkSay",{project,session:id,requestId:crypto.randomUUID(),text});
        // This ends the question that was already on its way. All later ones fail.
        await tell("끊길 때 온 말");
        await again.waitForTimeout(15000);
        await tell("그동안 온 말");
        assert.equal(await spoken.getByText("그동안 온 말").count(),0);
        away = false;
        await spoken.locator(".talk-bubble").getByText("그동안 온 말").waitFor({timeout:8000});
        console.log("PASS a conversation is up to date as soon as the server is back");
        assert.deepEqual(errors,[]);
    } catch (error) { await browser.contexts()[0]?.pages()[0]?.screenshot({path:join(process.argv[2] ?? home,"failed.png")}); throw error; }
    finally { await browser.close(); }
});
