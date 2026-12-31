import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

const settle = () => new Promise(r => setTimeout(r,20));

function setupDom() {
    standInPage();
    const docEvents = new EventTarget();
    const body = inPage(document.body);
    const htmlEl = inPage(document.createElement("html"));
    Object.assign(document,{
        documentElement:htmlEl,
        addEventListener:docEvents.addEventListener.bind(docEvents),
        removeEventListener:docEvents.removeEventListener.bind(docEvents),
        dispatchEvent:docEvents.dispatchEvent.bind(docEvents),
        querySelector:(sel: string) => body.querySelector(sel),
        querySelectorAll:(sel: string) => body.querySelectorAll(sel),
        activeElement:body,
        hidden:false,
        hasFocus:() => true,
    });
    vi.stubGlobal("getComputedStyle",() => ({getPropertyValue:() => "",colorScheme:"dark",fontFamily:"sans-serif"}));
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("HTMLInputElement",StandInElement);
    vi.stubGlobal("HTMLTextAreaElement",class FakeTextArea {});
    vi.stubGlobal("HTMLButtonElement",StandInElement);
    vi.stubGlobal("HTMLDialogElement",StandInElement);
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("Element",StandInElement);
    vi.stubGlobal("CSS",{escape:(s: string) => s});
    vi.stubGlobal("MutationObserver",class { observe() {} disconnect() {} });
    vi.stubGlobal("ResizeObserver",class { observe() {} disconnect() {} });
    const win = Object.assign(new EventTarget(),{
        setTimeout:(...a: Parameters<typeof setTimeout>) => globalThis.setTimeout(...a),
        clearTimeout:(id?: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
        innerWidth:1000,
        innerHeight:800,
        navigator:{platform:"Win32"},
        location:{pathname:"/",hash:"",search:""},
    });
    vi.stubGlobal("window",win);
    vi.stubGlobal("navigator",win.navigator);
    return {body};
}

describe("Pass 13 Wave B regressions",() => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it("terminal #1: mixed paste of image and non-image files uploads image AND sets non-image notice", async () => {
        const {body} = setupDom();
        vi.stubGlobal("requestAnimationFrame",(cb: () => void) => setTimeout(cb,0));
        vi.stubGlobal("cancelAnimationFrame",clearTimeout);
        vi.stubGlobal("IntersectionObserver",class {
            constructor(private readonly tell: (entries: {isIntersecting: boolean}[]) => void) {}
            observe() { setTimeout(() => { this.tell([{isIntersecting:true}]); },0); }
            disconnect() {}
        });
        vi.doMock("@xterm/xterm",() => ({
            Terminal:class {
                cols = 80; rows = 24; options = {}; modes = {}; unicode = {activeVersion:"6"};
                parser = {registerCsiHandler:() => undefined};
                open(root: StandInElement) { const screen = new StandInElement("div"); screen.className = "xterm-screen"; root.append(screen); }
                loadAddon() {}
                write(_data: string, cb?: () => void) { cb?.(); }
                paste() {}
                onData() { return {dispose() {}}; }
                onResize() { return {dispose() {}}; }
                onScroll() { return {dispose() {}}; }
                onTitleChange() { return {dispose() {}}; }
                onBinary() { return {dispose() {}}; }
                attachCustomKeyEventHandler() {}
                registerLinkProvider() { return {dispose() {}}; }
                resize() {}
                dispose() {}
                focus() {}
                blur() {}
                buffer = {active:{type:"normal",baseY:0,viewportY:0,length:1,getLine:() => ({translateToString:() => ""})}};
            },
        }));
        vi.doMock("@xterm/addon-fit",() => ({FitAddon:class { fit() {} proposeDimensions() { return undefined; } }}));
        vi.doMock("@xterm/addon-unicode11",() => ({Unicode11Addon:class {}}));
        vi.doMock("@xterm/addon-web-links",() => ({WebLinksAddon:class {}}));
        vi.doMock("../../web/app/theme",() => ({onTheme:() => () => undefined}));
        vi.doMock("../../web/terminal/theme",() => ({terminalTheme:() => ({})}));

        const {openTerminal} = await import("../../web/terminal/terminal.js");
        const uploaded: unknown[] = [];
        const ports = {
            client:"c1",
            image:vi.fn(async (_project: string, _session: string, file: unknown) => { uploaded.push(file); return {path:"/tmp/shot.png"}; }),
            ended:vi.fn(),
            request:vi.fn(async (action: string) => {
                if (action === "sessionRead") return {owner:true,lease:1,cursor:0,gap:false,exited:false,state:"running",data:"",cols:80,rows:24};
                return {};
            }),
        };
        const term = openTerminal({project:"p",id:"s-mix"},ports as never,true);
        try {
            Object.assign(term.root,{clientHeight:100,clientWidth:100});
            body.append(inPage(term.root));
            term.setVisible(true);
            await vi.waitFor(() => expect(term.status().state).toBe("running"));

            const png = {name:"shot.png",type:"image/png"} as File;
            const pdf = {name:"notes.pdf",type:"application/pdf"} as File;
            const paste = Object.assign(new Event("paste",{bubbles:true,cancelable:true}),{
                clipboardData:{files:[png,pdf],getData:() => "shot.png\nnotes.pdf"},
            });
            inPage(term.root).dispatchEvent(paste);
            await settle();
            expect(uploaded).toHaveLength(1);
            expect(uploaded[0]).toBe(png);
            expect(term.status().note?.text).toContain("그림만");
        } finally {
            term.dispose();
        }
    });

    it("live #1: Shift+Escape invokes escape callback instead of bare blur, falling back to blur only when focus stays on field", async () => {
        const {body} = setupDom();
        const {takeInput} = await import("../../web/live/input.js");
        const surface = inPage(document.createElement("div"));
        const ground = inPage(document.createElement("div"));
        const field = inPage(document.createElement("textarea"));
        body.append(ground,surface,field);

        const blurSpy = vi.fn();
        (field as unknown as {blur: () => void}).blur = blurSpy;
        (document as unknown as {activeElement: unknown}).activeElement = field;

        const escapeSpy = vi.fn(() => { (document as unknown as {activeElement: unknown}).activeElement = ground; });
        takeInput(surface as unknown as HTMLElement,field as unknown as HTMLTextAreaElement,{
            send:vi.fn(),
            at:e => ({x:e.clientX,y:e.clientY}),
            picks:() => false,
            escape:escapeSpy,
        });
        const ev = Object.assign(new Event("keydown",{cancelable:true}),{key:"Escape",shiftKey:true,getModifierState:() => false});
        field.dispatchEvent(ev);
        expect(ev.defaultPrevented).toBe(true);
        expect(escapeSpy).toHaveBeenCalledTimes(1);
        expect(blurSpy).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(ground);

        // Fallback branch: when escape callback leaves focus on field, field.blur() is invoked:
        const field2 = inPage(document.createElement("textarea"));
        body.append(field2);
        const blurSpy2 = vi.fn();
        (field2 as unknown as {blur: () => void}).blur = blurSpy2;
        (document as unknown as {activeElement: unknown}).activeElement = field2;
        const noopEscape = vi.fn();
        takeInput(surface as unknown as HTMLElement,field2 as unknown as HTMLTextAreaElement,{
            send:vi.fn(),
            at:e => ({x:e.clientX,y:e.clientY}),
            picks:() => false,
            escape:noopEscape,
        });
        const ev2 = Object.assign(new Event("keydown",{cancelable:true}),{key:"Escape",shiftKey:true,getModifierState:() => false});
        field2.dispatchEvent(ev2);
        expect(ev2.defaultPrevented).toBe(true);
        expect(noopEscape).toHaveBeenCalledTimes(1);
        expect(blurSpy2).toHaveBeenCalledTimes(1);
    });

    it("git #1: Folder.change passes isShown(target) so hidden CCC panel reports shown=false while hidden browser tab stays shown=true", async () => {
        setupDom();
        const {Folder} = await import("../../web/git/folder.js");
        const {Choices} = await import("../../web/git/choices.js");
        let capturedShown: (() => boolean) | undefined;
        const app = {
            request:vi.fn(async (action: string) => action === "gitRepositories" ? {repositories:[{checkout:"c1",name:"repo",path:"/repo"}]} : {}),
            change:vi.fn(async (opts: {shown: () => boolean; run: (s: unknown) => Promise<unknown>}) => {
                capturedShown = opts.shown;
                return {value:await opts.run(async () => ({})),told:false};
            }),
            say:vi.fn(),failed:vi.fn(),confirm:vi.fn(async () => true),select:vi.fn(),open:vi.fn(),onEvents:vi.fn(() => () => undefined),
        };
        const folder = new Folder(app as unknown as App,{project:"p",checkout:"c1"},new Choices(() => undefined),{
            draw:vi.fn(),status:async () => undefined,references:vi.fn(),same:async () => undefined,
            readable:vi.fn(),failed:vi.fn(),gone:vi.fn(),attempt:vi.fn(async (_a,w) => w(() => true)),none:vi.fn(),
        });
        folder.checkout = "c1";
        folder.show(true);
        await folder.change("테스트",() => "끝",async () => "ok");
        expect(capturedShown?.()).toBe(true);

        // Hidden inside CCC (document.hidden === false) -> shown() MUST be false so unseen toast fires!
        (document as unknown as {hidden: boolean}).hidden = false;
        folder.show(false);
        expect(capturedShown?.()).toBe(false);

        // Visible inside CCC, then browser tab goes hidden (document.hidden === true) -> front stays true -> shown() stays true!
        folder.show(true);
        (document as unknown as {hidden: boolean}).hidden = true;
        folder.show(false);
        expect(capturedShown?.()).toBe(true);
        folder.dispose();
    });

    it("git #4: Conflicts.takeUp strips kept.rest from this.edits when fits && kept.text === edit.text so no duplicate giveBack fires", async () => {
        setupDom();
        const {Conflicts} = await import("../../web/git/conflicts.js");
        const {createDrafts} = await import("../../web/app/drafts.js");
        const giveBack = vi.fn();
        const edits = createDrafts<{path: string; seen: string; text: string; rest?: string[]}>({
            fresh:() => ({path:"",seen:"",text:""}),
            written:d => !!d.text,
            join:(a,b) => ({...b,rest:[...a.rest ?? [],a.text,...b.rest ?? []]}),
        });
        const conflictData = {id:"cf1",path:"a.txt",kind:"both",ours:"o",theirs:"t",base:"b",file:"current-edit",editable:true,seen:"rev1"};
        let currentText = "current-edit";
        let currentDirty = true;
        const git = {
            app:{request:vi.fn(async () => conflictData)},
            folder:{checkout:"c1",target:() => ({project:"p",checkout:"c1"}),now:vi.fn(),write:vi.fn(),hold:vi.fn(),poll:vi.fn()},
            choices:{now:() => () => true,change:() => () => true},
            message:{done:vi.fn(),giveBack,say:vi.fn(),fail:vi.fn()},
            compare:{},
        };
        const conflicts = new Conflicts(git as never);
        // Replace private `view` and `edits` to drive takeUp deterministically:
        (conflicts as unknown as {edits: typeof edits}).edits = edits;
        (conflicts as unknown as {view: unknown}).view = {
            id:"cf1",
            get editable() { return true; },
            get dirty() { return currentDirty; },
            get edit() { return {path:"a.txt",seen:"rev1",text:currentText}; },
            set edit(v: {path: string; seen: string; text: string}) { currentText = v.text; },
            show:vi.fn(),
        };
        edits.set("c1cf1",{path:"a.txt",seen:"rev1",text:"current-edit",rest:["other-tab-edit"]});

        // First takeUp with fits && kept.text === edit.text -> calls giveBack ONCE and strips `rest` from `edits`:
        (conflicts as unknown as {takeUp: (k: unknown) => void}).takeUp(edits.known("c1cf1"));
        expect(giveBack).toHaveBeenCalledTimes(1);
        expect(edits.known("c1cf1")?.rest).toBeUndefined();

        // Second takeUp on re-entry -> NO duplicate giveBack!
        (conflicts as unknown as {takeUp: (k: unknown) => void}).takeUp(edits.known("c1cf1"));
        expect(giveBack).toHaveBeenCalledTimes(1);

        // Clean case (!dirty) -> forgets key completely:
        currentDirty = false;
        edits.set("c1cf1",{path:"a.txt",seen:"rev1",text:"current-edit",rest:["another-tab"]});
        (conflicts as unknown as {takeUp: (k: unknown) => void}).takeUp(edits.known("c1cf1"));
        expect(giveBack).toHaveBeenCalledTimes(2);
        expect(edits.known("c1cf1")).toBeUndefined();
        edits.end();
    });

    it("threads #1: elsewhere thread with state=waiting groups as elsewhere and omits waiting copy in lineOf", async () => {
        const {lineOf,placeOfThread} = await import("../../web/threads/model.js");
        const t = {
            id:"th-else-wait",project:"p",tool:"claude" as const,title:"외부 막힘",
            state:"waiting" as const,runs:false,open:true,at:1,
            text:"허락을 기다립니다",why:"stuck",
            asks:[{id:"a1",tool:"Bash",about:{command:"ls"}}],
            words:{answer:"이전 완료 답"},
        };
        expect(placeOfThread(t as never)).toBe("elsewhere");
        expect(lineOf(t as never)).toBe("마지막 답: 이전 완료 답");
    });

    it("git #1b (Cold-Eyes): Remotes.push guards locked/isBusy/fetch after diverged-push dialog and forwards fresh live status to pull", async () => {
        const {body} = setupDom();
        const {Remotes} = await import("../../web/git/remotes.js");
        const told: string[] = [];
        const pullArgs: unknown[] = [];
        const repoTarget = {project:"p",checkout:"c1"};
        const staleSeen = {branch:"main",upstream:"origin/main",ahead:1,behind:2,changes:[],conflicts:0,head:"1".repeat(40),index:"i",stamp:"s0",refs:"r1",repository:"c1",common:"c1",detached:false,truncated:false,operation:{kind:"merge"}};
        const preStatus = {branch:"main",upstream:"origin/main",ahead:1,behind:2,changes:[],conflicts:0,head:"1".repeat(40),index:"i",stamp:"s1",refs:"r1",repository:"c1",common:"c1",detached:false,truncated:false};
        const liveStatus = {...preStatus,stamp:"s2",behind:3};
        let currentStatus: typeof preStatus & {operation?: {kind: string}; untrusted?: {id: string; commands: string[]}} = staleSeen;
        let isLocked = false, isBusy = false, hasFetch = false;
        const lockedArgs: unknown[] = [];
        const git = {
            folder:{
                target:() => repoTarget,
                get status() { return currentStatus; },
                refs:{branches:[],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false},
                repositories:[{checkout:"c1",name:"c1",path:"/c1",common:"c1",sessions:0}],
                hold:<T>(fn: () => Promise<T>) => fn(),
                now:async () => preStatus,
                isAt:() => true,
                isShown:() => true,
                waits:() => hasFetch ? new Set(["f1"]) : new Set<string>(),
                locked:(s: unknown) => { lockedArgs.push(s); return isLocked; },
                isBusy:() => isBusy,
            },
            choices:{now:() => () => true},
            tell:(_t: unknown, _what: string, msg: string) => { told.push(msg); return () => undefined; },
            failed:vi.fn(),
            message:{progress:() => () => undefined},
        };
        const remotes = new Remotes(git as never);
        (remotes as unknown as {pull: (...a: unknown[]) => Promise<void>}).pull = async (...a: unknown[]) => { pullArgs.push(a); };
        const confirmModal = async () => {
            await vi.waitFor(() => expect(body.all.some(e => e.tag === "form")).toBe(true));
            const formEl = body.all.find(e => e.tag === "form")! as StandInElement & {onsubmit?(e: Event): void};
            formEl.onsubmit?.(new Event("submit",{cancelable:true}));
        };

        // Case 0: stale folder.status (seen, stamp s0, finished merge) unchanged while folder.now() returned fresher clean preStatus (stamp s1) -> uses preStatus and calls pull!
        currentStatus = staleSeen;
        const p0 = (remotes as unknown as {push: () => Promise<unknown>}).push();
        await confirmModal();
        await p0;
        expect(pullArgs).toHaveLength(1);
        expect((pullArgs[0] as unknown[])[1]).toBe(preStatus);
        pullArgs.length = 0;

        // Case 1: locked during dialog -> passes fresh `liveStatus` (stamp s2 !== s0) to folder.locked and notifies instead of calling pull:
        currentStatus = staleSeen;
        isLocked = true;
        const p1 = (remotes as unknown as {push: () => Promise<unknown>}).push();
        await vi.waitFor(() => expect(body.all.some(e => e.tag === "form")).toBe(true));
        currentStatus = liveStatus;
        await confirmModal();
        await p1;
        expect(pullArgs).toHaveLength(0);
        expect(lockedArgs.at(-1)).toBe(liveStatus);
        expect(told.at(-1)).toContain("다른 Git 작업이 진행 중");
        isLocked = false;

        // Case 1b: untrusted config/hook during dialog -> emits accurate untrusted message instead of claiming another Git op is running:
        currentStatus = staleSeen;
        const pUntrusted = (remotes as unknown as {push: () => Promise<unknown>}).push();
        await vi.waitFor(() => expect(body.all.some(e => e.tag === "form")).toBe(true));
        currentStatus = {...liveStatus,untrusted:{id:"u1",commands:["hook"]}};
        await confirmModal();
        await pUntrusted;
        expect(pullArgs).toHaveLength(0);
        expect(told.at(-1)).toContain("허용하지 않은 설정이나 훅");

        // Case 2: isBusy during dialog -> notifies instead of calling pull:
        currentStatus = liveStatus;
        isBusy = true;
        const p1b = (remotes as unknown as {push: () => Promise<unknown>}).push();
        await confirmModal();
        await p1b;
        expect(pullArgs).toHaveLength(0);
        expect(told.at(-1)).toContain("다른 Git 작업이 진행 중");
        isBusy = false;

        // Case 3: active fetch during dialog -> notifies instead of calling pull:
        hasFetch = true;
        const p2 = (remotes as unknown as {push: () => Promise<unknown>}).push();
        await confirmModal();
        await p2;
        expect(pullArgs).toHaveLength(0);
        expect(told.at(-1)).toContain("가져오는 중이라");
        hasFetch = false;

        // Case 4: upstream changed during dialog -> notifies instead of fetching stale remote with mismatched upstream:
        currentStatus = staleSeen;
        const p2b = (remotes as unknown as {push: () => Promise<unknown>}).push();
        await vi.waitFor(() => expect(body.all.some(e => e.tag === "form")).toBe(true));
        currentStatus = {...liveStatus,upstream:"other/main"};
        await confirmModal();
        await p2b;
        expect(pullArgs).toHaveLength(0);
        expect(told.at(-1)).toContain("브랜치나 원격 연결이 바뀌어");

        // Case 5: clean post-dialog live status -> passes fresh `liveStatus` (stamp s2, behind 3), NOT stale `preStatus`!
        currentStatus = staleSeen;
        const p3 = (remotes as unknown as {push: () => Promise<unknown>}).push();
        await vi.waitFor(() => expect(body.all.some(e => e.tag === "form")).toBe(true));
        currentStatus = liveStatus;
        await confirmModal();
        await p3;
        expect(pullArgs).toHaveLength(1);
        expect((pullArgs[0] as unknown[])[1]).toBe(liveStatus);
    });
});
