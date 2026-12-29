import { app, BrowserWindow, dialog, nativeTheme, powerMonitor, screen, session, shell } from "electron";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { userEnvironment, type Environment } from "./environment.js";
import { chrome, joinTitleBar } from "./chrome.js";
import { preparedContainers, stopPrepared } from "./containers.js";
import { tell as show, unseen } from "./dialogs.js";
import { applicationMenu, contextMenu, zoom } from "./menu.js";
import { followFocus, shownPage, type ShownPage } from "./page.js";
import { runtime, type Programs } from "./program.js";
import { prepareRemoval, removal } from "./removal.js";
import { request, retireTerminals, sessionsOf, StartError, userServer, type Address, type Session, type State } from "./server.js";

const name = "CCC";
const files = runtime(process.resourcesPath,join(process.env.LOCALAPPDATA || join(homedir(),"AppData","Local"),"CCC","runtime"));
let programs: ReturnType<typeof files.ready> | undefined;
/** A copy that failed, for example on a full disk, is tried again with the next start of a server. */
const ready = () => programs ??= files.ready().catch(error => { programs = undefined; throw error; });
const data = (file: string) => join(app.getPath("userData"),file);
const log = () => data("server.log");

let own: ReturnType<typeof userServer>;
let window: BrowserWindow | undefined;
/** Of `window`. */
let view: ShownPage | undefined, resize: ReturnType<typeof zoom> | undefined;
let address: Address | undefined;
let environment: Promise<Environment> | undefined;
let quitting = false, asking = false, again = false;
/** It asks the server for sessions, and ends if there are none. */
let looking = false;
/** macOS logs the user out or turns off. An app that asks something then, or cancels its end, stops that. */
let systemEnds = false;
let systemEndsAt = 0;
/** Somebody works here again a while after that, so another app has stopped it. During it windows also come to the front by themselves. */
const systemStays = () => { if (Date.now() - systemEndsAt > 20000) systemEnds = false; };
/** How often the user chose to go on editing instead of leaving the page. */
let stays = 0;

const tell = (options: Electron.MessageBoxOptions) => show(window && !window.isDestroyed() ? window : undefined,options);
const originOf = (url: string) => { try { return new URL(url).origin; } catch { return ""; } };
const isPage = (url: string) => address !== undefined && [originOf(address.url),...address.origins ?? []].includes(originOf(url));

/** Asked once for each start of a server, because the user may have changed the shell files. */
async function shellEnvironment() {
    const {env,failed} = await userEnvironment((await ready()).node);
    if (failed) void tell({type:"warning",message:"터미널 설정을 읽지 못했습니다",
        detail:"claude, codex, docker를 찾지 못할 수 있습니다. 셸 설정을 확인한 뒤 CCC를 다시 여세요.\n\n" + failed,buttons:["확인"]});
    return env;
}

let finding: Promise<void> | undefined, tidied = false;
/** Finds or starts the server and shows its page. A page that is open finds a new server on the same port by itself, and
 *  loading it again would lose what was typed. */
const connect = () => finding ??= (async () => {
    for (;;) try {
        const found = await own.find(() => environment ??= shellEnvironment());
        address = found;
        // Not if another CCC serves: then no server of this build has shown yet that it starts, and the earlier one may still be needed.
        if (!tidied && found.build === files.build) { tidied = true; void own.state(found).then(state => sessionsOf(state) === "none" ? files.tidy() : undefined).catch(() => undefined); }
        if (window && !window.isDestroyed() && (view?.failed() || !isPage(window.webContents.getURL()))) {
            const before = stays;
            // The page with the changes stays. That is what the user chose and no failure.
            await window.loadURL(found.url).catch(error => { if (stays === before) throw error; });
        }
        return;
    } catch (error) {
        // The next try looks at the programs again.
        environment = programs = undefined;
        if (quitting) return;
        const response = await tell({type:"error",message:error instanceof StartError ? error.message : "CCC 화면을 열지 못했습니다.",
            detail:(error instanceof StartError ? error.log : (error as Error).message) || undefined,buttons:["다시 시도","종료"],defaultId:0,cancelId:1});
        if (response === 1) { await end(); return; }
    }
})().finally(() => { finding = undefined; environment = undefined; });

