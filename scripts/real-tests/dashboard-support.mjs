// Shared by the browser checks of this area: a real CCC server in a temporary HOME, and a page that mounts one panel.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "esbuild-wasm";
import { pageStyles } from "../lib/page-styles.mjs";
import { trialHome, trustFolders } from "./trial-home.cjs";

const { chromium } = createRequire(import.meta.url)(process.env.PW || "playwright-core");
export const shots = process.env.SHOTS;
export const alive = pid => { try { process.kill(pid,0); return true; } catch { return false; } };
export async function until(check, what, timeout = 15000) {
    for (const end = Date.now() + timeout; Date.now() < end; await delay(50)) { const v = await check(); if (v) return v; }
    throw new Error("Timed out: " + what);
}
const shell = `
import { RequestError } from "./web/app/contract";
import { explain } from "./web/app/errors";
import "./web/ui/tokens/tokens.css";
window.RequestError = RequestError;
const load = {dashboard:() => import("./web/dashboard/panel"),graph:() => import("./web/graph/panel"),inbox:() => import("./web/inbox/panel"),settings:() => import("./web/dashboard/review")};
const calls = window.calls = []; const handlers = new Set(); window.said = []; window.opened = []; window.answerConfirm = true; window.intercept = undefined;
const app = {
    async request(action, params = {}, signal) {
        calls.push({action,...params});
        const fake = window.intercept?.(action,params);
        if (fake) return fake;
        const r = await fetch(window.API,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,...params}),signal});
        const v = await r.json();
        if (!r.ok) throw new RequestError(v.code,v.message,v.details,{...v,action,original:v.message});
        return v;
    },
    async change({run}) { return {value:await run((...sent) => this.request(...sent)),told:false}; },
    onEvents(types, handle) { const e = {types,handle}; handlers.add(e); return () => handlers.delete(e); },
    open: (...a) => opened.push(["open",...a]), select: s => opened.push(["select",s]), say: (t,k) => said.push([t,k]),
        failed: (e,{about} = {}) => { const f = explain(e,about); if (f) said.push([f.text,f.kind]); }, confirm: async () => window.answerConfirm,
};
const wanted = (types, type) => types.some(t => t === type || t.endsWith(".*") && type.startsWith(t.slice(0,-1)));
let after = 0, first = true;
(async () => { for (;;) { try { const a = await app.request("eventList",{after,wait:first ? 0 : 20000}); after = a.sequence; if (!first) for (const {types,handle} of [...handlers]) { const own = a.events.filter(e => wanted(types,e.type)); if (a.gap || own.length) handle(own,a.gap); } first = false; } catch { await new Promise(n => setTimeout(n,500)); } } })();
window.dock = async () => {
    const [{createDockview,themeDark},{connectArrangement},{fromDock,toDock}] = await Promise.all([import("dockview-core"),import("./web/dashboard/arrangement"),import("./src/dashboard/domain/index.js")]);
    const root = document.getElementById("panel"); root.replaceChildren(); root.style.width = "1200px";
    const titles = new Map([["session","세션"],["git","Git"],["terminal","터미널"]]); let quiet = false;
    const dock = createDockview(root,{theme:themeDark,createComponent:() => ({element:document.createElement("div"),init() {}})});
    dock.layout(1200,800);
    const link = connectArrangement(app,{titles:() => titles,state:() => fromDock(dock.toJSON()),apply(next) { quiet = true; dock.fromJSON(toDock(next,titles,1200,800)); setTimeout(() => { quiet = false; }); }});
    dock.onDidLayoutChange(() => { if (!quiet) link.changed(); });
    await link.load();
    window.theDock = dock;
};
let panel;
window.turn = scope => panel.setScope(scope);
window.show = async (id, scope = {}) => { panel?.dispose(); const root = document.getElementById("panel"); root.replaceChildren(); panel = (await load[id]()).mount(root,app,scope); panel.setVisible(true); };
window.panel = () => panel; window.pending = () => handlers.size;
`;
const files = new Map();
const result = await build({stdin:{contents:shell,resolveDir:process.cwd(),loader:"ts",sourcefile:"harness.ts"},outdir:"/harness",bundle:true,
    splitting:true,format:"esm",target:"es2022",platform:"browser",write:false,minify:true,logLevel:"error",plugins:[pageStyles]});
for (const f of result.outputFiles) files.set(f.path.split("/").at(-1),Buffer.from(f.contents));

