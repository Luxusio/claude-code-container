import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const editorState = vi.hoisted(() => ({
    instances:[] as Array<{text: string; onChange: () => void; setText(next: string): void; disposed: boolean; readOnly: boolean}>,
}));
const xtermState = vi.hoisted(() => ({
    instances:[] as Array<{options: {disableStdin?: boolean}; type: (data: string) => void}>,
}));
const poolStop = vi.hoisted(() => ({stop:vi.fn(async () => undefined),forget:vi.fn()}));

vi.mock("../../web/editor",() => ({
    edit(_el: HTMLElement, _path: string, initial: string, onChange: () => void) {
        const inst = {
            text:initial,
            onChange,
            disposed:false,
            readOnly:false,
            setText(next: string) { inst.text = next; onChange(); },
        };
        editorState.instances.push(inst);
        return {
            text:() => inst.text,
            replace(next: string) { inst.text = next; },
            focus() {},
            setReadOnly(ro: boolean) { inst.readOnly = ro; },
            dispose() { inst.disposed = true; },
        };
    },
}));
vi.mock("@xterm/xterm",() => ({
    Terminal:class {
        type: (data: string) => void = () => undefined;
        cols = 80; rows = 24; modes = {bracketedPasteMode:false,mouseTrackingMode:"none"};
        buffer = {active:{type:"normal",baseY:0,getLine:() => undefined}};
        unicode = {activeVersion:"6"};
        parser = {registerCsiHandler:() => undefined};
        constructor(public options: {disableStdin?: boolean; theme?: unknown; windowsPty?: unknown}) { xtermState.instances.push(this); }
        loadAddon() {}
        focus() {}
        onData(cb: (data: string) => void) { this.type = cb; }
        attachCustomKeyEventHandler() {}
        open(root: StandInElement) { const s = new StandInElement("div"); s.className = "xterm-screen"; root.append(s); }
        write(_data: string, done: () => void) { done(); }
        resize() {}
        reset() {}
        paste() {}
        hasSelection() { return false; }
        clearSelection() {}
        dispose() {}
    },
}));
vi.mock("@xterm/addon-fit",() => ({FitAddon:class { proposeDimensions() { return {cols:80,rows:24}; } }}));
vi.mock("@xterm/addon-unicode11",() => ({Unicode11Addon:class {}}));
vi.mock("../../web/app/theme",() => ({onTheme:() => () => undefined}));
vi.mock("../../web/terminal/theme",() => ({terminalTheme:() => ({})}));
vi.mock("../../web/terminal/pool",() => ({terminalFor:() => ({stop:poolStop.stop}),forget:poolStop.forget}));

