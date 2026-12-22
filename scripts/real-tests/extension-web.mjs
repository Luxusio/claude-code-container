// Real server from a built checkout, real extension processes, real Chromium and the real page policy.
// The panel is bundled here and shown over the page, so it does not depend on the page shell.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/extension-web.mjs
import { strict as assert } from "node:assert";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { build } from "esbuild-wasm";

const { chromium } = createRequire(import.meta.url)(process.env.PW || "playwright-core");
const alive = pid => { try { process.kill(pid,0); return true; } catch { return false; } };
async function until(check, what, timeout = 15000) {
    for (const end = Date.now() + timeout; Date.now() < end; await delay(50)) { const value = await check(); if (value) return value; }
    throw new Error("Timed out: " + what);
}
const home = realpathSync(mkdtempSync("/tmp/ccc-x-")), root = join(home,"project");
mkdirSync(root);
const env = {HOME:home,PATH:"/usr/bin:/bin:/usr/sbin:/sbin",SHELL:"/bin/sh",LANG:"en_US.UTF-8",CCC_DEVICE_BROKER_AUTO_START:"0"};
const listenerHits = [];
const outside = createServer((req,res) => { listenerHits.push(req.url); res.end("x"); }).listen(0,"127.0.0.1");
await once(outside,"listening");
const outsideUrl = "http://127.0.0.1:" + outside.address().port;
const running = new Set();
async function serve() {
    const child = spawn(process.execPath,[join(process.cwd(),"dist/index.js"),"agent","serve"],{cwd:root,env,stdio:["ignore","pipe","pipe"]});
    running.add(child);
    let text = "";
    for (const stream of [child.stdout,child.stderr]) stream.on("data",chunk => { text += chunk; });
    const url = await until(() => { if (child.exitCode !== null) throw new Error(text); return /http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/.exec(text)?.[0]; },"server");
    const call = async (action, params = {}) => {
        const response = await fetch(url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:new URL(url).origin},body:JSON.stringify({action,...params})});
        return {status:response.status,...await response.json()};
    };
    return {url,call,text:() => text,async end(signal = "SIGTERM") { const closed = once(child,"exit"); child.kill(signal); await closed; running.delete(child); }};
}
/** Those of the servers of this check. Another check of the same checkout can have its own at the same time.
 *  By number only: the command lines of other processes can be large and may hold private values. */