export const home = realpathSync(mkdtempSync("/tmp/ccc-d-")), bin = join(home,"bin"), folder = join(home,"app");
mkdirSync(bin); mkdirSync(folder); trustFolders(home,folder);
// CCC_PROFILE keeps the usage query away from the login of this computer.
export const env = {...trialHome(home),CCC_PROGRAM_FOLDERS:"given",PATH:bin + ":/usr/bin:/bin:/usr/sbin:/sbin",SHELL:"/bin/sh",LANG:"en_US.UTF-8",CCC_AUTOMATION:process.env.CCC_AUTOMATION ?? "1",CCC_PROFILE:"default",CCC_DEVICE_BROKER_AUTO_START:"0",GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null"};
execFileSync("git",["init","-q"],{cwd:folder,env});
/** Stand-in for the CLI. As a job it reports a helper and fails. In a terminal it does what the check types. */
writeFileSync(join(bin,"claude"),`#!${process.execPath}
(async () => {
const post = (path,body) => fetch(process.env.CCC_AGENT_URL + path,{method:"POST",headers:{Authorization:"Bearer " + process.env.CCC_AGENT_KEY,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},body:JSON.stringify(body)}).then(r => r.json());
const tool = (name,args) => post("/mcp",{jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}});
if (process.argv.includes("-p")) { await post("/subagent",{event:"SubagentStart",id:"h9",type:"Explore"}); process.exit(1); }
process.stdin.resume();
process.stdin.on("data",async d => {
  const line = String(d).trim();
  if (line.startsWith("ask ")) await tool("notify_operator",{kind:"input",text:line.slice(4)}).then(() => console.log("ASKED"),e => console.log("ERR " + e));
  if (line === "crash") process.exit(3);
  if (line === "delegate") await tool("spawn_agent",{provider:"claude",task:"x"}).then(r => console.log("SPAWNED " + JSON.stringify(r).slice(0,200)));
  if (line.startsWith("tell ")) await tool("send_agent_message",{id:line.slice(5),message:"hello"}).then(r => console.log("TOLD " + JSON.stringify(r).slice(0,200)));
  if (line === "helper") await post("/subagent",{event:"SubagentStart",id:"h1",type:"Explore"}).then(() => console.log("HELPER"));
  if (line === "fetch") console.log("GOT " + JSON.stringify((await post("/inbox",{})).map(m => m.text)));
});
console.log("READY");
})();`);
chmodSync(join(bin,"claude"),0o755);

let server, browser, url, log = "";
/** Starts the server. Its address changes. */
export async function serve() {
    server = spawn(process.execPath,[join(process.cwd(),"dist/index.js"),"agent","serve"],{cwd:folder,env,stdio:["ignore","pipe","pipe"]});
    let text = "";
    for (const s of [server.stdout,server.stderr]) s.on("data",c => { text += c; log += c; });
    return url = await until(() => { if (server.exitCode !== null) throw new Error("Server failed: " + text); return /http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/.exec(text)?.[0]; },"server address");
}
export const end = async signal => { const done = once(server,"exit"); server.kill(signal); await done; };
export async function api(action, params = {}) {
    const r = await fetch(url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:new URL(url).origin},body:JSON.stringify({action,...params})}), v = await r.json();
    if (!r.ok) throw Object.assign(new Error(action + " " + JSON.stringify(v)),{code:v.code});
    return v;
}
export const pass = name => console.log("PASS " + name);

/** One browser page. `open` shows a panel in it and works again after the server changed. */
export async function browse() {
    browser = await chromium.launch({executablePath:process.env.BIN,headless:true});
    const context = await browser.newContext({viewport:{width:1280,height:900},acceptDownloads:true}), page = await context.newPage(), problems = [];
    page.setDefaultTimeout(30000);
    page.on("pageerror",e => problems.push(e.message));
    async function open(id, scope) {
        const origin = new URL(url).origin;
        await context.unrouteAll();
        await context.route(origin + "/harness/**",route => {
            const name = new URL(route.request().url()).pathname.split("/").at(-1);
            if (name === "page") return route.fulfill({contentType:"text/html",headers:{"Content-Security-Policy":"default-src 'none'; connect-src 'self'; frame-src data:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'"},
                body:`<!doctype html><meta charset=utf-8><style>:root{color-scheme:dark}*{box-sizing:border-box}.glyph{width:16px;height:16px;flex:none}body{margin:0;background:#181819;color:#e7e7e8;font:13px/1.5 system-ui}#panel{height:100vh}[hidden]{display:none!important}</style><div id=panel></div><script>window.API=${JSON.stringify(url + "/api")}</script><script type=module src=/harness/stdin.js></script>`});
            return files.has(name) ? route.fulfill({contentType:"text/javascript",body:files.get(name)}) : route.fulfill({status:404});
        });
        await page.goto(origin + "/harness/page");
        await page.waitForFunction(() => window.show);
        await page.evaluate(([id,scope]) => window.show(id,scope),[id,scope]);
    }
    const shot = name => shots ? page.screenshot({path:join(shots,name + ".png")}) : undefined;
    const by = text => page.getByRole("button",{name:text,exact:true});
    const calls = () => page.evaluate(() => window.calls.map(c => c.action));
    /** An entry of the menu for what is needed less often. */
    const more = async text => { await by("더보기").click(); await page.getByRole("menuitem",{name:text,exact:true}).click(); };
    return {page,context,problems,open,shot,by,more,calls};
}
/** Ends only what this check started, and removes its HOME. */
export async function finish(error) {
    if (error) { console.error(log); if (shots) await browser?.contexts()[0]?.pages()[0]?.screenshot({path:join(shots,"failure.png")}).catch(() => {}); }
    await browser?.close();
    if (server && server.exitCode === null && server.signalCode === null) await end("SIGTERM");
    const pid = ownerPid();
    if (pid && alive(pid)) { process.kill(pid,"SIGTERM"); await until(() => !alive(pid),"owner exit").catch(() => process.kill(pid,"SIGKILL")); }
    rmSync(home,{recursive:true,force:true,maxRetries:10,retryDelay:200});
}
export function ownerPid() {
    const file = join(home,".ccc/server/pty/owner.json");
    return existsSync(file) ? JSON.parse(readFileSync(file,"utf8")).identity.pid : undefined;
}
