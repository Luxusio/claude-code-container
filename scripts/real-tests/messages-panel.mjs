// The messages panel in Chromium, mounted in a small page with a stand-in App that talks to a real server.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/messages-panel.mjs [screenshot folder]
import { pickFrom } from "./pick.cjs";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild-wasm";
import { sandbox, terminals, until } from "./messages-support.mjs";

const {chromium} = createRequire(import.meta.url)(process.env.PW ?? "playwright-core");
const built = await build({stdin:{contents:'export {mount} from "./web/messages/panel";export {createStore} from "./web/app/store";export {setPage} from "./web/app/page"',resolveDir:process.cwd()},bundle:true,format:"iife",globalName:"messages",write:false,outdir:"out",logLevel:"error"});
const file = end => built.outputFiles.find(f => f.path.endsWith(end)).text;

await sandbox(async ({serve,home}) => {
    const server = await serve(), project = (await server.api("projectList")).projects[0].id;
    const {open} = terminals(() => server,project);
    const claude = await open("claude"), codex = await open("codex"), shell = await open("shell");
    const browser = await chromium.launch({executablePath:process.env.BIN,headless:true});
    try {
        const page = await browser.newPage({viewport:{width:460,height:1100}});
        const errors = [], calls = [];
        page.on("pageerror",e => errors.push(e.message));
        await page.exposeFunction("call",async (action,params) => { calls.push(action); return server.post(action,params); });
        // A loopback address is a secure context, like the real page.
        await page.route("http://127.0.0.1:9/",route => route.fulfill({contentType:"text/html",body:"<!doctype html><html lang=ko><style>[hidden]{display:none!important}</style><body style='margin:0;background:#181819;color:#e7e7e8;font:13px/1.5 system-ui;color-scheme:dark'><div id=panel></div></body></html>"}));
        await page.goto("http://127.0.0.1:9/");
        await page.addStyleTag({content:file(".css")});
        await page.addScriptTag({content:file(".js")});
        await page.evaluate(async scope => {
            const listeners = new Set(), wanted = (types,type) => types.some(t => t === type || t.endsWith("*") && type.startsWith(t.slice(0,-1)));
            window.said = []; window.asked = []; window.selected = [];
            const app = {
                async request(action,params,signal) { const {status,value} = await window.call(action,params ?? {}); signal?.throwIfAborted(); if (status !== 200) throw Object.assign(new Error(value.message),value); return value; },
                async change({run}) { return {value:await run((...sent) => this.request(...sent)),told:false}; },
                onEvents(types,handle) { const one = {types,handle}; listeners.add(one); return () => listeners.delete(one); },
                select: s => window.selected.push(s), open() {}, say: text => window.said.push(text), failed: error => window.said.push(error.message), async confirm(q) { window.asked.push(q.title); return true; },
            };
            // The list of sessions of the real page.
            const {createStore,setPage,mount} = window.messages;
            const store = createStore({request:app.request,online:() => true},{on:app.onEvents},app.failed);
            setPage({store});
            await store.load();
            window.panel = mount(document.getElementById("panel"),app,scope);
            window.panel.setVisible(true);
            let after = 0;
            (async () => { for (;;) { const r = await app.request("eventList",{after,wait:1000}).catch(() => undefined); if (!r) return; after = r.sequence;
                for (const l of listeners) { const list = r.events.filter(e => wanted(l.types,e.type)); if (list.length || r.gap) l.handle(list,r.gap); } } })();
        },{project,session:claude.id});
        const text = () => page.locator("#panel").innerText();
        const shows = (what,timeout) => until(async () => (await text()).includes(what),"panel shows " + what,timeout);
        await shows("주고받은 메시지가 없습니다.");

        // Composing Hangul while a message arrives: the field is neither redrawn nor emptied.
        const box = page.getByLabel("보낼 메시지"), cdp = await page.context().newCDPSession(page);
        await box.focus();
        await cdp.send("Input.imeSetComposition",{text:"안녀",selectionStart:2,selectionEnd:2});
        await server.api("messageSend",{project,session:claude.id,requestId:randomUUID(),text:"<img src=x onerror=alert(1)> 도착"});
        await shows("<img src=x onerror=alert(1)> 도착");
        assert.equal(await box.inputValue(),"안녀");
        await cdp.send("Input.imeSetComposition",{text:"안녕",selectionStart:2,selectionEnd:2});
        await cdp.send("Input.insertText",{text:"안녕"});
        assert.equal(await box.inputValue(),"안녕");
        assert(await page.evaluate(() => window.panel.dirty()));
        const focused = () => page.evaluate(() => document.activeElement === document.body ? "body" : document.activeElement.textContent);
        await page.getByRole("button",{name:"보내기"}).focus();
        await page.keyboard.press("Enter");
        await until(async () => await box.inputValue() === "","sent message leaves the field");
        await shows("지금 2개가 기다립니다.");
        assert.equal(await focused(),"보내기","sending keeps the keyboard focus");
        await page.keyboard.press("Enter"); // nothing left to send
        assert.equal(await page.locator("#panel img").count(),0);
        await claude.line("다음");
        await shows("도구가 받음");

        // Link, permission, child.
        await page.evaluate(() => { for (const part of document.querySelectorAll(".msgs details")) part.open = true; });
        await pickFrom(page.getByLabel("연결할 세션"),codex.id);
        await page.getByRole("button",{name:"연결",exact:true}).click();
        await until(async () => await page.getByRole("button",{name:"해제"}).count() === 1,"link");
        await claude.tool("send_agent_message",{id:codex.id,message:"패널 확인"});
        await shows("대기 중");
        const depth = page.getByLabel("아래로"), save = page.getByRole("button",{name:"권한 저장"});
        await depth.fill("");
        assert.equal(await save.getAttribute("aria-disabled"),"true","an empty number is not zero");
        await save.click({force:true});
        await depth.fill("3");
        await page.getByLabel("Claude",{exact:true}).uncheck();
        await save.click();
        await until(async () => !(await server.api("messageList",{project,session:claude.id})).session.create.runtimes.includes("claude"),"saved permission");
        await page.getByLabel("자식 세션이 할 일").fill("검토");
        await pickFrom(page.getByLabel("도구",{exact:true}),"codex");
        await page.getByRole("button",{name:"자식 만들기"}).dblclick();
        await shows("완료");
        await page.getByRole("button",{name:"결과"}).click();
        await shows("done:검토");
        assert.equal(calls.filter(c => c === "delegateStart").length,1);
        assert.equal(calls.filter(c => c === "delegatePermit").length,1);
        assert.equal(calls.filter(c => c === "messageSend").length,1);

        // A child that ends elsewhere redraws the list, not the place of the keyboard.
        const job = () => server.api("delegateStart",{project,session:claude.id,requestId:randomUUID(),runtime:"codex",mode:"job",task:"wait"});
        const jobs = [(await job()).id];
        await shows("작업 중");
        const open_ = page.getByRole("button",{name:"열기"}).first();
        await open_.focus();
        await page.evaluate(() => { window.old = document.activeElement; });
        for (let i = 1; i < 8; i++) jobs.push((await job()).id);
        await until(async () => await page.getByRole("button",{name:"취소"}).count() === 8,"eight running children");
        assert.deepEqual([await focused(),await page.evaluate(() => window.old.isConnected)],["열기",false]);
        // Full: refused. The same request works once there is room.
        await page.getByLabel("자식 세션이 할 일").fill("다시 시도");
        const start = page.getByRole("button",{name:"자식 만들기"});
        await start.focus();
        await page.keyboard.press("Enter");
        await until(() => page.evaluate(() => window.said.length),"refusal");
        assert.match((await page.evaluate(() => window.said.splice(0)))[0],/가득 찼습니다/);
        assert.equal(await focused(),"자식 만들기");
        writeFileSync(join(home,"go"),"");
        await until(async () => await page.getByRole("button",{name:"취소"}).count() === 0,"children end");
        await page.keyboard.press("Enter");
        await until(async () => await page.getByLabel("자식 세션이 할 일").inputValue() === "","second attempt succeeds");
        if (process.argv[2]) await page.screenshot({path:join(process.argv[2],"messages-panel.png"),fullPage:true});
        await page.getByRole("button",{name:"해제"}).first().click();
        await shows("읽기 전에 연결이 해제되었습니다.");

        // A shell says what it cannot do, and can still have children.
        await page.evaluate(scope => window.panel.setScope(scope),{project,session:shell.id});
        await shows("Shell에는 메시지를 받을 통로가 없습니다.");
        await shows("스스로 다른 세션을 만들 수 없습니다.");
        assert(!await box.isVisible());
        if (process.argv[2]) await page.screenshot({path:join(process.argv[2],"messages-panel-shell.png"),fullPage:true});

        // Hidden: no request.
        await page.evaluate(() => window.panel.setVisible(false));
        const before = calls.filter(c => c === "messageList").length;
        await server.api("messageSend",{project,session:codex.id,requestId:randomUUID(),text:"숨김"});
        await page.waitForTimeout(500);
        assert.equal(calls.filter(c => c === "messageList").length,before);
        await page.evaluate(() => window.panel.dispose());
        assert.equal(await page.locator("#panel").innerHTML(),"");
        assert.deepEqual([errors,await page.evaluate(() => window.said)],[[],[]]);
        console.log("PASS messages panel");
    } finally { await browser.close(); }
});