import { landed } from "../git/adapters/branches.js";
import { openRepository as openRepo, snapshot } from "../git/adapters/repository.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { keepFile } from "../talk/adapters/attachments.js";
import { createTalkFeature } from "../talk/presentation/feature.js";
import { RequestError, type App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import { createStore, type Project, type Session } from "../../web/app/store.js";
import { mount as mountEditor } from "../../web/files/editor-panel.js";
import { openFile as triggerOpenFile } from "../../web/files/selection.js";
import { Compare } from "../../web/git/compare.js";
import { reopenSession } from "../../web/sessions/stop.js";
import { createTalk } from "../../web/talk/view.js";
import { openPictures, type Picture } from "../../web/talk/viewer.js";
import { createInput } from "../../web/terminal/input.js";
import { standing } from "../../web/terminal/surface.js";
import { openTerminal } from "../../web/terminal/terminal.js";
import { createProjectTalk } from "../../web/threads/view.js";
import type { ShownThread } from "../../web/threads/model.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

function setupDom() {
    standInPage();
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",StandInElement);
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("window",Object.assign(new EventTarget(),{setTimeout,clearTimeout,innerWidth:1000,innerHeight:800}));
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => { cb(); return 1; });
    vi.stubGlobal("cancelAnimationFrame",vi.fn());
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    const mem = new Map<string,string>();
    vi.stubGlobal("localStorage",{
        getItem:(k: string) => mem.get(k) ?? null,
        setItem:(k: string, v: string) => { mem.set(k,String(v)); },
        removeItem:(k: string) => { mem.delete(k); },
        key:(i: number) => [...mem.keys()][i] ?? null,
        get length() { return mem.size; },
    });
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("IntersectionObserver",class {
        constructor(cb: (entries: {isIntersecting: boolean}[]) => void) { setTimeout(() => cb([{isIntersecting:true}]),0); }
        observe() {}
        disconnect() {}
    });
    Object.assign(document,{
        hidden:false,
        activeElement:null,
        hasFocus:() => true,
        removeEventListener:vi.fn(),
        querySelector:() => null,
        querySelectorAll:() => [],
    });
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => {
        const node = baseCreate(tag) as unknown as StandInElement & {
            value?: string;
            selectionStart?: number;
            selectionEnd?: number;
            scrollIntoView?: () => void;
            checkVisibility?: () => boolean;
            setRangeText?: (r: string, s: number, e: number) => void;
        };
        node.value = "";
        node.selectionStart = 0;
        node.selectionEnd = 0;
        node.scrollIntoView = () => undefined;
        node.checkVisibility = () => !node.hidden;
        node.setRangeText = (r: string, s: number, e: number) => {
            node.value = (node.value ?? "").slice(0,s) + r + (node.value ?? "").slice(e);
            node.selectionStart = node.selectionEnd = s + r.length;
        };
        const origSetAttr = node.setAttribute.bind(node);
        node.setAttribute = (name: string, value: string) => {
            origSetAttr(name,value);
            if (name === "class") node.className = value;
            else if (name.startsWith("data-")) node.dataset[name.slice(5).replace(/-([a-z])/g,(_,c: string) => c.toUpperCase())] = value;
        };
        Object.defineProperty(node,"childNodes",{get:() => node.children,configurable:true});
        Object.defineProperty(node,"parentElement",{get:() => (node as unknown as {parent?: StandInElement}).parent ?? null,configurable:true});
        Object.defineProperty(node,"tagName",{get:() => node.tag.toUpperCase(),configurable:true});
        Object.defineProperty(node,"classList",{get:() => {
            const names = () => node.className.split(" ").filter(Boolean);
            return {
                contains:(n: string) => names().includes(n),
                add:(...more: string[]) => { node.className = [...names(),...more].join(" "); },
                remove:(...less: string[]) => { node.className = names().filter(n => !less.includes(n)).join(" "); },
                toggle:(name: string, on: boolean) => { node.className = [...names().filter(n => n !== name),...(on ? [name] : [])].join(" "); },
            };
        },configurable:true});
        (node.style as unknown as {setProperty: () => void}).setProperty = () => undefined;
        const origClosest = node.closest.bind(node);
        node.closest = (sel: string): StandInElement | null => {
            if (sel.startsWith(".")) {
                let cur: StandInElement | undefined = node;
                while (cur) {
                    if (cur.className.split(" ").includes(sel.slice(1))) return cur;
                    cur = (cur as unknown as {parent?: StandInElement}).parent;
                }
                return null;
            }
            return origClosest(sel);
        };
        const origQs = node.querySelector.bind(node);
        node.querySelector = (sel: string) => {
            if (sel === "[aria-selected=true]") return node.all.find(e => e.getAttribute("aria-selected") === "true") ?? null;
            return origQs(sel);
        };
        Object.defineProperty(node,"isConnected",{get:() => inPage(document.body).contains(node),set() {},configurable:true});
        node.focus = () => { (document as unknown as {activeElement?: unknown}).activeElement = node; };
        return node as unknown as HTMLElement;
    }) as typeof document.createElement);
}

