import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** Stand-in: Electron and the server of CCC. The real ones are in desktop/test. */
const electron: Record<string,unknown> = {}, server: Record<string,unknown> = {};

const real = process.platform, first = {id:"1",url:"http://127.0.0.1:1/a",identity:{pid:1}}, second = {id:"2",url:"http://127.0.0.1:2/b",identity:{pid:2}};
const settle = () => vi.advanceTimersByTimeAsync(0);
type Box = {message: string; buttons: string[]};
/** Everything that the app and its user do. `dirty`: the page has unsaved changes, `edits`: the user goes on editing. */
async function start(platform: string) {
    Object.defineProperty(process,"platform",{value:platform});
    const user = {dirty:false,edits:false}, boxes: (Box & {choose(button: string): Promise<void>})[] = [], unsaved = vi.fn(), windows: Window[] = [];
    class Window extends EventEmitter {
        gone = false; at = "";
        webContents = Object.assign(new EventEmitter(),{getURL:() => this.at,insertCSS:async () => "",executeJavaScript:() => new Promise(() => undefined),setWindowOpenHandler() { /* no other window */ },
            getZoomFactor:() => 1,getZoomLevel:() => 0,setZoomLevel() { /* the usual size */ }});
        constructor() { super(); windows.push(this); }
        /** As Electron does: the page is asked, and stays if nobody prevents that. */
        leaves() {
            let leaves = !user.dirty;
            if (!leaves) this.webContents.emit("will-prevent-unload",{preventDefault() { leaves = true; }});
            return leaves;
        }
        async loadURL(url: string) {
            if (!this.leaves()) throw new Error("ERR_ABORTED (-3) loading '" + url + "'");
            this.at = url;
            this.webContents.emit("did-navigate",{},url);
        }
        async loadFile() { this.at = "file:///start.html"; }
        close() {
            const event = {defaultPrevented:false,preventDefault() { this.defaultPrevented = true; }};
            this.emit("close",event);
            if (event.defaultPrevented || !this.leaves()) return;
            this.gone = true;
            this.emit("closed");
            if (windows.every(w => w.gone)) app.emit("window-all-closed");
        }
        isDestroyed() { return this.gone; }
        isMinimized() { return false; }
        isMaximized() { return false; }
        isFullScreen() { return false; }
        getNormalBounds() { return {}; }
        show() { /* seen */ }
        focus() { /* seen */ }
        setTitleBarOverlay() { /* drawn */ }
        setWindowButtonPosition() { /* drawn */ }
    }
    const app = Object.assign(new EventEmitter(),{exit:vi.fn(),relaunch:vi.fn(),quit:vi.fn(),getPath:() => "/nowhere",getAppPath:() => "/nowhere",getVersion:() => "1.0.0",setName() { /* CCC */ },
        setAppUserModelId() { /* CCC */ },requestSingleInstanceLock:() => true,whenReady:async () => undefined});
    const handlers = {setPermissionRequestHandler() { /* all */ },setPermissionCheckHandler() { /* all */ }}, powerMonitor = new EventEmitter();
    Object.assign(electron,{app,BrowserWindow:Window,clipboard:{},Menu:{setApplicationMenu() { /* none */ },buildFromTemplate:() => ({})},nativeTheme:{},powerMonitor,screen:{},session:{defaultSession:handlers},shell:{},
        dialog:{showMessageBox:(...given: unknown[]) => new Promise(done => { const box = given.at(-1) as Box; boxes.push({...box,async choose(button) { done({response:box.buttons.indexOf(button)}); await settle(); }}); }),
            showMessageBoxSync:() => { unsaved(); return user.edits ? 0 : 1; }}});
    Object.assign(server,{find:vi.fn(async () => first),look:vi.fn(() => ({address:first,gone:false})),state:vi.fn(async () => ({sessions:[],login:"off",owner:{state:"running"}})),mayStop:() => true,stop:vi.fn(async () => undefined),giveUp() { /* none starts */ }});
    // Electron is found in one of the two places: with the packages of the app installed, and without.
    for (const place of ["electron","../../desktop/node_modules/electron/index.js"]) vi.doMock(place,() => ({...electron}));
    vi.doMock("../../desktop/src/server.ts",async original => ({...await original<object>(),userServer:() => server}));
    await import("../../desktop/src/main.js" as string);
    await settle();
    expect(windows[0].at).toBe(first.url);
    return {app,user,boxes,unsaved,windows,powerMonitor};
}
beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); Object.defineProperty(process,"resourcesPath",{value:"/nowhere",configurable:true}); });
afterEach(() => { vi.useRealTimers(); Object.defineProperty(process,"platform",{value:real}); delete (process as {resourcesPath?: string}).resourcesPath; });