let watching = false;
/** One look at a time. A look that waits longer than the next one takes would judge a server that is gone already. */
async function watch() {
    if (watching) return;
    watching = true;
    try { await look(); } finally { watching = false; }
}
/** Notices a server that ended, a page that could not be loaded, or one that took over at another address. */
async function look() {
    if (finding || quitting || asking || !address) return;
    const {address:now,gone} = own.look();
    if (now) {
        // The page may have been loaded again while no server was there.
        if (now.id !== address.id || view?.failed()) await connect();
        return;
    }
    if (!gone) return;
    // `ccc agent serve` or an update may be about to start the next one.
    await new Promise(done => setTimeout(done,5000));
    if (!own.look().gone || quitting || asking || finding) return;
    let response: number;
    asking = true;
    try {
        response = await tell({type:"warning",message:"CCC 서버가 꺼졌습니다",detail:"열려 있던 터미널은 계속 실행됩니다. 서버를 시작하면 이어집니다.",buttons:["서버 시작","CCC 종료"],defaultId:0,cancelId:0});
    } finally { asking = false; }
    // The user may close the window or quit while the server starts.
    if (response === 1) await end(); else { reopen(); await connect(); }
}

interface Bounds { x?: number; y?: number; width: number; height: number; zoom?: number; maximized?: boolean }
function savedBounds(): Bounds {
    const usual = {width:1360,height:880};
    try {
        const saved = JSON.parse(readFileSync(data("window.json"),"utf8")) as Required<Bounds>;
        if (![saved.x,saved.y,saved.width,saved.height].every(Number.isSafeInteger)) return usual;
        // The display it was on may be gone.
        const {workArea:area} = screen.getDisplayMatching(saved);
        const visible = saved.x < area.x + area.width - 80 && saved.x + saved.width > area.x + 80 && saved.y >= area.y - 10 && saved.y < area.y + area.height - 80;
        return visible ? saved : usual;
    } catch { return usual; }
}

