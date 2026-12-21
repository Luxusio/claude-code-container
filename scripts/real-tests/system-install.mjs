// Installs a packed copy of this checkout into a temporary prefix and replaces it while a shell runs.
//   npm run build (or tsc, assemble, build:web), then
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/system-install.mjs
// Offline: a local stand-in for the npm registry packs the dependencies found in node_modules.
// Everything else is real: npm, the installed command, page, terminal owner and shell. Never installs globally.
import { strict as assert } from "node:assert";
import { execFile, execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { rebuildPage } from "./system-page-build.mjs";

const source = process.cwd(), run = promisify(execFile);
const json = path => JSON.parse(readFileSync(path,"utf8"));
const alive = pid => { try { process.kill(pid,0); return true; } catch { return false; } };
const step = text => console.log("ok  " + text);
async function until(check, what, timeout = 20000) {
    for (const end = Date.now() + timeout; Date.now() < end; await delay(100)) { const value = await check(); if (value) return value; }
    throw new Error("Timed out: " + what);
}

const root = realpathSync(mkdtempSync("/tmp/ccc-i-")), at = (...parts) => join(root,...parts);
const home = at("h"), app = at("app"), project = at("project"), bin = at("bin");
for (const folder of [home,app,project,bin,at("packs")]) mkdirSync(folder);
// Only node and system programs: no provider CLI of this computer can be found.
symlinkSync(process.execPath,join(bin,"node"));
const npm = realpathSync(execFileSync("which",["npm"],{encoding:"utf8"}).trim());
const env = {HOME:home,PATH:bin + ":/usr/bin:/bin:/usr/sbin:/sbin",SHELL:"/bin/sh",LANG:"en_US.UTF-8",CCC_DEVICE_BROKER_AUTO_START:"0",
    // Without it the usage display reads the login of this Mac from the keychain, whatever HOME says.
    CCC_PROFILE:"default",
    // No container of this computer is ever asked.
    DOCKER_HOST:"unix:///nonexistent"};

/** Every package version of node_modules, except this repository's own workspaces. */
function installedPackages() {
    const found = new Map();
    (function walk(modules) {
        if (!existsSync(modules)) return;
        for (const name of readdirSync(modules).flatMap(n => n.startsWith("@") ? readdirSync(join(modules,n)).map(s => n + "/" + s) : [n])) {
            const path = join(modules,name);
            if (name.startsWith(".") || name.startsWith("@ccc/") || !existsSync(join(path,"package.json"))) continue;
            const {version} = json(join(path,"package.json"));
            if (!found.has(name)) found.set(name,new Map());
            found.get(name).set(version,path);
            walk(join(path,"node_modules"));
        }
    })(join(source,"node_modules"));
    return found;
}
const packages = installedPackages();
const packing = new Map();
async function packDependency(name, version) {
    const folder = at("packs",name.replace("/","+") + "-" + version), path = packages.get(name).get(version);
    cpSync(path,join(folder,"package"),{recursive:true,filter:file => !file.slice(path.length).split("/").includes("node_modules")});
    // The published node-pty lacks this bit. Nothing may depend on it.
    if (name === "node-pty") for (const arch of ["arm64","x64"]) chmodSync(join(folder,"package/prebuilds/darwin-" + arch + "/spawn-helper"),0o644);
    await run("tar",["-czf",folder + ".tgz","-C",folder,"package"]);
    return folder + ".tgz";
}
const registry = createServer((req,res) => void (async () => {
    const [,name,version] = /^\/((?:@[^/]+\/)?[^/]+)(?:\/-\/(.+)\.tgz)?$/.exec(decodeURIComponent(req.url)) ?? [];
    const versions = packages.get(name);
    if (!versions) return res.writeHead(404).end("{}");
    if (version) {
        if (!packing.has(name + version)) packing.set(name + version,packDependency(name,version));
        return res.end(readFileSync(await packing.get(name + version)));
    }
    const address = "http://127.0.0.1:" + registry.address().port + "/" + name + "/-/";
    res.setHeader("Content-Type","application/json");
    res.end(JSON.stringify({name,"dist-tags":{latest:[...versions.keys()].at(-1)},
        versions:Object.fromEntries([...versions].map(([v,path]) => [v,{...json(join(path,"package.json")),dist:{tarball:address + v + ".tgz"}}]))}));
})().catch(() => res.destroy()));
registry.listen(0,"127.0.0.1");
await once(registry,"listening");

/** A package of this checkout, optionally changed to look like another version of CCC. */
async function pack(version, change) {
    const folder = at("packs","ccc-" + version);
    mkdirSync(folder);
    const {stdout} = await run(process.execPath,[npm,"pack","--json","--ignore-scripts","--pack-destination",folder],{cwd:source,env:{...env,npm_config_cache:at("cache")},maxBuffer:1 << 26});
    const report = JSON.parse(stdout), [{filename}] = Array.isArray(report) ? report : Object.values(report);
    await run("tar",["-xzf",join(folder,filename),"-C",folder]);
    const content = join(folder,"package"), manifest = json(join(content,"package.json"));
    const edit = (file,from,to) => { const text = readFileSync(join(content,file),"utf8"); assert(text.includes(from),file); writeFileSync(join(content,file),text.replaceAll(from,to)); };
    edit("dist/utils.js",'"' + manifest.version + '"','"' + version + '"');
    writeFileSync(join(content,"package.json"),JSON.stringify({...manifest,version}));
    if (version !== "9.0.1") rebuildPage(join(content,"dist/web/assets"),version);
    change?.(edit);
    await run("tar",["-czf",folder + ".tgz","-C",folder,"package"]);
    return folder + ".tgz";
}
const install = file => run(process.execPath,[npm,"install","--prefix",app,"--no-audit","--no-fund","--no-package-lock",file],{cwd:root,maxBuffer:1 << 26,
    env:{...env,npm_config_cache:at("cache"),npm_config_registry:"http://127.0.0.1:" + registry.address().port + "/",npm_config_update_notifier:"false"}});

const started = new Set();
/** The command as the user types it. */
async function serve() {
    const child = spawn(join(app,"node_modules/.bin/ccc"),["agent","serve"],{cwd:project,env,detached:true,stdio:["ignore","pipe","pipe"]});
    started.add(child);
    let text = "";
    for (const stream of [child.stdout,child.stderr]) stream.on("data",chunk => { text += chunk; });
    await until(() => { if (child.exitCode) throw new Error("Server failed: " + text); return /CCC Web  http/.test(text); },"server address");
    return child;
}
const server = () => { try { return json(join(home,".ccc/server/state/server.json")); } catch { return undefined; } };
const owner = () => { try { return json(join(home,".ccc/server/pty/owner.json")).identity.pid; } catch { return undefined; } };

let browser;
try {
    /** Another terminal protocol, and a project list that earlier versions cannot read. */
    const later = edit => {
        edit("dist/terminal/adapters/state.js","export const protocol = 1;","export const protocol = 2;");
        for (const helper of ["extension","environment","session"]) edit("dist/system/domain/helpers.js",helper + ": 1",helper + ": 2");
        edit("dist/project/adapters/store.js","value = JSON.parse(source);","value = JSON.parse(source); if (value.version === 2) value.version = 1;");
        edit("dist/project/adapters/store.js","writeJsonFileAtomically(file, value)","writeJsonFileAtomically(file, { ...value, version: 2 })");
    };
    const versions = Object.fromEntries(await Promise.all([["9.0.1"],["9.0.2"],["9.0.3",later],["9.0.4",later]].map(async ([version,change]) => [version,await pack(version,change)])));
    await install(versions["9.0.1"]);
    const installed = join(app,"node_modules/claude-code-container");
    assert.deepEqual(readdirSync(home),[],"the installation leaves the home folder alone");
    assert(!lstatSync(installed).isSymbolicLink());
    const native = join(app,"node_modules/node-pty/prebuilds/darwin-" + process.arch);
    if (process.platform === "darwin") assert.equal(lstatSync(join(native,"spawn-helper")).mode & 0o111,0,"as npm unpacks it");
    assert(!existsSync(join(app,"node_modules/typescript")) && !existsSync(join(app,"node_modules/@ccc")),"no development packages");
    step("packed copy installed without network, " + readdirSync(join(app,"node_modules")).length + " entries");

    const first = await serve();
    let page;
    if (process.env.PW && process.env.BIN) {
        browser = await createRequire(import.meta.url)(process.env.PW).chromium.launch({executablePath:process.env.BIN,headless:true});
        page = await browser.newPage();
    }
    const errors = [];
    page?.on("pageerror",error => errors.push(error.message));
    async function open() {
        const {url} = server();
        if (page) {
            const failed = [];
            page.on("response",response => { if (response.status() >= 400 && response.request().method() === "GET") failed.push(response.url()); });
            await page.goto(url);
            await page.waitForFunction(() => document.body.innerText.length > 20);
            assert.deepEqual([failed,errors],[[],[]],"every file of the page is installed");
        } else assert.equal((await fetch(url)).status,200);
    }
    /** Sent by the page itself where a browser is available. */
    const ask = async (action, params = {}) => {
        const {url} = server(), body = JSON.stringify({action,...params});
        const send = async ([target,text]) => { const r = await fetch(target,{method:"POST",headers:{"Content-Type":"application/json"},body:text}); return {status:r.status,value:await r.json()}; };
        if (page) return page.evaluate(send,[url + "/api",body]);
        const r = await fetch(url + "/api",{method:"POST",headers:{"Content-Type":"application/json",Origin:new URL(url).origin},body});
        return {status:r.status,value:await r.json()};
    };
    const need = async (action, params) => { const {status,value} = await ask(action,params); assert.equal(status,200,action + ": " + JSON.stringify(value)); return value; };
    await open();
    let state = await need("systemState");
    assert.deepEqual([state.release,state.owner.state,state.sessions.length,state.login],["9.0.1","absent",0,process.platform === "darwin" ? "off" : "unsupported"]);
    step("page opens in " + (page ? "Chromium" : "a plain request (set PW and BIN for a browser)"));

    const client = randomUUID(), folder = (await need("projectList")).projects[0].id;
    async function shell(input = "i=0; while :; do i=$((i+1)); echo \"n-$i;\"; sleep 0.1; done\r") {
        const session = await need("sessionStart",{project:folder,environment:"local",runtime:"shell",client,cols:80,rows:24,requestId:randomUUID()});
        const target = {project:folder,id:session.id,client};
        await need("sessionInput",{...target,data:input});
        return {...target,pid:session.pid,after:0,text:""};
    }
    async function read(target, more) {
        const count = () => [...target.text.matchAll(/n-(\d+);/g)].length, wanted = count() + more;
        await until(async () => {
            const {data,cursor,gap} = await need("sessionRead",{project:target.project,id:target.id,client,after:target.after,wait:200});
            assert(!gap);
            target.text += data;
            target.after = cursor;
            return count() >= wanted;
        },"shell output");
        const numbers = [...target.text.matchAll(/n-(\d+);/g)].map(m => Number(m[1]));
        assert.deepEqual(numbers,numbers.map((_,i) => i + 1),"no output lost or repeated");
    }
    let one = await shell();
    await read(one,5);
    const holder = owner();
    state = await need("systemState");
    assert.deepEqual([state.owner.release,state.sessions.map(s => s.id)],["9.0.1",[one.id]]);
    step("a real shell runs in the installed copy");

    /** Asks for a restart as the page does and waits for the next server. */
    async function restart(expected) {
        const before = server().id, began = Date.now();
        await need("systemRestart",{requestId:randomUUID()});
        await until(() => server() && server().id !== before,"next server");
        const took = Date.now() - began;
        await open();
        assert.equal((await need("systemState")).release,expected);
        return took;
    }
    const begin = () => ask("sessionStart",{project:folder,environment:"local",runtime:"shell",client,cols:80,rows:24,requestId:randomUUID()});
    /** Opens one more terminal in the owner that runs already. */
    async function another() {
        const before = owner(), {status,value} = await begin();
        assert.equal(status,200,JSON.stringify(value));
        await delay(300);
        assert(alive(value.pid) && owner() === before);
        await need("sessionStop",{project:folder,id:value.id,client});
    }
    const announced = async version => until(async () => (await need("systemState")).update?.version === version,"update to " + version);

    // An extension that tells its process, and an automation with a step in code.
    const extension = at("extension");
    mkdirSync(extension);
    writeFileSync(join(extension,"ccc-extension.json"),JSON.stringify({manifest:1,id:"test.who",name:"Who",version:"1.0.0",sdk:"1.0",main:"main.mjs",capabilities:["queries"],permissions:[]}));
    writeFileSync(join(extension,"main.mjs"),'export function activate(context) { context.register("queries",{id:"who",run:async () => ({pid:process.pid})}); }');
    const offered = (await need("extensionConnect",{path:extension})).extensions.find(e => e.id === "test.who");
    if (offered.waiting) await need("extensionApprove",{extension:"test.who",revision:offered.waiting.revision,permissions:[]});
    let automation = await need("automationCreate",{requestId:randomUUID(),name:"code",project:folder,
        draft:{trigger:{type:"manual",settings:{}},limit:1,steps:[{id:"code",type:"code",input:{},code:"export default async () => ({answer:6 * 7})",grants:[]}]}});
    const rule = automation.id;
    if (automation.unread.length) automation = await need("automationReview",{rule,hashes:automation.unread.map(u => u.hash)});
    await need("automationActivate",{rule,revision:automation.revision});
    const who = () => ask("extensionQuery",{extension:"test.who",query:"who"});
    const known = async () => (await need("extensionList")).extensions.find(e => e.id === "test.who").problem;
    /** Ends the extension process and uses every program that the server starts from the installed files. */
    async function helpers(fits) {
        const before = (await who()).value.value.pid;
        process.kill(before,"SIGKILL");
        await until(() => !alive(before),"end of the extension");
        await until(async () => (await known())?.code === (fits ? "crashed" : "restart-needed"),"reason");
        const {status,value} = await who();
        assert.deepEqual([status,value.code],fits ? [200,undefined] : [409,"restart-needed"]);
        if (fits) assert(value.value.pid !== before && alive(value.value.pid));
        const container = await ask("environmentState",{project:folder});
        assert.deepEqual([container.status,container.value.code ?? container.value.container.state],fits ? [200,"unavailable"] : [409,"restart-needed"]);
        if (!fits) {
            const count = async () => (await need("sessionList",{project:folder})).sessions.length, sessions = await count();
            for (const [action,params] of [["environmentPrepare",{}],["sessionStart",{environment:"docker",runtime:"claude",client,cols:80,rows:24}]]) {
                const refused = await ask(action,{project:folder,...params,requestId:randomUUID()});
                assert.deepEqual([refused.status,refused.value.code],[409,"restart-needed"],action);
                assert.match(refused.value.message,/서버를 다시 시작/);
            }
            assert.equal(await count(),sessions,"no session is left behind");
        }
        const {run: code} = await need("automationStart",{rule,requestId:randomUUID()});
        const done = await until(async () => { const r = await need("automationRun",{run:code}); return ["done","failed"].includes(r.status) && r; },"code step");
        assert.deepEqual([done.status,done.steps[0].activity.output],["done",{answer:42}]);
    }

    await install(versions["9.0.2"]);
    await announced("9.0.2");
    assert.equal((await need("systemState")).release,"9.0.1");
    if (page) {
        /** Settings load on demand, so this needs files that the update has replaced. */
        const settings = async tab => {
            await tab.locator("#settings").click();
            await tab.locator("[data-section=system]").click();
            await tab.locator(".sys-panel").getByText("CCC 9.0.2 설치됨").waitFor({timeout:8000});
        };
        await settings(page);
        const tab = await browser.newPage();
        await tab.goto(server().url);
        await settings(tab);
        await tab.close();
    }
    step("before the restart an open tab and a new tab still show the page of the running server");
    await read(one,3);
    await helpers(true);
    step("programs of a compatible update start before the restart: extension, container check, code step");
    await another();
    if (process.platform === "darwin") {
        const moved = join(app,"node_modules/node-pty/build/Release");
        renameSync(join(app,"node_modules/node-pty"),at("aside"));
        await another();
        renameSync(at("aside"),join(app,"node_modules/node-pty"));
        mkdirSync(join(moved,".."));
        renameSync(native,moved);
        await another();
    }
    step("the running owner opens terminals while node-pty is replaced, missing or moved");
    const address = server().url, took = await restart("9.0.2");
    assert.equal(server().identity.pid === first.pid,false);
    assert(first.exitCode === null,"the process in the user's terminal stays");
    state = await need("systemState");
    assert.deepEqual([owner(),state.owner.release,state.update,state.sessions.map(s => s.id)],[holder,"9.0.1",undefined,[one.id]]);
    await read(one,10);
    assert(alive(one.pid));
    await another();
    step("updated 9.0.1 to 9.0.2 in " + took + " ms, same shell, same owner, no output lost, " + (server().url === address ? "same address" : "new address"));

    const finished = await shell("echo IMPORTANT-$((40+2)); exit\r");
    await until(async () => (await need("systemState")).ended === 1,"end of the second shell");
    await need("sessionStop",{project:folder,id:one.id,client});
    await restart("9.0.2");
    const kept = await need("sessionRead",{project:folder,id:finished.id,client,after:0,wait:0});
    assert(kept.data.includes("IMPORTANT-42"));
    assert.equal(owner(),holder);
    one = await shell();
    await read(one,3);
    step("a restart keeps the output of a finished shell");

    await install(versions["9.0.3"]);
    await announced("9.0.3");
    const id = server().id, held = await ask("systemRestart",{requestId:randomUUID()});
    assert.deepEqual([held.status,held.value.code,held.value.details.reason,held.value.details.sessions.map(s => s.id)],[409,"held","sessions",[one.id]]);
    await read(one,3);
    assert.deepEqual([server().id,owner()],[id,holder]);
    step("an update that cannot reach the shell waits and names it");
    await helpers(false);
    // Confirmed now, so it has to run after the restart without another question.
    const {encodePackage} = await import(join(source,"dist/extension/adapters/copies.js")), upload = randomUUID();
    await need("extensionUpload",{upload,index:0,data:encodePackage(Object.entries({
        "ccc-extension.json":JSON.stringify({manifest:1,id:"test.late",name:"Late",version:"1.0.0",sdk:"1.0",main:"main.mjs",capabilities:["queries"],permissions:[]}),
        "main.mjs":'export function activate(context) { context.register("queries",{id:"late",run:async () => 42}); }'}).map(([path,text]) => ({path,bytes:Buffer.from(text)})))});
    const late = () => need("extensionList").then(l => l.extensions.find(e => e.id === "test.late"));
    await need("extensionInstallFile",{upload,name:"late.cccext"});
    const early = await ask("extensionApprove",{extension:"test.late",revision:(await late()).waiting.revision,permissions:[]});
    assert.deepEqual([early.status,early.value.code,(await late()).state],[409,"restart-needed","failed"]);
    if (page) {
        await page.locator("#settings").click();
        await page.locator("[data-section=extensions]").click();
        const card = page.locator(".ext article").filter({hasText:"Late"});
        await card.getByText("서버를 다시 시작한 뒤").waitFor({timeout:8000});
        await card.getByRole("button",{name:"켜기"}).click();
        await until(async () => await card.getByText("처리 중…").count() === 0 && await card.getByRole("button",{name:"켜기"}).isEnabled(),"another try");
    }
    step("programs of an incompatible update ask for the restart, code steps go on");
    await need("sessionStop",{project:folder,id:one.id,client});
    await until(() => !alive(one.pid),"shell end");
    await restart("9.0.3");
    assert(!alive(holder),"the earlier owner ended with nothing left to hold");
    one = await shell();
    await read(one,3);
    state = await need("systemState");
    assert.deepEqual([state.owner.release,state.owner.protocol],["9.0.3",2]);
    await helpers(true);
    await until(async () => (await late()).state === "running","extension confirmed before the restart");
    assert.deepEqual([(await late()).problem,(await ask("extensionQuery",{extension:"test.late",query:"late"})).value.value],[undefined,42]);
    step("after the shell ended the update and a new owner took over, and the extension works again");

    await install(versions["9.0.4"]);
    await announced("9.0.4");
    const refused = async (reason, what) => {
        const {status,value} = await ask("systemRestart",{requestId:randomUUID()});
        assert.deepEqual([status,value.details?.reason],[409,reason],what);
    };
    for (const part of ["dist/project","dist/web/assets","dist/terminal/composition/owner-process.js","../node-pty"]) {
        renameSync(join(installed,part),at("aside"));
        await refused("broken",part);
        renameSync(at("aside"),join(installed,part));
    }
    await read(one,3);
    step("a damaged installation is refused while the server and shell continue");

    await need("projectRename",{project:folder,name:"renamed"});
    const projects = join(home,".ccc/server/projects.json"), saved = json(projects);
    assert.equal(saved.version,2);
    await need("sessionStop",{project:folder,id:one.id,client});
    one = await shell();
    await install(versions["9.0.1"]);
    await announced("9.0.1");
    await refused("state-newer","newer project list");
    await read(one,3);
    step("going back is refused if the earlier version cannot read the saved data");
    await need("sessionStop",{project:folder,id:one.id,client});
    writeFileSync(projects,JSON.stringify({...saved,version:1}));
    await restart("9.0.1");
    one = await shell();
    await read(one,3);
    step("going back to the earlier version works the same way");

    const last = server().identity.pid, ended = once(first,"exit");
    process.kill(-first.pid,"SIGINT"); // Ctrl+C reaches the whole group
    await ended;
    await until(() => !alive(last),"server end");
    assert(alive(one.pid) && !server(),"stopping the server keeps the shell");
    const second = await serve();
    await open();
    await read(one,5);
    await need("sessionStop",{project:folder,id:one.id,client});
    const asked = await run(join(app,"node_modules/.bin/ccc"),["agent","serve"],{cwd:home,env});
    assert(asked.stdout.includes(server().url) && !asked.stdout.includes("was added"));
    assert.equal((await need("projectList")).projects.length,1);
    step("asking for the address in the home folder does not add it");

    process.kill(owner(),"SIGTERM"); // It holds nothing, but an open page keeps it.
    await until(() => !owner(),"end of the empty owner");
    for (const part of ["dist","dist/terminal/composition/owner-process.js"]) {
        renameSync(join(installed,part),at("aside"));
        const {status,value} = await begin();
        assert.deepEqual([status,value.code],[409,"restart-needed"],part);
        if (page) {
            await page.keyboard.press("Escape");
            await page.getByLabel("에 새 세션").first().click();
            await page.locator("dialog select[name=runtime]").selectOption("shell");
            await page.locator("dialog select[name=environment]").selectOption("local");
            await page.locator("dialog button[type=submit]").click();
            await page.locator("dialog").getByText("서버를 다시 시작해야 합니다").waitFor({timeout:8000});
            await page.keyboard.press("Escape");
        }
        renameSync(at("aside"),join(installed,part));
    }
    step("while the installed files are missing a first shell asks for the restart");
    await install(versions["9.0.3"]);
    await announced("9.0.3");
    for (let i = 0; i < 2; i++) {
        const {status,value} = await begin();
        assert.deepEqual([status,value.code],[409,"restart-needed"]);
    }
    assert.equal((await need("systemState")).owner.state,"incompatible");
    await restart("9.0.3");
    one = await shell();
    await read(one,3);
    step("without an owner a new shell asks for the restart, and works after it");

    second.kill("SIGKILL");
    await once(second,"exit");
    const orphan = server().identity.pid;
    await restart("9.0.3");
    assert(alive(orphan) && server().identity.pid !== orphan,"the server took the role of its lost parent");
    await read(one,3);
    step("a restart works although the first process was killed");

    const running = server().identity.pid;
    await need("systemRestart",{requestId:randomUUID()});
    process.kill(running,"SIGTERM");
    await until(() => !alive(running) && !alive(orphan),"end after the stop");
    assert(!server() && alive(one.pid));
    const third = await serve();
    await open();
    await read(one,3);
    await need("systemRestart",{requestId:randomUUID()});
    third.kill("SIGTERM");
    await until(() => third.exitCode !== null,"end of the first server");
    assert.deepEqual([third.exitCode,server()],[0,undefined]);
    step("a stop right after a restart request wins");
    const fourth = await serve();
    await need("sessionStop",{project:folder,id:one.id,client});
    fourth.kill("SIGTERM");
    await once(fourth,"exit");
    assert(!existsSync(join(home,"Library")),"nothing starts at login unless the user asks for it");
    step("Ctrl+C stops the server, the next ccc agent serve finds the shell again");
    console.log("PASS system-install");
} catch (error) {
    try { console.error("owner.log: " + readFileSync(join(home,".ccc/server/pty/owner.log"),"utf8").slice(-2000)); } catch { /* no owner yet */ }
    throw error;
} finally {
    await browser?.close();
    const {pid} = server()?.identity ?? {};
    for (const child of started) if (child.exitCode === null) child.kill("SIGKILL");
    for (const id of [pid,owner()]) if (id && alive(id)) process.kill(id,"SIGTERM");
    await until(() => !owner() || !alive(owner()),"owner end",8000).catch(() => undefined);
    registry.close();
    registry.closeAllConnections();
    rmSync(root,{recursive:true,force:true,maxRetries:5});
}