it("asks for unsaved changes before it ends at a lost server",async () => {
    const {app,user,boxes,unsaved} = await start("win32");
    Object.assign(user,{dirty:true,edits:true});
    vi.mocked(server.look as () => object).mockReturnValue({gone:true});
    await vi.advanceTimersByTimeAsync(9000);
    await boxes[0].choose("CCC 종료");
    expect([unsaved.mock.calls.length,app.exit.mock.calls.length]).toEqual([1,0]);
    // It asks again, because without a server nothing can be saved.
    await vi.advanceTimersByTimeAsync(9000);
    user.edits = false;
    await boxes[1].choose("CCC 종료");
    expect([unsaved.mock.calls.length,app.exit.mock.calls.length,boxes.length]).toEqual([2,1,2]);
});
it("does so too when no server can be started",async () => {
    const {app,user,boxes,unsaved} = await start("win32");
    Object.assign(user,{dirty:true,edits:true});
    vi.mocked(server.look as () => object).mockReturnValue({address:second,gone:false});
    vi.mocked(server.find as () => Promise<object>).mockRejectedValue(new Error("no"));
    await vi.advanceTimersByTimeAsync(3000);
    await boxes[0].choose("종료");
    expect([unsaved.mock.calls.length,app.exit.mock.calls.length]).toEqual([1,0]);
});
it("shows no error if the user goes on editing instead of loading the page of another server",async () => {
    const {user,boxes,unsaved,windows} = await start("win32");
    Object.assign(user,{dirty:true,edits:true});
    vi.mocked(server.look as () => object).mockReturnValue({address:second,gone:false});
    vi.mocked(server.find as () => Promise<object>).mockResolvedValue(second);
    await vi.advanceTimersByTimeAsync(9000);
    expect([unsaved.mock.calls.length,boxes.length,windows[0].at]).toEqual([1,0,first.url]);
});
it("lets macOS end the session of the user, but not over unsaved changes",async () => {
    const {app,user,boxes,windows,powerMonitor} = await start("darwin"), prevented = vi.fn(), ask = () => app.emit("before-quit",{preventDefault:prevented});
    powerMonitor.emit("shutdown");
    ask();
    await settle();
    expect([prevented.mock.calls.length,boxes.length]).toEqual([0,0]);
    // Electron closes the windows now. Going on with editing also stops the end of the session.
    Object.assign(user,{dirty:true,edits:true});
    windows[0].close();
    vi.mocked(server.state as () => Promise<object>).mockResolvedValue({sessions:[{project:"p",id:"s",title:"t",projectName:"n"}],login:"off"});
    ask();
    await settle();
    expect([prevented.mock.calls.length,boxes.map(b => b.message)]).toEqual([1,["실행 중인 세션이 1개 있습니다"]]);
});
it("asks about sessions again when another app stopped the end of the session, and not while it goes on",async () => {
    const {app,boxes,powerMonitor} = await start("darwin"), prevented = vi.fn(), ask = () => app.emit("before-quit",{preventDefault:prevented});
    vi.mocked(server.state as () => Promise<object>).mockResolvedValue({sessions:[{project:"p",id:"s",title:"t",projectName:"n"}],login:"off",owner:{state:"running"}});
    powerMonitor.emit("shutdown");
    // Another app ends, and this one comes to the front by itself.
    app.emit("browser-window-focus");
    ask();
    await settle();
    expect([prevented.mock.calls.length,boxes.length]).toEqual([0,0]);
    await vi.advanceTimersByTimeAsync(60000);
    app.emit("browser-window-focus");
    ask();
    await settle();
    expect([prevented.mock.calls.length,boxes.map(b => b.message)]).toEqual([1,["실행 중인 세션이 1개 있습니다"]]);
});
it("opens again after its end if the user started it meanwhile, and not for an installer",async () => {
    for (const [args,times] of [[[[]],1],[[[],["--quit"]],0]] as [string[][],number][]) {
        vi.resetModules();
        const {app,windows} = await start("win32");
        let answer!: (state: object) => void;
        vi.mocked(server.state as () => Promise<object>).mockReturnValue(new Promise(done => { answer = done; }));
        windows[0].close();
        for (const arg of args) app.emit("second-instance",{},arg);
        answer({sessions:[],login:"off",owner:{state:"running"}});
        await settle();
        expect([app.relaunch.mock.calls.length,app.exit.mock.calls.length]).toEqual([times,1]);
    }
});
it("opens no window on macOS while it ends, but after its end or when the end is cancelled",async () => {
    const {app,windows,boxes} = await start("darwin"), ask = () => app.emit("before-quit",{preventDefault() { /* asks first */ }});
    windows[0].close();
    // Without a window, the question about the sessions is all that is there.
    vi.mocked(server.state as () => Promise<object>).mockResolvedValue({sessions:[{project:"p",id:"s",title:"t",projectName:"n"}],login:"off",owner:{state:"running"}});
    ask();
    await settle();
    app.emit("activate");
    expect(windows.length).toBe(1);
    await boxes[0].choose("취소");
    expect(windows.length).toBe(2);
    let stopped!: () => void;
    vi.mocked(server.state as () => Promise<object>).mockResolvedValue({sessions:[],login:"off",owner:{state:"running"}});
    vi.mocked(server.stop as () => Promise<void>).mockReturnValue(new Promise(done => { stopped = done; }));
    ask();
    await settle();
    app.emit("activate");
    expect(windows.length).toBe(2);
    stopped();
    await settle();
    expect([app.relaunch.mock.calls.length,app.exit.mock.calls.length]).toEqual([1,1]);
});
it("keeps the window behind the question about sessions when its X is pressed on Windows",async () => {
    const {app,boxes,windows} = await start("win32");
    vi.mocked(server.state as () => Promise<object>).mockResolvedValue({sessions:[{project:"p",id:"s",title:"t",projectName:"n"}],login:"off"});
    windows[0].close();
    await settle();
    expect([windows[0].gone,boxes.map(b => b.message)]).toEqual([false,["실행 중인 세션이 1개 있습니다"]]);
    await boxes[0].choose("취소");
    expect([windows.length,windows[0].gone,app.exit.mock.calls.length]).toEqual([1,false,0]);
    windows[0].close();
    await settle();
    await boxes[1].choose("계속 실행하고 종료");
    expect([windows.length,windows[0].gone,app.exit.mock.calls.length]).toEqual([1,true,1]);
});