beforeEach(() => {
    editorState.instances.length = 0;
    xtermState.instances.length = 0;
    poolStop.stop.mockClear();
    poolStop.forget.mockClear();
    setupDom();
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("Wave P3-A: files regressions", () => {
    it("P3A-1 & P3A-2: retry save does not overwrite converged disk v3 with stale v2, and drawLeft updates disambiguated folder label", async () => {
        const root = document.createElement("div") as unknown as StandInElement;
        document.body.append(root as unknown as Node);
        const storeListeners = new Set<() => void>();
        let checkouts = [
            {id:"c1",path:"/a/app",state:"ready" as const},
            {id:"c3",path:"/x/other",state:"ready" as const},
        ];
        let scope = {project:"p1",checkout:"c1"};
        const store = {
            scope:() => scope,
            project:(id: string) => id === "p1" ? {id:"p1",name:"P1",archived:false,checkouts} : undefined,
            known:() => true,
            on:(fn: () => void) => { storeListeners.add(fn); return () => storeListeners.delete(fn); },
        };
        const writes: Array<{text: string; revision: string}> = [];
        let readCalls = 0;
        let resolveRetryRead!: (v: {revision: string; mode: number; text: string}) => void;
        let failFirstWrite = true;
        const request = vi.fn(async (action: string, params?: Record<string,unknown>) => {
            if (action === "fileRead") {
                readCalls++;
                if (readCalls === 1) return {revision:"rev1",mode:0o644,text:"v1"};
                return new Promise(done => { resolveRetryRead = done; });
            }
            if (action === "fileWrite") {
                writes.push({text:String(params?.text),revision:String(params?.revision)});
                if (failFirstWrite) { failFirstWrite = false; throw new RequestError("offline","offline",{},{kind:"outside"}); }
                return {revision:"rev-written"};
            }
            return {};
        });
        const app = {
            request,
            change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
            failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),onEvents:() => () => undefined,
        } as unknown as App;
        setPage({store,app,open:vi.fn(),connection:{online:() => true,reachable:async () => undefined,onChange:() => () => undefined}} as never);

        const panel = mountEditor(root as unknown as HTMLElement,app,scope);
        panel.setVisible(true);
        triggerOpenFile({project:"p1",checkout:"c1",path:"a.txt",from:scope});
        await vi.waitFor(() => expect(editorState.instances).toHaveLength(1));
        const ed = editorState.instances[0];

        // Edit to v2 and attempt first save -> fails offline, leaving d.sent = {"v2"}.
        ed.setText("v2");
        const saveBtn = root.all.find(e => e.tag === "button" && e.dataset.action === "save")!;
        saveBtn.press();
        await vi.waitFor(() => expect(writes).toHaveLength(1));
        await vi.waitFor(() => expect(saveBtn.getAttribute("aria-busy")).not.toBe("true"));

        // Retry save (snapshot="v2") pauses at pre-save check()'s fileRead; meanwhile user edits live buffer to "v3" and disk also becomes "v3":
        saveBtn.press();
        await vi.waitFor(() => expect(resolveRetryRead).toBeDefined());
        ed.setText("v3");
        resolveRetryRead({revision:"rev3",mode:0o644,text:"v3"});
        await vi.waitFor(() => expect(root.textContent).toContain("디스크에 같은 내용이 저장되어 있습니다."));
        // CRITICAL (P3A-1): NO second fileWrite sending stale "v2" over disk "v3"!
        expect(writes).toHaveLength(1);
        expect(ed.text).toBe("v3");

        // P3A-2: Dirty file in c1 (/a/app), switch to c3 (/x/other) -> banner shows "app"; add duplicate-named checkout c2 (/b/app) -> banner updates to disambiguated label!
        ed.setText("v4");
        scope = {project:"p1",checkout:"c3"};
        panel.setScope?.(scope);
        const leftBanner = root.all.find(e => e.className.includes("file-status") && e.textContent.includes("다른 폴더"))!;
        expect(leftBanner.textContent).toContain("다른 폴더(app)");
        checkouts = [
            {id:"c1",path:"/a/app",state:"ready"},
            {id:"c2",path:"/b/app",state:"ready"},
            {id:"c3",path:"/x/other",state:"ready"},
        ];
        for (const fn of storeListeners) fn();
        expect(leftBanner.textContent).toContain("다른 폴더(/a/app)");
        panel.dispose();

        // P3A-1 branch line 546: d.sent={"v1.5"} (distinct from d.saving="v2"), disk has "v2" while user typed "v3" -> line 546 (NOT line 550!) keeps "v3" without false conflict or re-writing "v2"!
        let resolveSnapRead!: (v: {revision: string; mode: number; text: string}) => void;
        let snapFailWrite = true;
        const snapWrites: string[] = [];
        const rootSnap = document.createElement("div") as unknown as StandInElement;
        document.body.append(rootSnap as unknown as Node);
        const snapScope = {project:"p1",checkout:"c1"};
        const snapReq = vi.fn(async (action: string, params?: Record<string,unknown>) => {
            if (action === "fileRead") {
                if (snapWrites.length === 0) return {revision:"r1",mode:0o644,text:"v1"};
                return new Promise(done => { resolveSnapRead = done; });
            }
            if (action === "fileWrite") {
                snapWrites.push(String(params?.text));
                if (snapFailWrite) { snapFailWrite = false; throw new RequestError("offline","offline",{},{kind:"outside"}); }
                return {revision:"r2"};
            }
            return {};
        });
        const snapApp = {
            request:snapReq,
            change:async ({run}: {run: (send: typeof snapReq) => Promise<unknown>}) => ({value:await run(snapReq),told:false}),
            failed:vi.fn(),confirm:async () => true,open:vi.fn(),select:vi.fn(),say:vi.fn(),onEvents:() => () => undefined,
        } as unknown as App;
        setPage({store:{scope:() => snapScope,project:store.project,known:() => true,on:() => () => undefined},app:snapApp,open:vi.fn(),connection:{online:() => true,reachable:async () => undefined,onChange:() => () => undefined}} as never);
        const snapPanel = mountEditor(rootSnap as unknown as HTMLElement,snapApp,snapScope);
        snapPanel.setVisible(true);
        triggerOpenFile({project:"p1",checkout:"c1",path:"b.txt",from:snapScope});
        await vi.waitFor(() => expect(editorState.instances).toHaveLength(2));
        const ed2 = editorState.instances[1];
        ed2.setText("v1.5");
        const saveBtn2 = rootSnap.all.find(e => e.tag === "button" && e.dataset.action === "save")!;
        saveBtn2.press();
        await vi.waitFor(() => expect(snapWrites).toEqual(["v1.5"]));
        await vi.waitFor(() => expect(saveBtn2.getAttribute("aria-busy")).not.toBe("true"));
        // Now edit to "v2" (not in d.sent={"v1.5"}) and retry save -> d.saving="v2" pauses at check():
        ed2.setText("v2");
        saveBtn2.press();
        await vi.waitFor(() => expect(resolveSnapRead).toBeDefined());
        ed2.setText("v3");
        // Disk has "v2" (matching d.saving, NOT in d.sent={"v1.5"}) while live editor moved on to "v3":
        resolveSnapRead({revision:"r2",mode:0o644,text:"v2"});
        await vi.waitFor(() => expect(rootSnap.textContent).toContain("저장 후 추가 변경이 있습니다."));
        expect(snapWrites).toEqual(["v1.5"]);
        expect(ed2.text).toBe("v3");
        snapPanel.dispose();
    });
});

describe("Wave P3-A: git regressions", () => {
    it("P3A-3: Compare.dispose() calls conflicts.end() so unsaved conflict edits survive dispose/remount in the same tab", async () => {
        const makeGit = () => ({
            full:true,
            main:document.createElement("div"),
            folder:{
                project:"p1",checkout:"c1",
                read:vi.fn(async () => ({
                    id:"conflict:a.txt",path:"a.txt",seen:"s1",
                    base:{label:"공통",exists:true,text:"b"},
                    ours:{label:"현재",exists:true,text:"o"},
                    theirs:{label:"가져온 쪽",exists:true,text:"t"},
                    result:{text:"initial",editable:true},
                })),
                locked:() => false,
                poll:vi.fn(async () => undefined),
                isShown:() => true,
            },
            choices:{change:vi.fn(),now:() => () => true},
            changes:{draw:vi.fn()},
            detail:{redraw:vi.fn(),title:"",name:""},
            review:{relocate:vi.fn(),write:vi.fn(),has:() => false},
            message:{say:vi.fn(),giveBack:vi.fn(),done:vi.fn()},
            showFull:vi.fn(),
            held:(fn: () => void) => fn(),
            attempt:async (_k: string, fn: (c: () => boolean) => Promise<void>) => { await fn(() => true); return true; },
            run:vi.fn(async () => undefined),
            failed:vi.fn(),
            app:{confirm:async () => true},
        });
        const row = {id:"conflict:a.txt",path:"a.txt",layer:"conflict" as const,code:"UU",seen:"s1"};
        const cmp1 = new Compare(makeGit() as never);
        document.body.append(cmp1.root as unknown as Node);
        await cmp1.conflicts.load(row,() => true);
        const ta1 = inPage(cmp1.conflicts.root).all.find(e => e.tag === "textarea")! as StandInElement & {value: string; oninput?(e: Event): void};
        ta1.value = "resolved by user";
        ta1.oninput?.({target:ta1} as unknown as Event);
        cmp1.dispose();

        // Remount fresh Compare in the same tab -> unsaved conflict text MUST be restored!
        const cmp2 = new Compare(makeGit() as never);
        document.body.append(cmp2.root as unknown as Node);
        await cmp2.conflicts.load(row,() => true);
        const ta2 = inPage(cmp2.conflicts.root).all.find(e => e.tag === "textarea")! as StandInElement & {value: string};
        expect(ta2.value).toBe("resolved by user");
        cmp2.dispose();
    });

    it("P3A-4: landed() recognizes fast-forward rebase while rejecting external merge on diverged branches", async () => {
        const dir = realpathSync(mkdtempSync(join(tmpdir(),"ccc-p3a4-")));
        try {
            const git = (...args: string[]) => execFileSync("git",["-C",dir,...args],{encoding:"utf8"}).trim();
            git("init","-b","main");
            git("config","user.email","test@example.com");
            git("config","user.name","Test");
            writeFileSync(join(dir,"a.txt"),"one\n");
            git("add","a.txt");
            git("commit","-m","first");
            const baseHead = git("rev-parse","HEAD");

            git("checkout","-b","upstream");
            writeFileSync(join(dir,"a.txt"),"two\n");
            git("add","a.txt");
            git("commit","-m","second");
            const ontoHead = git("rev-parse","HEAD");

            git("checkout","main");
            git("rebase","upstream");
            const repo = await openRepo(dir);
            const now = await snapshot(repo);
            expect(now.head).toBe(ontoHead);
            const result = await landed(repo,now,{kind:"rebase",onto:"upstream"},{head:baseHead,branch:"main",onto:ontoHead});
            expect(result).toEqual({state:"done",head:ontoHead});

            // Diverged branch with external merge commit must still return undefined for rebase:
            git("reset","--hard",baseHead);
            writeFileSync(join(dir,"b.txt"),"side\n");
            git("add","b.txt");
            git("commit","-m","diverge");
            const divergedHead = git("rev-parse","HEAD");
            git("merge","--no-ff","upstream","-m","external merge");
            const mergedNow = await snapshot(repo);
            const mergeResult = await landed(repo,mergedNow,{kind:"rebase",onto:"upstream"},{head:divergedHead,branch:"main",onto:ontoHead});
            expect(mergeResult).toBeUndefined();
        } finally {
            rmSync(dir,{recursive:true,force:true});
        }
    });
});

describe("Wave P3-A: app store & sessions regressions", () => {
    it("P3A-5: navigating to an archived project via popstate/hashchange or store.show triggers a single sessionList request", async () => {
        const winListeners = new Map<string,Array<() => void>>();
        let currentHash = "#p/p1";
        vi.stubGlobal("location",{get hash() { return currentHash; },set hash(v: string) { currentHash = v; }});
        vi.stubGlobal("history",{state:null,pushState:(_s: unknown,_t: string,u: string) => { currentHash = u; },replaceState:(_s: unknown,_t: string,u: string) => { currentHash = u; }});
        vi.stubGlobal("window",{
            addEventListener:(ev: string, fn: () => void) => { winListeners.set(ev,[...winListeners.get(ev) ?? [],fn]); },
            setTimeout:() => 1,
        });
        const projects: Project[] = [
            {id:"p1",name:"Active",archived:false,checkouts:[]},
            {id:"p2",name:"Archived 1",archived:true,checkouts:[]},
            {id:"p3",name:"Archived 2",archived:true,checkouts:[]},
        ];
        const sessionCalls: string[] = [];
        const connection = {
            online:() => true,
            request:vi.fn(async (action: string, params?: {project?: string}) => {
                if (action === "projectList") return {projects};
                if (action === "sessionList") { sessionCalls.push(params!.project!); return {sessions:[]}; }
                return {};
            }),
        };
        const store = createStore(connection as never,{on:() => () => undefined} as never,() => undefined);
        await store.load();
        expect(sessionCalls).toEqual(["p1"]);
        expect(store.listed("p2")).toBe("loading");

        // Navigating to archived p2 via popstate + hashchange sends exactly ONE sessionList:
        currentHash = "#p/p2/s2";
        for (const ev of ["popstate","hashchange"]) for (const fn of winListeners.get(ev) ?? []) fn();
        await vi.waitFor(() => expect(store.listed("p2")).toBe("read"));
        expect(sessionCalls.filter(p => p === "p2")).toHaveLength(1);

        // store.show + immediate loadSessions (as in sidebar/commands) also sends only ONE sessionList:
        store.show({project:"p3"});
        await store.loadSessions("p3");
        await new Promise(r => setTimeout(r,0));
        expect(sessionCalls.filter(p => p === "p3")).toHaveLength(1);
    });

    it("P3A-15: reopenSession opens parent's terminal panel for extra shells instead of hijacking main session view", async () => {
        const parent: Session = {id:"parent-1",project:"p1",source:"ccc",title:"메인",state:"running",mode:"pty",origin:"user",refs:{runtime:"claude"}};
        const shell: Session = {id:"shell-1",project:"p1",source:"ccc",title:"터미널 1",state:"running",mode:"pty",origin:"user",parent:"parent-1",closed:100,refs:{runtime:"shell",parent:"parent-1",origin:"user"}};
        let sessionsList: Session[] = [parent,shell];
        const open = vi.fn(), select = vi.fn();
        const request = vi.fn(async () => ({}));
        let doneNext: {run(): unknown} | undefined;
        const app = {
            request,open,select,failed:vi.fn(),confirm:async () => true,
            change:vi.fn(async ({run,done}: {run: (send: typeof request) => Promise<unknown>; done: () => {next?: {run(): unknown}}}) => {
                await run(request);
                doneNext = done().next;
                return {value:undefined,told:false};
            }),
        } as unknown as App;
        setPage({
            terminal:{},
            store:{
                visits:() => 1,
                view:() => ({project:"p1",session:"parent-1"}),
                sessions:() => sessionsList,
                project:() => ({id:"p1",name:"Shop"}),
                loadSessions:async () => { sessionsList = [parent,{...shell,closed:undefined}]; },
            },
        } as never);

        await reopenSession(app,shell);
        expect(open).toHaveBeenCalledWith("terminal",{project:"p1",session:"parent-1"});
        expect(select).not.toHaveBeenCalled();

        // Toast "열기" button also routes to parent's terminal panel:
        open.mockClear();
        doneNext?.run();
        expect(open).toHaveBeenCalledWith("terminal",{project:"p1",session:"parent-1"});
        expect(select).not.toHaveBeenCalled();
    });
});

describe("Wave P3-A: terminal regressions", () => {
    it("P3A-6 & P3A-7: pipe terminal clears pipePaste on connect and stop() never claims ownership or unlocks input", async () => {
        let resolveRead!: (v: object) => void;
        const actions: string[] = [];
        const view = openTerminal({project:"p1",id:"pipe-1"},{
            request:vi.fn(async (action: string) => {
                actions.push(action);
                if (action === "sessionRead") return new Promise(done => { resolveRead = done; });
                if (action === "sessionClaim") return {lease:2};
                if (action === "sessionStop") throw new RequestError("failed","fail");
                return {};
            }) as never,
            image:vi.fn(),client:"tab-1",ended:vi.fn(),
        },false);
        Object.assign(view.root,{clientHeight:100,clientWidth:100});
        view.setVisible(true);
        await vi.waitFor(() => expect(resolveRead).toBeDefined());

        // P3A-7: paste before first read sets pipePaste, then first read clears it!
        const pasteEv = Object.assign(new Event("paste",{cancelable:true}),{clipboardData:{files:[],getData:() => "hi"}});
        inPage(view.root).dispatchEvent(pasteEv);
        expect(view.status().note?.text).toContain("출력 전용 세션에는 붙여넣을 수 없습니다");

        resolveRead({data:"",cursor:0,gap:false,owner:true,lease:2,exited:false,state:"running",cols:80,rows:24});
        await vi.waitFor(() => expect(view.status().answered).toBe(true));
        expect(view.status().note).toBeUndefined();
        // Cold-Eyes R1: pasting AFTER connect on a pipe session MUST still show pipePaste!
        const pasteAfter = Object.assign(new Event("paste",{cancelable:true}),{clipboardData:{files:[],getData:() => "after"}});
        inPage(view.root).dispatchEvent(pasteAfter);
        expect(view.status().note?.text).toContain("출력 전용 세션에는 붙여넣을 수 없습니다");
        expect(view.status().owner).toBe(false);
        expect(xtermState.instances.at(-1)!.options.disableStdin).toBe(true);
        expect(inPage(view.root).className).toContain("fixed");

        // P3A-6: stop() sends sessionClaim + sessionStop, yet keeps owner=false & pipe read-only standing banner!
        await expect(view.stop()).rejects.toThrow();
        expect(actions).toContain("sessionClaim");
        expect(actions).toContain("sessionStop");
        expect(actions).not.toContain("sessionResize");
        expect(actions).not.toContain("sessionInput");
        expect(view.status().owner).toBe(false);
        expect(xtermState.instances.at(-1)!.options.disableStdin).toBe(true);
        expect(standing(view.status(),{id:"pipe-1",project:"p1",source:"ccc",title:"위임",state:"running",mode:"pipe",refs:{runtime:"claude"}})?.text)
            .toBe("위임 작업의 출력입니다. 입력할 수 없습니다.");
        view.dispose();
    });

    it("P3A-8 & P3A-9: stop()/claim() transitions checking doubt to undecided instead of sticking, and .opening is scrollable", async () => {
        let lease = 1;
        const view = openTerminal({project:"p1",id:"pty-1"},{
            request:vi.fn(async (action: string) => {
                if (action === "sessionRead") return {data:"",cursor:0,gap:false,owner:true,lease,sequence:0,exited:false,state:"running",cols:80,rows:24};
                if (action === "sessionInput") throw Object.assign(new Error("lost"),{code:"unconfirmed",uncertain:true});
                if (action === "sessionFence") return new Promise(() => undefined); // stays pending
                if (action === "sessionClaim") return {lease:++lease};
                if (action === "sessionStop") throw new RequestError("failed","fail");
                return {};
            }) as never,
            image:vi.fn(),client:"tab-1",ended:vi.fn(),
        },true);
        Object.assign(view.root,{clientHeight:100,clientWidth:100});
        view.setVisible(true);
        await vi.waitFor(() => expect(view.status().owner).toBe(true));
        xtermState.instances.at(-1)!.type("ls\r");
        await vi.waitFor(() => expect(view.status().note?.text).toContain("확인하는 중"));

        // stop() succeeds at sessionClaim and fails at sessionStop -> note MUST become "알 수 없습니다", NOT stuck on "확인하는 중"!
        await expect(view.stop()).rejects.toThrow();
        expect(view.status().note?.text).toContain("알 수 없습니다");
        expect(view.status().note?.text).not.toContain("확인하는 중");
        view.dispose();

        // P3A-9: .term .opening allows scrolling on short panes:
        const css = readFileSync(join(process.cwd(),"web/terminal/terminal.css"),"utf8");
        expect(css).toMatch(/\.term \.opening\{[^}]*max-height:100%[^}]*overflow-y:auto/);
    });

    it("P3A-10: in-flight image upload aborts with undelivered after revoke + re-claimed and still flushes new input", async () => {
        let resolveImg!: (path: string) => void;
        const sent: Array<[string,number,number]> = [];
        const problems: string[] = [];
        const inp = createInput({
            send:async (data,lease,seq) => { sent.push([data,lease,seq]); return {}; },
            image:() => new Promise<string>(done => { resolveImg = done; }),
            settle:async () => undefined,
            problem:kind => { problems.push(kind); },
            ask:() => undefined,
        });
        inp.claimed(1);
        inp.push(new Blob(["img"],{type:"image/png"}));
        await vi.waitFor(() => expect(resolveImg).toBeDefined());

        inp.revoke(inp.mark());
        inp.claimed(2);
        inp.push("new");
        resolveImg("/tmp/stale.png");
        await vi.waitFor(() => expect(sent).toEqual([["new",2,1]]));
        expect(problems).toContain("undelivered");
        inp.dispose();
    });
});

