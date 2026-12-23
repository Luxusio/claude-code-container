// An agent sets up an automation from one sentence, in the real page of a built server with a temporary HOME: the project is allowed first,
// the agent uses the real tools, and the rule opens with the way back. The agent is a stand-in that follows the sentence.
// Env: PW (playwright-core), BIN (Chromium), SHOTS (folder for pictures).
const assert = require("node:assert/strict");
const { join } = require("node:path");
const { sandbox } = require("./web-support.cjs");

const agent = `const text=process.argv.at(-1).split("The user wrote:\\n")[1].split("\\n\\n")[0];process.stdout.write("setting up\\r\\n");
const call=async(name,args)=>{const r=await fetch(process.env.CCC_AGENT_URL+"/mcp",{method:"POST",headers:{Authorization:"Bearer "+process.env.CCC_AGENT_KEY,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},
 body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}})}),raw=await r.text(),{result}=JSON.parse(raw.startsWith("{")?raw:raw.split("\\n").find(l=>l.startsWith("data:")).slice(5));
 if(!result||result.isError)throw new Error(name+" "+raw);return result.content[0].text;};
const definition=time=>({trigger:{type:"schedule",settings:{zone:"Asia/Seoul",time,days:[1],missed:"once"}},limit:1,steps:[{id:"job",type:"session.delegate",title:"의존성 점검",input:{runtime:"codex",environment:"local",prompt:"의존성을 점검해 줘"}}]});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 // Like the prompt hook. Without it CCC does not know that the user began this.
 await fetch(process.env.CCC_AGENT_URL+"/activity",{method:"POST",headers:{Authorization:"Bearer "+process.env.CCC_AGENT_KEY},
  body:JSON.stringify({event:"UserPromptSubmit",type:"",prompt:require("node:crypto").createHash("sha256").update(process.argv.at(-1)).digest("hex")})});
 await wait(1500);
 if(text.includes("모르는"))return call("finish_task",{result:"그 서비스는 CCC와 연결되어 있지 않습니다."});
 await call("automation_guide",{});
 const known=JSON.parse(await call("automation_show",{})),old=(known.automations??known.rules??known)[0],time=old?"10:30":"14:00";
 await call("automation_try",{definition:definition(time)});
 await call("automation_save",{words:text,definition:definition(time),...(old?{id:old.id,revision:old.revision}:{name:"의존성 점검"})});
 await call("finish_task",{result:"매주 월요일에 점검합니다."});
})().catch(e=>{process.stdout.write(String(e));require("node:fs").writeFileSync(process.env.HOME+"/agent-error",String(e));});`;

sandbox(async t => {
    t.program("codex",agent);
    const server = await t.serve(t.folder("app")), {browser} = await t.browser();
    const context = await browser.newContext({viewport:{width:1280,height:800}}), page = await t.page(context,server.url);
    const shot = name => process.env.SHOTS ? page.screenshot({path:join(process.env.SHOTS,"setup-" + name + ".png")}) : undefined;
    const main = page.locator(".auto-main"), press = name => main.getByRole("button",{name,exact:true}).click();
    const dialog = page.locator("dialog[open]"), rules = async () => (await server.api("automationList")).rules, ask = main.getByLabel("무엇을 자동으로 할까요?");
    const fits = async what => {
        for (const width of [390,1280]) {
            await page.setViewportSize({width,height:800});
            assert.equal(await main.evaluate(e => [...e.querySelectorAll("*")].filter(x => x.checkVisibility() && x.getBoundingClientRect().right > innerWidth + 1).length),0,what + " at " + width);
            if (width === 390) await shot(what + "-narrow");
        }
    };
    const again = async text => { await press("← 자동화 목록"); await page.locator(".auto-list").getByRole("button",{name:"새 자동화"}).click(); await ask.fill(text); await press("만들기"); };
    await server.api("environmentChoose",{choice:{environment:"local",profile:"default"}});
    await page.evaluate(() => { location.hash = "#v/automation"; });

    // One sentence, one permission for the project, and the agent does the rest.
    const words = "매주 월요일 오후 2시에 Codex로 의존성을 점검해 줘";
    await ask.fill(words);
    await ask.press("Enter");
    await dialog.getByRole("button",{name:"허용하고 계속"}).click();
    await main.getByText("AI가 자동화를 만들고",{exact:false}).waitFor();
    await main.getByRole("button",{name:"세션 보기"}).waitFor();
    await shot("working"); await fits("working");
    await main.getByText("“" + words + "”라는 말로 AI가 만들었습니다.").waitFor();
    const [made] = await rules();
    assert.deepEqual([made.name,made.enabled,made.active,(await rules()).length],["의존성 점검",true,1,1]);
    await main.getByText("매주 월요일 14:00",{exact:false}).first().waitFor();
    await shot("made"); await fits("made");
    // One click turns it off, and nothing was asked for that.
    await press("끄기");
    await t.until(async () => !(await rules())[0].enabled,"off");
    await main.getByText("지금은 꺼져 있습니다",{exact:false}).waitFor();

    // A change by an agent goes back to what it was, off included.
    await again("의존성 점검을 10시 반으로 바꿔 줘. Codex로 해 줘");
    await main.getByText("AI가 바꿨습니다",{exact:false}).waitFor();
    await main.getByText("매주 월요일 10:30",{exact:false}).first().waitFor();
    assert.equal((await rules())[0].enabled,true);
    const [said,blocks] = await main.evaluate(e => [".auto-origin>*",".auto-body>*"].map(s => { const {left,width} = e.querySelector(s).getBoundingClientRect(); return [left,width].map(Math.round); }));
    assert.deepEqual(said,blocks,"in one column with the blocks");
    await shot("changed");
    await press("되돌리기");
    await main.getByText("매주 월요일 14:00",{exact:false}).first().waitFor();
    assert.equal(await main.getByRole("button",{name:"되돌리기"}).count(),0);
    assert.deepEqual((await rules()).map(r => [r.enabled,r.active]),[[false,1]]);

    // What cannot be done is said in the words of the agent, and the sentence is still there.
    await again("Codex로 모르는 서비스에 글이 오면 알려 줘");
    await main.getByText("그 서비스는 CCC와 연결되어 있지 않습니다.").waitFor();
    await shot("refused"); await fits("refused");
    await press("문장 고치기");
    assert.equal(await ask.inputValue(),"Codex로 모르는 서비스에 글이 오면 알려 줘");
    assert.equal((await rules()).length,1);
    assert.deepEqual(page.problems ?? [],[]);
    console.log("PASS an agent sets up an automation from one sentence");
});