/** For a user who opens CCC. While it is about to end without a question, it opens again after that. */
function open() { if (quitting || looking || asking && !window) again = true; else openWindow(); }
/** The end that this waited for was cancelled. */
function reopen() { if (again && !quitting) { again = false; openWindow(); } }
function openWindow() {
    if (window && !window.isDestroyed()) {
        if (unseen) return;
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
        return;
    }
    const dark = nativeTheme.shouldUseDarkColors, bounds = savedBounds();
    const shown = window = new BrowserWindow({...bounds,minWidth:640,minHeight:420,title:name,...chrome(dark),
        ...(unseen ? {show:false,opacity:0,focusable:false} : {}),backgroundColor:dark ? "#181819" : "#fdfdfe",webPreferences:{backgroundThrottling:!unseen,contextIsolation:true,sandbox:true,nodeIntegration:false,
            // Without the checker of macOS, Chromium would load a dictionary from Google at the first start.
            spellcheck:process.platform === "darwin"}});
    if (unseen) { shown.setIgnoreMouseEvents(true); shown.showInactive(); }
    // With a scaled display Windows makes a window without a title bar a little larger than asked for, more with every start.
    if (bounds.x !== undefined) shown.setBounds({x:bounds.x,y:bounds.y,width:bounds.width,height:bounds.height});
    if (bounds.maximized && !unseen) shown.maximize();
    view = shownPage(shown.webContents);
    followFocus(shown.webContents,view,openWindow);
    const bar = joinTitleBar(shown,view);
    const change = resize = zoom(shown,bounds.zoom ?? 0,bar.zoomed);
    contextMenu(shown,() => shell.showItemInFolder(log()),change);
    // On Windows and Linux the X is leaving. The questions about it belong to this window: without one they can open behind other programs.
    shown.on("close",event => { if (process.platform !== "darwin" && !systemEnds && !stayed && !quitting) { event.preventDefault(); void quit(); } });
    shown.on("close",event => { if (event.defaultPrevented) return; try { writeFileSync(data("window.json"),JSON.stringify({...shown.getNormalBounds(),zoom:shown.webContents.getZoomLevel(),maximized:shown.isMaximized()})); } catch { /* only a convenience */ } });
    shown.on("closed",() => { if (window === shown) window = view = resize = undefined; });
    const {webContents:page} = shown;
    // The page asks this if a file has unsaved changes. Electron would keep the window open without a word.
    page.on("will-prevent-unload",event => {
        const leave = dialog.showMessageBoxSync(shown,{type:"warning",message:"저장하지 않은 변경 사항이 있습니다",detail:"지금 닫으면 변경 사항이 사라집니다.",buttons:["계속 편집","저장하지 않고 닫기"],defaultId:0,cancelId:0}) === 1;
        if (leave) event.preventDefault();
        else { stays++; systemEnds = false; stayed?.(); }
    });
    // The page may start programs of this user, so nothing else ever loads in its window.
    page.on("will-navigate",event => { if (!isPage(event.url)) { event.preventDefault(); external(event.url); } });
    page.setWindowOpenHandler(({url}) => { external(url); return {action:"deny"}; });
    page.on("render-process-gone",(_event,{reason}) => { if (reason !== "clean-exit" && address) void page.loadURL(address.url).catch(() => undefined); });
    void shown.loadFile(join(app.getAppPath(),"start.html")).then(connect);
}
function external(url: string) { if (/^https?:\/\//i.test(url) && !isPage(url)) void shell.openExternal(url); }

let stayed: (() => void) | undefined;
/** False if the user goes on editing. */
function closeWindow() {
    const closing = window;
    if (!closing || closing.isDestroyed()) return Promise.resolve(true);
    return new Promise<boolean>(done => {
        const finish = (closed: boolean) => { stayed = undefined; done(closed); };
        stayed = () => finish(false);
        closing.once("closed",() => finish(true));
        closing.close();
    });
}
/** Ends the app without a server to ask, unless the user goes on editing. The next look at the server asks again then. */
async function end() {
    const before = asking;
    asking = true;
    again = false;
    try { if (await closeWindow()) leave(); } finally { asking = before; }
}
function leave() {
    quitting = true;
    if (again) app.relaunch();
    app.exit(0);
}

async function endSessions(from: Address, sessions: Session[]) {
    const client = randomUUID();
    const results = await Promise.allSettled(sessions.map(async ({project,id}) => {
        await request(from,"sessionClaim",{project,id,client});
        await request(from,"sessionStop",{project,id,client});
    }));
    return sessions.filter((_,i) => results[i].status === "rejected");
}
const listed = (names: string[]) => names.slice(0,8).map(name => "• " + name).join("\n") + (names.length > 8 ? "\n외 " + (names.length - 8) + "개" : "");
const named = (sessions: Session[]) => listed(sessions.map(s => s.projectName + " · " + s.title));

/** Sessions belong to a process of their own and outlive this app. The user decides, and knows it. */
async function quit() {
    if (asking || quitting) return;
    asking = true;
    // From here on: somebody who opens CCC while its window is gone gets it back after the end.
    again = false;
    try {
        // The file of a server that crashed is still there.
        const at = own.look().address;
        let state: State | undefined;
        looking = true;
        // The window stays until this is known. A server that hangs keeps its sessions, so nobody has to wait for it.
        if (at) state = await Promise.race([own.state(at).catch(() => undefined),pause(5000).then(() => undefined)]);
        looking = false;
        let end = false;
        if (state?.sessions.length) {
            const {sessions} = state;
            const response = await tell({type:"question",message:"실행 중인 세션이 " + sessions.length + "개 있습니다",
                detail:named(sessions) + "\n\n계속 실행해 두면 CCC를 다시 열었을 때 그대로 이어집니다.",
                buttons:["계속 실행하고 종료","취소","세션도 끝내고 종료"],defaultId:0,cancelId:1});
            if (response === 1) return;
            end = response === 2;
        }
        if (at && sessionsOf(state) === "unknown" && await tell({type:"question",message:"실행 중인 세션이 있는지 확인하지 못했습니다",
            detail:"터미널을 관리하는 프로그램이 응답하지 않습니다. CCC를 종료해도 실행 중인 세션이 있으면 계속 실행되고, CCC를 다시 열면 이어집니다.",
            buttons:["종료","취소"],defaultId:0,cancelId:1}) === 1) return;
        if (!await closeWindow()) return;
        if (!state) own.giveUp();
        if (at && state && (end || sessionsOf(state) === "none")) {
            if (end) {
                const left = await endSessions(at,state.sessions);
                if (left.length) {
                    await tell({type:"warning",message:"끝내지 못한 세션이 있습니다",detail:named(left) + "\n\n이 세션과 CCC 서버는 계속 실행됩니다.",buttons:["확인"]});
                    return leave();
                }
            }
            if (own.mayStop(at,state)) await own.stop(at).catch(() => undefined);
        }
        leave();
    } finally { asking = looking = false; reopen(); }
}

/** For the uninstaller, which runs the app without a window. `--silent`: nobody is there to answer. */
async function remove() {
    let at: Address | undefined;
    const code = await prepareRemoval({inUse:files.inUse,endRest:files.endAll,cleaning:files.cleaning,pause,
        unfinished:process.argv.includes("--silent") ? undefined : async () => { await tell({type:"warning",message:"세션의 컨테이너나 기기가 계속 실행 중일 수 있습니다",
            detail:"끝낸 세션이 정해진 시간 안에 정리되지 않았습니다. CCC는 그대로 제거됩니다.\n\nDocker Desktop의 Containers 목록에서 이름이 ccc-로 시작하는 컨테이너를 중지하고, 켜져 있는 에뮬레이터나 가상 머신이 있으면 직접 끄세요.",buttons:["확인"]}); },
        state:async () => own.state(at = await own.find(() => shellEnvironment())),
        ask:process.argv.includes("--silent") ? undefined : async sessions => await tell({type:"warning",
            message:sessions.length ? "실행 중인 세션이 " + sessions.length + "개 있습니다" : "실행 중인 세션이 있는지 확인하지 못했습니다",
            detail:(sessions.length ? named(sessions) + "\n\nCCC를 제거하려면 이 세션을 끝내야 합니다."
                : "터미널을 관리하는 프로그램이 응답하지 않습니다. 지금 제거하면 실행 중인 세션이 있을 때 그 세션도 끝납니다. 확인하려면 취소한 뒤 CCC를 열어 세션 목록을 보세요.")
                + " 프로젝트 파일과 대화 기록은 지우지 않습니다.",
            buttons:["세션을 끝내고 제거","취소"],defaultId:1,cancelId:1}) === 0,
        end:sessions => endSessions(at!,sessions),
        prepared:ending => preparedContainers((action,params) => request(at!,action,params),new Set(ending.map(s => s.id))),
        askPrepared:process.argv.includes("--silent") ? undefined : async ({prepared,unknown}) => {
            const unsure = unknown.length ? "컨테이너가 켜져 있는지 확인하지 못한 곳:\n" + listed(unknown) + "\n제거한 뒤 Docker Desktop에서 이름이 ccc-로 시작하는 컨테이너를 확인하세요." : "";
            if (!prepared.length) return await tell({type:"warning",message:"실행 중인 컨테이너를 모두 확인하지 못했습니다",
                detail:unsure,buttons:["제거","취소"],defaultId:0,cancelId:1}) === 0 ? "leave" : "cancel";
            return (["stop","leave","cancel"] as const)[await tell({type:"question",message:"미리 켜 둔 컨테이너가 " + prepared.length + "개 실행 중입니다",
                detail:listed(prepared.map(p => p.name)) + "\n\nCCC를 제거해도 컨테이너는 저절로 멈추지 않습니다. 멈춰도 컨테이너와 그 안의 파일은 지우지 않습니다." + (unsure && "\n\n" + unsure),
                buttons:["멈추고 제거","켜 둔 채 제거","취소"],defaultId:0,cancelId:2})];
        },
        stopPrepared:prepared => stopPrepared(prepared,pause),
        stop:async () => { await own.stop(at!); await retireTerminals(); }}).catch(() => removal.busy);
    if (code === removal.ready) await files.forgetLogin();
    app.exit(code);
}

/** For the installer: everything that a first start would have to wait for. Changes nothing of the user. */
async function prepareStart() {
    try {
        const check = async ({node,server}: Programs) => new Promise<boolean>(done => { execFile(node,[server,"check"],{cwd:homedir(),timeout:60000,windowsHide:true},(_error,out) => done(out.trim() !== "")); });
        // Installing again repairs what does not run.
        if (!await check(await ready())) await check(await files.ready(true));
    } catch { /* the first start tries again, and says what is wrong */ }
    app.exit(0);
}

app.setName(name);
// The shortcut that the installer makes carries the same one. Windows joins notices and the button in the taskbar by it.
if (process.platform === "win32") app.setAppUserModelId("com.github.luxusio.ccc");
const removing = process.argv.includes("--remove"), closing = process.argv.includes("--quit");
if (unseen) app.setActivationPolicy?.("accessory");
if (process.argv.includes("--prepare")) void prepareStart();
// The app that is open hears of `--quit` through the attempt to get the lock.
else if (!app.requestSingleInstanceLock()) app.exit(removing ? removal.busy : 0);
else if (closing) app.exit(0);
else {
    app.on("second-instance",(_event,args) => {
        if (removing) return;
        // The installer waits for the end of this app. Its questions have to be seen.
        if (args.includes("--quit")) { again = false; if (window) openWindow(); void quit(); }
        else open();
    });
    app.on("before-quit",event => { if (!quitting && !systemEnds) { event.preventDefault(); void quit(); } });
    // On macOS an app stays without a window. On Windows closing it is leaving, and only a cancelled one opens it again.
    if (!removing) app.on("window-all-closed",() => { if (process.platform !== "darwin" && !asking) void quit().then(() => { if (!quitting) openWindow(); }); });
    app.on("activate",() => { systemStays(); if (!removing) open(); });
    app.on("browser-window-focus",systemStays);
    void app.whenReady().then(() => {
        // Comes before the request to quit. Sessions need no question: the server is not stopped here. Unsaved changes still ask.
        powerMonitor.on("shutdown",() => { systemEnds = true; systemEndsAt = Date.now(); });
        own = userServer({programs:ready,release:app.getVersion(),build:files.build,log:log(),note:data("server-id"),
            // Whatever version runs, removing CCC only needs it to end the sessions.
            mayReplace:async running => !removing && await tell({type:"question",message:"다른 CCC의 서버가 실행 중입니다",
                detail:(running === app.getVersion() ? "버전 번호는 " + running + "으로 같지만 이 앱과 다른 CCC가 시작한 서버입니다." : "실행 중인 버전은 " + running + ", 이 앱은 " + app.getVersion() + "입니다.") + " 이 앱의 버전으로 바꿔도 열려 있는 세션은 계속 실행됩니다.",
                buttons:["이 앱의 서버로 바꾸기","이번에는 그대로 사용"],defaultId:0,cancelId:1}) === 0,
            kept:(running,why) => void (removing || tell(why === "newer" ? {type:"warning",message:"실행 중인 CCC가 이 앱보다 새로워서 그대로 계속합니다",
                detail:(running === app.getVersion() ? "버전 번호는 " + running + "으로 같지만, " : "") + "저장된 데이터가 더 새로운 CCC의 것이라 이 앱의 서버로는 열 수 없습니다. 열려 있는 세션은 계속 실행됩니다. 더 새로운 CCC를 다시 설치하세요.",buttons:["확인"]} : {type:"warning",message:"이전 버전 " + running + "으로 계속합니다",
                detail:why === "sessions" ? "실행 중인 세션은 새 버전에서 이어갈 수 없습니다. 세션을 모두 끝내고 CCC를 종료한 뒤 다시 여세요."
                    : "새 버전이 시작할 수 있는지 확인하지 못했습니다. 세션을 끝내고 CCC를 종료한 뒤 다시 여세요.",buttons:["확인"]}))});
        const allowed = new Set(["notifications","clipboard-read","clipboard-sanitized-write"]);
        // The page of another computer stands in a frame of ours, under a name of its own. It may write to the clipboard and not read it: what the user copies elsewhere is not its business. Pasting needs no permission.
        const inPage = (around: string, url: string) => isPage(around) && /^http:\/\/ccc-page-[a-f0-9]{16}\.localhost:\d+$/.test(originOf(url));
        const may = (permission: string, url: string, around: string) => allowed.has(permission) && (isPage(url) || permission === "clipboard-sanitized-write" && inPage(around,url));
        session.defaultSession.setPermissionRequestHandler((page,permission,answer,{requestingUrl}) => answer(may(permission,requestingUrl,page.getURL())));
        session.defaultSession.setPermissionCheckHandler((_page,permission,origin,{embeddingOrigin = ""}) => may(permission,origin,embeddingOrigin));
        applicationMenu(name,{quit:() => void quit(),open:openWindow,server:() => { openWindow(); void connect(); },log:() => shell.showItemInFolder(log()),zoom:step => resize?.(step)});
        if (removing) return remove();
        openWindow();
        setInterval(() => void watch(),3000);
    });
}