describe("Wave P3-A: talk & threads regressions", () => {
    it("P3A-11: openPictures batches >20 merged draft pins cleanly in 20-pin chunks without losing remaining pins", async () => {
        const sentBatches: number[] = [];
        const said: string[] = [];
        const app = {say:(t: string) => said.push(t),failed:vi.fn()} as unknown as App;
        const pic: Picture = {
            key:"f1/shot.png",name:"shot.png",url:"blob:shot",pins:[],shown:true,
            draft:Array.from({length:25},(_,i) => ({x:10 + i,y:20,text:"pin-" + (i + 1)})),
        };
        openPictures(app,[pic],0,{label:"이 대화에 보냅니다",send:async (_p,pins) => { sentBatches.push(pins.length); }},() => undefined,() => undefined);
        const dlg = inPage(document.body).all.find(e => e.tag === "dialog")!;
        const sendBtn = dlg.all.find(e => e.tag === "button" && e.textContent === "보내기")!;
        sendBtn.press();
        await vi.waitFor(() => expect(sentBatches).toEqual([20]));
        expect(pic.draft).toHaveLength(5);
        expect(said.at(-1)).toContain("아직 보내지 않은 코멘트가 남아 있습니다");
        sendBtn.press();
        await vi.waitFor(() => expect(sentBatches).toEqual([20,5]));
        expect(pic.draft).toHaveLength(0);
    });

    it("P3A-12: talkSay with attachment on missing/external session throws not-found/no-channel instead of unsupported", async () => {
        const home = realpathSync(mkdtempSync(join(tmpdir(),"ccc-p3a12-")));
        vi.stubEnv("HOME",home);
        vi.stubEnv("USERPROFILE",home);
        try {
            const project = randomUUID(), missingId = randomUUID(), externalId = randomUUID();
            const kept = keepFile(project,"note.txt",Buffer.from("hello"));
            const feature = createTalkFeature({
                projects:{list:() => [{id:project,name:"P",archived:false,checkouts:[]}],shown:() => [{id:project,name:"P",archived:false,checkouts:[]}]},
                sessions:{list:async () => ({sessions:[{id:externalId,project,source:"external",title:"Ext",state:"running",refs:{runtime:"claude"}}]})},
                services:{},
                events:{publish() {}},
            } as unknown as FeatureContext);
            const words = `확인해 주세요\n[file: ${kept.path}]`;
            await expect(feature.actions!.talkSay.run({project,session:missingId,requestId:randomUUID(),text:words} as never))
                .rejects.toMatchObject({code:"not-found"});
            await expect(feature.actions!.talkSay.run({project,session:externalId,requestId:randomUUID(),text:words} as never))
                .rejects.toMatchObject({code:"no-channel"});
        } finally {
            rmSync(home,{recursive:true,force:true});
        }
    });

    it("P3A-13: talk @ mention textarea exposes combobox ARIA contract and updates aria-expanded", async () => {
        setPage({store:{session:() => undefined},connection:{onChange:() => () => undefined}} as never);
        const app = {
            request:vi.fn(async (action: string) => {
                if (action === "talkFind") return {files:["src/a.ts"]};
                if (action === "talkRead") return new Promise(() => undefined);
                return {};
            }),
            change:vi.fn(),failed:vi.fn(),say:vi.fn(),select:vi.fn(),open:vi.fn(),onEvents:() => () => undefined,
        } as unknown as App;
        const talk = createTalk(app,{terminal:() => undefined,changed:() => undefined});
        document.body.append(talk.root as unknown as Node);
        const s: Session = {id:"s1",project:"p1",source:"ccc",title:"작업",state:"running",mode:"pty",refs:{runtime:"claude",environment:"local"}};
        talk.show(s,true);
        talk.setVisible(true);
        const ta = inPage(talk.root).all.find(e => e.tag === "textarea")! as StandInElement & {value: string; selectionStart: number; oninput?(e: Event): void};
        expect(ta.getAttribute("role")).toBe("combobox");
        expect(ta.getAttribute("aria-autocomplete")).toBe("list");
        expect(ta.getAttribute("aria-haspopup")).toBe("listbox");
        expect(ta.getAttribute("aria-expanded")).toBe("false");
        expect(ta.getAttribute("aria-controls")).toBeTruthy();

        ta.value = "@src";
        ta.selectionStart = 4;
        ta.oninput?.({target:ta} as unknown as Event);
        await vi.waitFor(() => expect(ta.getAttribute("aria-expanded")).toBe("true"));
        expect(ta.getAttribute("aria-activedescendant")).toBeTruthy();

        ta.value = "plain";
        ta.selectionStart = 5;
        ta.oninput?.({target:ta} as unknown as Event);
        await vi.waitFor(() => expect(ta.getAttribute("aria-expanded")).toBe("false"));
        expect(ta.getAttribute("aria-activedescendant")).toBeNull();
        talk.dispose();
    });

    it("P3A-14 (UI): blocks 완료로 표시 menu item on empty and gone threads", async () => {
        const project = {id:"p1",name:"P",checkouts:[{id:"c1",path:"/p",state:"ready"}]};
        const threads: ShownThread[] = [
            {id:"t-empty",title:"빈 스레드",tool:"claude",at:1,state:"resting",runs:false,empty:true},
            {id:"t-gone",title:"사라진 스레드",tool:"claude",at:2,state:"resting",runs:false,gone:true},
            {id:"t-done-gone",title:"완료후 사라진 스레드",tool:"claude",at:3,state:"done",runs:false,gone:true},
            {id:"t-ok",title:"정상 스레드",tool:"claude",at:4,state:"resting",runs:false},
        ];
        setPage({
            store:{on:() => () => undefined,load:async () => undefined,loadSessions:async () => undefined,projects:() => [project],project:() => project,session:() => undefined,sessions:() => [],rows:() => ({active:[],archived:[]}),options:() => ({defaultTool:"claude",missing:[]})},
            connection:{onChange:() => () => undefined},
        } as never);
        const app = {
            request:vi.fn(async (action: string) => action === "threadRead" ? {threads,turns:1,stopped:false,most:3,decisions:[]} : {entries:[],more:false,readable:true}),
            change:vi.fn(),failed:vi.fn(),say:vi.fn(),select:vi.fn(),open:vi.fn(),onEvents:() => () => undefined,
        } as unknown as App;
        const view = createProjectTalk(app,() => document.createElement("div"));
        document.body.append(view.root as unknown as Node);
        view.show(project as never,false);
        view.setVisible(true);
        const root = inPage(view.root);
        await vi.waitFor(() => expect(root.all.some(e => e.dataset.thread === "t-empty")).toBe(true));

        for (const [id,expectedBlocked] of [["t-empty",true],["t-gone",true],["t-done-gone",false],["t-ok",false]] as const) {
            const rowBtn = root.all.find(e => e.dataset.thread === id)!;
            const rowDiv = rowBtn.closest(".thread-row") ?? (rowBtn as unknown as {parent: StandInElement}).parent;
            const moreBtn = rowDiv.all.find(e => e.dataset.action === "thread-more")! as StandInElement & {popoverTargetElement?: StandInElement};
            moreBtn.dispatchEvent(new Event("click"));
            const menuEl = moreBtn.popoverTargetElement!;
            menuEl.dispatchEvent(Object.assign(new Event("beforetoggle",{cancelable:true}),{newState:"open"}));
            const doneItem = menuEl.all.find(e => e.dataset.action === "done")!;
            expect(doneItem.getAttribute("aria-disabled") === "true",id).toBe(expectedBlocked);
        }
        view.dispose();
    });
});