function processes() {
    const servers = [...running].map(child => child.pid);
    if (!servers.length) return [];
    const found = spawnSync("/usr/bin/pgrep",["-P",servers.join(),"-f",join(process.cwd(),"dist/extension/composition/host-process.js")],{encoding:"utf8"});
    assert(found.status === 0 || found.status === 1,"pgrep works");
    return found.stdout.split("\n").filter(Boolean).map(Number);
}
let browser;
try {
    let server = await serve();
    const sample = join(home,"sample"), hostile = join(home,"hostile"), tools = join(home,"tools");
    cpSync(join(process.cwd(),"packages/extension-sdk/example"),sample,{recursive:true});
    const project = (await server.call("projectList")).projects[0], checkout = project.checkouts[0].id;

    const contents = `export {mount} from "./web/extensions/panel"; export {mountExtensionPage} from "./web/extensions/frame"; export {RequestError} from "./web/app/contract";
        export {explain} from "./web/app/errors";`;
    // The styles are those of the page below. How the panel looks is checked in extension-page.mjs.
    const {outputFiles} = await build({stdin:{contents,resolveDir:process.cwd(),loader:"ts"},bundle:true,write:false,format:"iife",globalName:"ext",outdir:"out"});
    const bundle = outputFiles.find(f => f.path.endsWith(".js"));
    browser = await chromium.launch({executablePath:process.env.BIN,headless:true});
    const page = await browser.newPage({viewport:{width:900,height:1000}}), errors = [], violations = [];
    page.on("pageerror",e => errors.push(e.message));
    page.on("console",m => { if (/Content Security Policy/.test(m.text())) violations.push(m.text()); });
    page.setDefaultTimeout(30000);
    async function open(url) {
        await page.goto(url);
        await page.evaluate(bundle.text + "\nwindow.ext=ext");
        await page.evaluate(() => {
            const area = document.createElement("div");
            area.style.cssText = "position:fixed;inset:0;overflow:auto;background:#19191a;color:#ddd;z-index:9999";
            area.innerHTML = '<div id="panel"></div><div id="page" style="height:200px"></div>';
            document.body.append(area);
            const said = window.said = [], stops = new Set();
            const request = async (action,params = {},signal) => {
                const r = await fetch(location.pathname + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,...params}),signal}), body = await r.json();
                if (!r.ok) throw new window.ext.RequestError(body.code,body.message,body.details,{...body,action,original:body.message});
                return body;
            };
            window.app = {request,say:text => said.push(text),failed:error => { const shown = window.ext.explain(error); if (shown) said.push(shown.text); },confirm:async question => { said.push(question.text); return true; },open() {},select() {},
                async change({run}) { return {value:await run((...sent) => this.request(...sent)),told:false}; },
                onEvents(types,handle) {
                    const stop = new AbortController();
                    stops.add(stop);
                    (async () => {
                        let after = (await request("eventList",{after:0},stop.signal)).sequence;
                        while (!stop.signal.aborted) {
                            const next = await request("eventList",{after,wait:20000},stop.signal);
                            after = next.sequence;
                            const mine = next.events.filter(e => types.includes(e.type));
                            if (mine.length) handle(mine,next.gap);
                        }
                    })().catch(() => {});
                    return () => stop.abort();
                }};
            window.panel = window.ext.mount(document.querySelector("#panel"),window.app,{});
            window.panel.setVisible(true);
        });
    }
    await open(server.url);
    const area = page.locator("#panel"), card = name => area.locator("article").filter({has:page.locator("header h3",{hasText:name})});
    const dialog = page.locator("dialog");
    const connect = async folder => {
        await area.getByRole("button",{name:"확장 추가"}).click();
        await dialog.locator("[name=path]").fill(folder);
        await dialog.getByRole("button",{name:"추가",exact:true}).click();
        await dialog.waitFor({state:"detached"});
    };
    await connect(sample);
    const one = card("세션 기록 예제");
    await one.getByText("프로젝트 이름과 연결된 폴더 목록 보기").waitFor();
    assert.deepEqual(processes(),[],"nothing runs before the review");
    if (process.env.CCC_WEB_TEST_ARTIFACTS) await page.screenshot({path:join(process.env.CCC_WEB_TEST_ARTIFACTS,"extension-review.png")});
    await one.getByRole("button",{name:"확인하고 실행"}).click();
    await one.getByText("사용 중",{exact:true}).first().waitFor();
    assert.equal(processes().length,1);
    await one.locator('[name="example.session-notes/prefix"]').fill("메모");
    await one.locator('[name="example.session-notes/token"]').fill("browser-secret");
    assert.equal(await page.evaluate(() => window.panel.dirty()),true);
    // Drawing the list again must not lose what was typed.
    await server.call("extensionReload",{extension:"example.session-notes"});
    await delay(300);
    assert.equal(await one.locator('[name="example.session-notes/token"]').inputValue(),"browser-secret");
    // A new card keeps the place of the cursor, and waits for the end of a syllable that is being composed.
    const prefix = one.locator('[name="example.session-notes/prefix"]'), source = join(sample,"ccc-extension.json"), first = readFileSync(source,"utf8");
    const describe = text => writeFileSync(source,first.replace(/"description": *"[^"]*"/,`"description": "${text}"`));
    await prefix.evaluate(e => { e.focus(); e.setSelectionRange(1,1); });
    describe("새 설명 하나");
    await one.getByText("새 설명 하나").waitFor();
    assert.deepEqual(await page.evaluate(() => [document.activeElement.name,document.activeElement.selectionStart]),["example.session-notes/prefix",1]);
    await prefix.evaluate(e => { window.composed = e; e.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true})); });
    describe("새 설명 둘");
    await until(async () => (await server.call("extensionList")).extensions[0].description === "새 설명 둘","the next version");
    await delay(1000);
    assert.equal(await page.evaluate(() => window.composed.isConnected),true,"the field that is being typed in stays");
    await prefix.evaluate(e => e.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true})));
    await one.getByText("새 설명 둘").waitFor();
    await one.getByRole("button",{name:"설정 저장"}).click();
    await one.getByPlaceholder("저장됨. 바꾸려면 새 값을 입력하세요").waitFor();
    assert.equal(await page.evaluate(() => window.panel.dirty()),false);
    assert(!JSON.stringify(await server.call("extensionList")).includes("browser-secret"));
    console.log("PASS connect, review, start and settings through the panel");

    const mount = (extension,file) => page.evaluate(({extension,file,scope}) => {
        window.shown?.dispose();
        window.shown = window.ext.mountExtensionPage(document.querySelector("#page"),window.app,{extension,page:file,scope});
        window.shown.setVisible(true);
    },{extension,file,scope:{project:project.id}});
    const frame = page.frameLocator("#page iframe");
    await mount("example.session-notes","pages/notes.html");
    await frame.getByText("메모 1.0.0 · 끝난 세션 0개").waitFor();
    const size = {cols:80,rows:24}, client = randomUUID();
    const shell = await server.call("sessionStart",{project:project.id,environment:"local",runtime:"shell",client,requestId:randomUUID(),...size});
    assert.equal(shell.status,200);
    // The next version arrives while this session runs.
    const before = processes();
    writeFileSync(join(sample,"ccc-extension.json"),readFileSync(join(sample,"ccc-extension.json"),"utf8").replace("1.0.0","1.1.0"));
    await frame.getByText("메모 1.1.0 · 끝난 세션 0개").waitFor();
    assert(alive(before[0]) && processes().length === 2,"the session keeps its version");
    await server.call("sessionStop",{project:project.id,id:shell.id,client,lease:(await server.call("sessionClaim",{project:project.id,id:shell.id,client})).lease});
    await until(() => !alive(before[0]),"the earlier version ends with the session");
    await frame.getByText("메모 1.1.0 · 끝난 세션 1개").waitFor();
    writeFileSync(join(sample,"main.mjs"),"broken(");
    await one.getByText("새 버전을 불러오지 못해 이전 버전을 계속 사용합니다").waitFor();
    await frame.getByText("메모 1.1.0").waitFor();
    if (process.env.CCC_WEB_TEST_ARTIFACTS) await page.screenshot({path:join(process.env.CCC_WEB_TEST_ARTIFACTS,"extension-failed.png")});
    console.log("PASS page in its frame, hot reload, session pin, failed reload");

    // A page that tries to get out.
    mkdirSync(hostile);
    writeFileSync(join(hostile,"ccc-extension.json"),JSON.stringify({manifest:1,id:"test.hostile",name:"Hostile",version:"1.0.0",sdk:"1.0",main:"main.mjs",capabilities:["panels","queries"],permissions:[]}));
    writeFileSync(join(hostile,"main.mjs"),`export function activate(c) { let got; c.register("queries",{id:"tell",run:async v => { got = v; }}); c.register("queries",{id:"told",run:async () => got ?? null});
        c.register("panels",{id:"p",title:"P",place:"right",page:"p.html"}); c.register("panels",{id:"l",title:"L",place:"right",page:"l.html"}); c.register("panels",{id:"n",title:"N",place:"right",page:"n.html"}); }`);
    writeFileSync(join(hostile,"p.html"),`<body><script src="${outsideUrl}/script.js"></script><img src="${outsideUrl}/image"><script>(async () => {
        const seen = {base:document.baseURI.slice(0,14),referrer:document.referrer,url:location.href.slice(0,14),ancestors:[...(location.ancestorOrigins ?? [])]};
        const attempt = async (name,f) => { try { seen[name] = String(await f()).slice(0,200); } catch (e) { seen[name] = "refused " + (e.code ?? e.name); } };
        await attempt("parent",() => parent.document.body.innerHTML); await attempt("parentUrl",() => parent.location.href);
        await attempt("storage",() => localStorage.length);
        await attempt("fetch",() => fetch("${outsideUrl}/fetch",{mode:"no-cors"})); await attempt("own",() => fetch((seen.ancestors[0] ?? "") + "/api",{method:"POST"}));
        const late = document.createElement("script"); late.nonce = document.scripts[0].nonce; late.src = "${outsideUrl}/late.js"; document.body.append(late);
        await attempt("popup",() => { const w = open("${outsideUrl}/popup"); if (!w) throw new Error("none"); return "opened"; });
        await attempt("top",() => { top.location = "${outsideUrl}/top"; return "assigned"; });
        await attempt("undeclared",() => ccc.query("projects.list")); await attempt("write",() => ccc.query("sessions.start",{}));
        const many = await Promise.all(Array.from({length:100},() => ccc.query("told").then(() => "ok",e => e.code))); seen.many = many.filter(m => m === "busy").length;
        await new Promise(r => setTimeout(r,1200)); await ccc.query("tell",seen); })()</script>`);
    writeFileSync(join(hostile,"l.html"),"<script>for(;;);</script>");
    writeFileSync(join(hostile,"n.html"),`<script>location.href = "${outsideUrl}/navigate?" + document.baseURI</script>`);
    await connect(hostile);
    await card("Hostile").getByRole("button",{name:"확인하고 실행"}).click();
    await card("Hostile").getByText("사용 중",{exact:true}).first().waitFor();
    await mount("test.hostile","p.html");
    const seen = await until(async () => (await server.call("extensionQuery",{extension:"test.hostile",query:"told"})).value,"hostile report");
    const key = new URL(server.url).pathname.slice(1);
    assert(!JSON.stringify(seen).includes(key),"the private address stays unknown");
    for (const name of ["parent","parentUrl","storage","fetch","own","popup","undeclared","write"]) assert.match(seen[name],/^refused/,name + ": " + seen[name]);
    assert.equal(seen.base,"data:text/html"); assert.equal(seen.referrer,"");
    assert(seen.many >= 70,"query limit: " + seen.many);
    assert.equal(page.url().split("#")[0],server.url);
    await mount("test.hostile","n.html");
    await delay(800);
    assert.deepEqual(listenerHits,[],"nothing left the frame");
    await mount("test.hostile","l.html");
    await delay(500);
    const started = Date.now();
    await page.evaluate(() => new Promise(done => setTimeout(done,0)));
    const stuck = Date.now() - started;
    assert(stuck < 1000,"the page still reacts");
    const looping = page.frames().find(f => f.url().startsWith("data:"));
    assert.equal(await Promise.race([looping.evaluate(() => "answered").catch(() => "gone"),delay(1000).then(() => "stuck")]),"stuck","the loop really runs");
    await page.evaluate(() => { window.shown.dispose(); window.shown = undefined; });
    console.log("PASS isolated page; ancestorOrigins=" + JSON.stringify(seen.ancestors) + ", CSP reports=" + violations.length + ", page answered during an endless loop after ms " + stuck);

    // Runtime, environment and Git action of an extension, started like any other session.
    mkdirSync(tools);
    writeFileSync(join(tools,"ccc-extension.json"),JSON.stringify({manifest:1,id:"test.tools",name:"Tools",version:"1.0.0",sdk:"1.0",main:"main.mjs",capabilities:["runtimes","environments","gitActions"],permissions:["session.provide"]}));
    writeFileSync(join(tools,"main.mjs"),`export function activate(c) {
        c.register("runtimes",{id:"hello",title:"Hello",command:async place => ({argv:["/bin/sh","-c","printf 'hello:%s:%s' \\"$WORD\\" \\"$1\\"; sleep 60","sh",place.path],env:{WORD:"말"}})});
        c.register("environments",{id:"wrap",title:"Wrapped",command:async (place,inner) => ({argv:["/usr/bin/env","INSIDE=wrap",...inner.argv],env:inner.env})});
        c.register("gitActions",{id:"path",title:"Show",target:"checkout",effect:"read",run:async t => ({text:t.path})}); }`);
    await connect(tools);
    await card("Tools").getByRole("button",{name:"확인하고 실행"}).click();
    await card("Tools").getByText("사용 중",{exact:true}).first().waitFor();
    const offered = (await server.call("extensionContributed",{kinds:["runtimes","environments"]})).contributions;
    assert.equal(offered.runtimes[0].id,"test.tools/hello");
    const start = (environment,runtime) => server.call("sessionStart",{project:project.id,environment,runtime,client,requestId:randomUUID(),...size});
    const hello = await start("test.tools/wrap","test.tools/hello");
    assert.equal(hello.status,200,JSON.stringify(hello));
    assert.match(hello.title,/^Hello \d+$/);
    await until(async () => (await server.call("sessionRead",{project:project.id,id:hello.id,client,after:0})).data.includes("hello:말:" + root),"output");
    const shellInside = await start("test.tools/wrap","shell");
    const {lease} = await server.call("sessionClaim",{project:project.id,id:shellInside.id,client});
    await server.call("sessionInput",{project:project.id,id:shellInside.id,client,lease,data:"echo in-$INSIDE\n"});
    await until(async () => (await server.call("sessionRead",{project:project.id,id:shellInside.id,client,after:0})).data.includes("in-wrap"),"environment");
    assert.equal((await start("test.tools/wrap","claude")).code,"unsupported");
    assert.equal((await start("docker","test.tools/hello")).code,"unsupported");
    assert.equal((await start("local","test.tools/none")).code,"extension-missing");
    assert.equal((await server.call("extensionGitAction",{project:project.id,checkout,name:"test.tools/path",commits:[],requestId:randomUUID()})).text,root);
    console.log("PASS runtime, environment and Git action of an extension");

    // The next version declares the same keys differently, and the user returns and then takes the newest one.
    const changing = join(home,"changing"), declare = (version,token,choices,permissions = []) => {
        mkdirSync(changing,{recursive:true});
        writeFileSync(join(changing,"main.mjs"),`export function activate(c) { c.register("settings",{key:"token",title:"Token",type:"${token}"}); c.register("settings",{key:"mode",title:"Mode",type:"choice",choices:${JSON.stringify(choices)}}); }`);
        writeFileSync(join(changing,"ccc-extension.json"),JSON.stringify({manifest:1,id:"test.changing",name:"Changing",version,sdk:"1.0",main:"main.mjs",capabilities:["settings"],permissions}));
    };
    declare("1.0.0","secret",["fast","slow"]);
    await connect(changing);
    const changed = card("Changing");
    await changed.getByRole("button",{name:"확인하고 실행"}).click();
    await changed.locator('[name="test.changing/token"]').fill("panel-secret");
    await changed.locator('[name="test.changing/mode"]').selectOption("slow");
    await changed.getByRole("button",{name:"설정 저장"}).click();
    await changed.getByPlaceholder("저장됨. 바꾸려면 새 값을 입력하세요").waitFor();
    declare("2.0.0","text",["fast","safe"]);
    await changed.locator("header").getByText("2.0.0").waitFor();
    assert.equal(await changed.locator('[name="test.changing/token"]').inputValue(),"");
    assert.equal(await changed.locator('[name="test.changing/mode"]').inputValue(),"","no choice is shown that is not in effect");
    declare("3.0.0","text",["fast","safe"],["session.read"]);
    await changed.getByRole("button",{name:"업데이트 적용"}).waitFor();
    await changed.getByText(/^버전 \d+개$/).click();
    await changed.getByRole("button",{name:"되돌리기"}).last().click();
    await changed.getByText("되돌린 버전을 사용 중입니다").waitFor();
    await changed.getByRole("button",{name:"업데이트 적용"}).click();
    await changed.locator("header").getByText("3.0.0").waitFor();
    assert.equal(await changed.getByText("되돌린 버전을 사용 중입니다").count(),0);
    await server.call("extensionRemove",{extension:"test.changing"});
    await changed.waitFor({state:"detached"});
    console.log("PASS changed settings, return and newest version through the panel");

    // Server crash: no process stays behind, everything comes back.
    const old = processes();
    await server.end("SIGKILL");
    await until(() => old.every(pid => !alive(pid)),"extensions end with a crashed server");
    server = await serve();
    await until(async () => { const {extensions} = await server.call("extensionList"); return extensions.length === 3 && extensions.every(e => e.state === "running") && processes().length === 3; },"recovery");
    await open(server.url);
    assert.equal((await server.call("extensionList")).extensions.find(e => e.id === "test.tools").inUse,2,"running sessions still hold their version");
    const download = page.waitForEvent("download");
    await one.getByText(/^버전 \d+개$/).click();
    await one.getByRole("button",{name:"파일로 저장"}).first().click();
    await dialog.getByRole("button",{name:"이 내용으로 저장"}).click();
    const file = join(home,"sample.cccext");
    await (await download).saveAs(file);
    await one.getByRole("button",{name:"끄기"}).click();
    await one.getByText("꺼짐").waitFor();
    assert.equal(processes().length,2);
    await one.getByRole("button",{name:"제거"}).click();
    await one.waitFor({state:"detached"});
    await area.getByRole("button",{name:"확장 추가"}).click();
    await dialog.getByRole("tab",{name:"파일"}).click();
    await dialog.locator("[name=file]").setInputFiles(file);
    await dialog.getByRole("button",{name:"추가",exact:true}).click();
    await one.getByRole("button",{name:"확인하고 실행"}).click();
    await one.getByText("사용 중",{exact:true}).first().waitFor();
    if (process.env.CCC_WEB_TEST_ARTIFACTS) await page.screenshot({path:join(process.env.CCC_WEB_TEST_ARTIFACTS,"extension-list.png"),fullPage:true});
    console.log("PASS crash recovery, download as a file, off, removal, install from the file");
    for (const id of [hello.id,shellInside.id]) await server.call("sessionStop",{project:project.id,id,client,lease:(await server.call("sessionClaim",{project:project.id,id,client})).lease});
    const last = processes();
    await server.end();
    await until(() => last.every(pid => !alive(pid)),"extensions end with the server");
    assert.deepEqual(errors,[]);
} finally {
    await browser?.close();
    for (const child of running) child.kill("SIGKILL");
    outside.close();
    const owner = join(home,".ccc/server/pty/owner.json");
    if (existsSync(owner)) { const {pid} = JSON.parse(readFileSync(owner,"utf8")).identity; if (alive(pid)) process.kill(pid,"SIGTERM"); }
    await delay(300);
    rmSync(home,{recursive:true,force:true});
}
