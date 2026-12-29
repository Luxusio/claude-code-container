// One panel of the page with a stand-in for the server.
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild-wasm";
import { pageStyles } from "../../lib/page-styles.mjs";

async function serverReads() {
    const built = await build({
        stdin:{
            contents:`import { features } from "./src/server/composition/features.ts";
import { createPageFeature } from "./src/web/presentation/feature.ts";
import { createFileFeature } from "./src/files/presentation/feature.ts";
import { requestKinds } from "./src/server/presentation/api.ts";
const nothing = new Proxy(() => undefined,{apply:() => nothing,get:(_t,k) => k === Symbol.toPrimitive ? () => "" : k === "then" ? undefined : nothing});
export const reads = [...requestKinds([createPageFeature(),createFileFeature,...features].map(create => create(nothing))).entries()].filter(([,k]) => k === "reading").map(([name]) => name);`,
            resolveDir:".",
            loader:"ts",
        },
        bundle:true,write:false,platform:"node",format:"cjs",packages:"external",target:"es2022",logLevel:"error",
        define:{"import.meta.url":JSON.stringify(pathToFileURL(join(process.cwd(),"src/server/composition/features.ts")).href)},
    });
    const home = mkdtempSync(join(tmpdir(),"ccc-panel-reads-"));
    const prevHome = process.env.HOME, prevUser = process.env.USERPROFILE, prevTest = process.env.CCC_TEST_HOME;
    process.env.HOME = process.env.USERPROFILE = process.env.CCC_TEST_HOME = home;
    try {
        const mod = {exports:{}};
        new Function("require","module","exports",built.outputFiles[0].text)(createRequire(import.meta.url),mod,mod.exports);
        return mod.exports.reads;
    } finally {
        if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
        if (prevUser === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prevUser;
        if (prevTest === undefined) delete process.env.CCC_TEST_HOME; else process.env.CCC_TEST_HOME = prevTest;
        rmSync(home,{recursive:true,force:true});
    }
}

/** Runs in the page. `held` has what the server was asked and has not answered. */
const entry = readList => `
import { createChange } from "./web/app/change";
import { aboutOf, RequestError } from "./web/app/contract";
import { explain } from "./web/app/errors";
import "./web/app/messages";
import "./web/ui/contrast.css";
import { createHost } from "./web/app/host";
import { setPage } from "./web/app/page";
import { mountPluginView } from "./web/plugins/view";
import { connectFolder, createLoose, createProject, createSession } from "./web/sessions/create";
import { contextMenu } from "./web/ui/context";
import { panels } from "./web/app/panels";
import { workspacePanels } from "./web/app/workspace";
import { openTerminal } from "./web/terminal/terminal";
import { createSurface } from "./web/terminal/surface";
import { createTalk } from "./web/talk/view";
import { createStore } from "./web/app/store";
import { homes } from "./web/home/homes";
import { createProjectTalk } from "./web/threads/view";
import { h } from "./web/ui/element";
import { leaveDialog, notice, toast } from "./web/ui";

const calls = [], said = [], failures = [], named = [], listeners = new Set(), rules = new Map(), opened = [], connected = new Set(), drawn = new Set();
let number = 0;
const problem = ({code = "refused",text = "안 됩니다.",kind = "state",uncertain = false,details},action,params) => new RequestError(code,text,details,{kind,uncertain,action,about:aboutOf(params)});
function send(action,params = {},signal) {
    const call = {number:++number,action,params:JSON.parse(JSON.stringify(params))};
    calls.push(call);
    return new Promise((done,failed) => {
        Object.assign(call,{done,failed:how => failed(problem(how,action,params))});
        signal?.addEventListener("abort",() => { call.gone = true; failed(new RequestError("aborted","요청을 취소했습니다.")); });
        if (signal?.aborted) failed(new RequestError("aborted","요청을 취소했습니다."));
        const rule = rules.get(action);
        if (!rule || rule.held) { call.open = true; return; }
        if (rule.failure) return failed(problem(rule.failure,action,params));
        done(structuredClone(typeof rule.answer === "function" ? rule.answer(call.params) : rule.answer));
    });
}
const say = text => { said.push(text); };
const fail = (error,more = {}) => {
    const shown = explain(error,more.about,more.why);
    if (!shown) return;
    failures.push(more.why ?? shown.text ?? String(error));
    named.push(more.about);
    if (more.go || more.key || more.onTold) {
        let close = () => undefined;
        const steps = [...(more.go ? [{...more.go,run() { if (!leaveDialog(made)) return; close(); return more.go.run(); }}] : [])];
        const made = notice(shown,{next:steps});
        close = toast(made,{stay:true,key:more.key ?? shown.incident ?? shown.kind + shown.text});
        more.onTold?.(close);
    }
};
const reads = new Set(${JSON.stringify(readList)});
const app = {request:send,say,failed:fail,sessionName:(project,id) => store.session(project,id)?.title,confirm:async question => { said.push("? " + question.title); globalThis.t.questions.push(question.text); return globalThis.t.agrees; },select:scope => opened.push(["select",scope]),
    open:(panel,scope,options) => opened.push(options ? [panel,scope,options] : [panel,scope]),onEvents(types,handle) { const one = {types,handle}; listeners.add(one); return () => listeners.delete(one); },
    change:createChange({send,isRead:action => reads.has(action),allow:async () => false,failed:fail,say,projectName:id => id,tell(content,key) {
        said.push(content.text);
        const {next,...rest} = content;
        let close = () => undefined;
        const made = notice(rest,{next:next && {label:next.label,data:next.data,run() {
            if (!leaveDialog(made)) return;
            close();
            return next.run();
        }}});
        close = toast(made,{stay:true,key});
    }})};
let isOnline = true;
const connection = {request:send,start() {},reachable:async () => true,online:() => isOnline,onChange(listener) { connected.add(listener); return () => connected.delete(listener); },
    file:(project,name,blob,signal) => send("file",{project,name},signal)};
let state = {projects:[],sessions:[],options:{defaultTool:"claude",missing:[]}};
let shownHome = {elsewhere:[]};
const store = {home:() => shownHome,setHome(next) { shownHome = next; },rows:() => ({active:[],archived:[]}),projects:() => state.projects,project:id => state.projects.find(p => p.id === id),sessions:id => state.sessions.filter(s => s.project === id),
    session:(project,id) => state.sessions.find(s => s.project === project && s.id === id),scope:() => state.scope ?? {},view:() => state.view ?? {page:"home"},listed:() => state.listed ?? "read",visits:() => state.visits ?? 0,known:() => true,
    load:async () => undefined,loadSessions:async () => undefined,loadOptions:async () => state.options,add() {},put() {},on(listener) { drawn.add(listener); return () => drawn.delete(listener); },options:() => state.options};
const terminal = {request:send,image:async () => ({path:""}),client:"c",ended() {}};
const shared = {app,connection,terminal,newSession() {},open:(panel,scope) => opened.push(scope ? [panel,scope] : [panel]),failed:fail};
setPage({...shared,store});
let host, talk, real, dock;
const root = document.getElementById("panel");
globalThis.t = {calls,said,failures,named,opened,questions:[],agrees:true,
    state(next) { state = {...state,...next}; },
    online(on) { isOnline = on; for (const listener of [...connected]) listener({online:on,replaced:false}); },
    /** The page has read its list of projects. */
    projects() { for (const listener of [...drawn]) listener(); },
    /** The panels hear that the state is another one. */
    changed() { for (const listener of [...drawn]) listener(); },
    /** What it answers from now on. A text that begins with "=>" is a function of the question. */
    on(action,rule) { rules.set(action,typeof rule.answer === "string" && rule.answer.startsWith("=>") ? {answer:new Function("asked","return " + rule.answer.slice(2))} : rule); },
    answer(number,value) { const call = calls.find(c => c.number === number); call.open = false; call.done(value); },
    fail(number,how) { const call = calls.find(c => c.number === number); call.open = false; call.failed(how); },
    tell(type,event = {},gap = false) { for (const {types,handle} of [...listeners]) if (types.some(t => t === type || t.endsWith("*") && type.startsWith(t.slice(0,-1)))) handle([{sequence:1,at:Date.now(),type,...event}],gap); },
    async panel(id,scope) { host = createHost([...panels,...workspacePanels].find(p => p.id === id),root,app,scope); host.setVisible(true); await host.ready; },
    /** Another panel below the first, for two that work together. */
    async beside(id,scope) {
        const area = h("div"), other = createHost([...panels,...workspacePanels].find(p => p.id === id),area,app,scope);
        root.style.bottom = "50%";
        area.style.cssText = "position:fixed;inset:50% 0 0";
        document.body.append(area);
        other.setVisible(true);
        await other.ready;
    },
    /** The menu of the page above the panel asks for this. */
    edit:() => homes().edit(),
    newHome() { void import("./web/home/setup").then(({newHome}) => newHome(app)); },
    /** What the plus button beside its name offers. */
    add(label) { homes().additions()().find(i => i.label === label).run(); },
    /** Puts a widget on the home that is shown. */
    put(id) { homes().save(send,doc => ({...doc,widgets:[...doc.widgets,{id,type:"ccc.usage",rect:[0,0,3,3]}]})).catch(error => fail(error)); },
    scope:scope => host.setScope(scope), visible:on => host.setVisible(on), close:() => host.dispose(), dirty:() => (host ?? talk).dirty(),
    /** The list on the left, over the real store. */
    async sidebar() {
        const {createSidebar} = await import("./web/app/sidebar");
        real = createStore({request:send,online:() => true},{on:app.onEvents},fail);
        setPage({...shared,store:real});
        root.append(createSidebar(app,real,{newProject() {},newSession() {}}).root);
        await real.load();
    },
    go(view) { real.show(view); },
    /** The settings page at its general section, over the real store. */
    async settings() {
        real = createStore({request:send,online:() => true},{on:app.onEvents},fail);
        setPage({...shared,store:real});
        real.show({page:"settings"});
        host = createHost({id:"settings",load:() => import("./web/app/settings")},root,app,{});
        host.setVisible(true);
        await host.ready;
    },
    toast(text) { toast(text,{stay:true}); },
    pluginView(plugin,scope) { host = mountPluginView(root,app,{plugin,view:"v",title:"화면"},scope); host.setVisible(true); },
    /** One terminal on its own. */
    terminal(session) {
        const one = openTerminal({project:"p",id:session},terminal,true);
        one.root.style.flex = "1";
        root.append(one.root);
        one.root.hidden = false;
        one.setVisible(true);
    },
    /** The terminal of a session with what is said about it. */
    surface(session) {
        const one = createSurface(app), place = h("div",{class:"term"},...one.nodes);
        root.append(place);
        one.show(session);
        one.setVisible(true);
    },
    /** The middle of the session screen, which is no panel that somebody opens. */
    async middle(scope) { host = createHost({id:"session",title:"대화",load:() => import("./web/sessions/view")},root,app,scope); host.setVisible(true); await host.ready; },
    /** What a session works on, in the heading. */
    async taskLine(at) { const line = (await import("./web/tasks/line")).createTaskLine(app); root.append(line.root); line.show(at); line.setVisible(true); },
    newSession(id,like) { void createSession(app,id,like); },
    newLoose() { void createLoose(app); },
    newProject() { void createProject(app); },
    relink(id,checkout) { void connectFolder(app,store.project(id),checkout); },
    /** A button with a menu of its own, as in every list. */
    row() { const own = h("button",{},"줄"); root.append(contextMenu(h("div",{},own),() => [{label:"이름 바꾸기",run() {}}])); own.focus(); },
    /** The bell beside the name of the app. What it says comes with its kind. */
    async bell() { root.append((await import("./web/app/attention")).noticeSwitch({...app,say:(text,kind = "info") => say(kind + ": " + text)},real)); },
    /** What the page does before it opens its list of commands. */
    async leaveMenu() { (await import("./web/app/keyboard")).leaveMenu(); },
    /** The free arrangement, with panels that have nothing in them. \`unsaved\`: what would be lost with one of them. */
    async dock(ids,unsaved = {}) {
        const {mountDock} = await import("./web/app/dock"), area = h("div",{id:"docks"}), enlarged = [], apps = {}, scopes = {}, beforeClose = {}, closeQuestion = {};
        const empty = id => async () => ({mount:(_root,ownApp,first) => { apps[id] = ownApp; scopes[id] = first; return {setVisible() {},setScope(s) { scopes[id] = s; },dispose() {},enlarged(large) { enlarged.push([id,large]); },beforeClose:() => beforeClose[id]?.(),closeQuestion:() => closeQuestion[id]?.(),dirty:() => id in unsaved,unsaved:() => unsaved[id]}; }});
        area.style.flex = "1";
        root.append(area);
        dock = mountDock(area,app,ids.map(id => ({id,title:id,place:"right",load:empty(id)})),() => undefined);
        globalThis.t.dockEnlarged = enlarged;
        globalThis.t.dockApps = apps;
        globalThis.t.dockScopes = scopes;
        globalThis.t.dockUnsaved = unsaved;
        globalThis.t.dockBeforeClose = beforeClose;
        globalThis.t.dockCloseQuestion = closeQuestion;
        await dock.restore();
        dock.show({project:"p",checkout:"c1"},false);
    },
    dockOpen(id,at) { dock.open(id,at); },
    dockShow(at,front = false) { dock.show(at,front); },
    askInstall(tool) { void import("./web/sessions/install").then(m => m.askInstall(app,tool)); },
    async toolbar(items) {
        const {createToolbar} = await import("./web/app/toolbar");
        const {dismissFloats} = await import("./web/ui/molecules/float");
        let target = "p1\\0s1";
        const ran = [];
        const bar = createToolbar([],{open() {},reset() {},target:() => target,session:() => items.map(label => ({label,run() { ran.push(label + ":" + target); }}))});
        bar.root.hidden = false;
        root.append(bar.root);
        globalThis.t.toolbarRan = ran;
        globalThis.t.setTarget = next => { target = next; };
        globalThis.t.dismiss = () => dismissFloats();
    },
    /** The conversation of a session is a part of the session screen and no panel. */
    talk() { talk = createTalk(app,{terminal() {},changed() {}}); root.append(talk.root); },
    /** The conversations of a project, also a part of it. */
    threads(id) { if (!talk) { talk = createProjectTalk(app,() => h("div")); root.append(talk.root); talk.setVisible(true); } talk.show(store.project(id),true); },
    /** The project page in its own panel, with the folders and settings of the project. */
    async project(id) { host = createHost({id:"session",load:() => import("./web/sessions/view")},root,app,{project:id}); host.setVisible(true); await host.ready; },
    talkOf(project,id,shown = true) { talk.setVisible(true); talk.show(store.session(project,id),shown); }};
`;

export async function openPanels(browser) {
    const common = {bundle:true,write:false,target:"es2022",logLevel:"error"};
    const readList = await serverReads();
    const script = await build({...common,stdin:{contents:entry(readList),resolveDir:".",loader:"ts"},platform:"browser",format:"iife",plugins:[pageStyles]});
    const style = await build({...common,entryPoints:["web/app/app.css"]});
    const html = `<!doctype html><html lang="ko"><meta charset="utf-8"><style>${style.outputFiles[0].text}</style><div id="panel" style="position:fixed;inset:0;display:flex;flex-direction:column"></div></html>`;
    return async () => {
        const page = await browser.newPage({viewport:{width:1200,height:800}}), errors = [];
        page.setDefaultTimeout(5000);
        page.on("pageerror",error => errors.push(error.message));
        // A page of this computer, because ids are made only on a safe page.
        await page.route("http://localhost/**",route => route.fulfill({contentType:"text/html",body:html}));
        await page.goto("http://localhost/");
        await page.addScriptTag({content:script.outputFiles[0].text});
        const t = name => (...given) => page.evaluate(([to,all]) => globalThis.t[to](...all),[name,given]);
        /** What was asked with this name, the earliest first. */
        const calls = action => page.evaluate(wanted => globalThis.t.calls.filter(c => c.action === wanted).map(({number,params,open,gone}) => ({number,params,open:!!open,gone:!!gone})),action);
        return {page,errors,calls,...Object.fromEntries(["state","online","on","answer","fail","tell","panel","edit","add","put","scope","visible","close","dirty","talk","talkOf","threads","project","sidebar","go","toast","pluginView","terminal","newSession","newLoose","newProject","relink","row","dock","dockOpen","dockShow","askInstall","toolbar","settings","leaveMenu","bell","beside","projects","newHome","changed","surface","middle","taskLine"].map(name => [name,t(name)])),
            said:() => page.evaluate(() => globalThis.t.said), failures:() => page.evaluate(() => globalThis.t.failures), opened:() => page.evaluate(() => globalThis.t.opened),
            /** What the failures were said to be about. */
            named:() => page.evaluate(() => globalThis.t.named),
            agrees:yes => page.evaluate(value => { globalThis.t.agrees = value; },yes),
            /** The next one that waits for its answer. */
            async open(action,at = 0) {
                await page.waitForFunction(([wanted,which]) => globalThis.t.calls.filter(c => c.action === wanted && c.open && !c.gone).length > which,[action,at]);
                return (await calls(action)).filter(c => c.open && !c.gone)[at];
            },
            /** Presses with the mouse, and news of the server is drawn in the middle of it. `asked`: what is read then. */
            async slowly(control,news,asked) {
                const {x,y,width,height} = await control.boundingBox(), before = (await calls(asked)).length;
                await page.mouse.move(x + width / 2,y + height / 2);
                await page.mouse.down();
                await news();
                await page.waitForFunction(([wanted,count]) => { const all = globalThis.t.calls.filter(c => c.action === wanted); return all.length > count && all.every(c => !c.open); },[asked,before]);
                await this.settle();
                await page.mouse.up();
                await this.settle();
            },
            /** Until everything that was answered is drawn. */
            settle:() => page.evaluate(() => new Promise(done => { setTimeout(() => requestAnimationFrame(() => done()),30); }))};
    };
}
