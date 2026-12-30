import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StandInElement, standInPage } from "./helpers/page-elements.js";

interface Drawn { options: {linkHandler: {activate(event: unknown, address: string): void}; macOptionClickForcesSelection?: boolean; altClickMovesCursor?: boolean}; modes: {mouseTrackingMode?: string}; type(data: string): void; asks: ((params: number[]) => boolean)[] }
const {ask,drawn} = vi.hoisted(() => ({ask:vi.fn(async (_question: {text?: string; signal?: AbortSignal}) => true),drawn:[] as unknown[]}));
vi.mock("../../web/app/questions",() => ({ask}));
vi.mock("@xterm/xterm",() => ({Terminal:class {
    type: (data: string) => void = () => undefined;
    constructor(public options: object) { drawn.push(this); }
    cols = 80; rows = 24; modes = {}; buffer = {active:{type:"normal"}}; unicode = {activeVersion:"6"}; asks: ((params: number[]) => boolean)[] = []; parser = {registerCsiHandler:(_id: object, ask: (params: number[]) => boolean) => { this.asks.push(ask); }};
    loadAddon() { /* nothing to load */ }
    focus() { /* nobody types */ }
    onData(type: (data: string) => void) { this.type = type; }
    attachCustomKeyEventHandler() { /* nobody types */ }
    open(root: StandInElement) { const screen = new StandInElement("div"); screen.className = "xterm-screen"; root.append(screen); }
    /** Answers what the program asks about the terminal. */
    write(data: string, done: () => void) { if (data.includes("\x1b[c")) this.type("\x1b[?1;2c"); done(); }
    resize() { /* nothing is drawn */ }
    dispose() { /* nothing is held */ }
}}));
vi.mock("@xterm/addon-fit",() => ({FitAddon:class { proposeDimensions() { return undefined; } }}));
vi.mock("../../web/app/theme",() => ({onTheme:() => () => undefined}));
vi.mock("../../web/terminal/theme",() => ({terminalTheme:() => ({})}));
import { openTerminal } from "../../web/terminal/terminal.js";

/** Whether the terminal that was opened last is in view. */
let inView: (now: boolean) => void;
beforeEach(() => {
    standInPage();
    Object.assign(document,{hidden:false,hasFocus:() => true});
    vi.stubGlobal("window",{setTimeout});
    vi.stubGlobal("requestAnimationFrame",(run: () => void) => setTimeout(run));
    vi.stubGlobal("cancelAnimationFrame",clearTimeout);
    vi.stubGlobal("ResizeObserver",class { observe() { /* never resized */ } disconnect() { /* nothing to end */ } });
    vi.stubGlobal("IntersectionObserver",class {
        constructor(tell: (entries: {isIntersecting: boolean}[]) => void) { inView = now => { tell([{isIntersecting:now}]); }; }
        observe() { setTimeout(() => { inView(true); }); }
        disconnect() { /* nothing to end */ }
    });
});
afterEach(() => { vi.unstubAllGlobals(); });

/** A terminal on screen whose list says that it runs, until its first read finds the end. */
async function ended(read: () => Promise<unknown>) {
    const over = vi.fn();
    const view = openTerminal({project:"p",id:"s"},{request:read as never,image:vi.fn(),client:"c",ended:over},true);
    Object.assign(view.root,{clientHeight:100,clientWidth:100});
    view.known("running");
    expect(view.status().state).toBe("running");
    view.setVisible(true);
    await vi.waitFor(() => expect(over).toHaveBeenCalledOnce());
    return view;
}
const refuse = (code: string) => async () => { throw Object.assign(new Error(code),{code}); };
const exit = async () => ({data:"",cursor:0,gap:false,owner:false,exited:true,state:"running",cols:80,rows:24});

it.each([["lost",refuse("owner-absent")],["gone",refuse("not-found")],["exited",exit]] as const)(
    "stays %s although a list from before still says that the session runs",async (state,read) => {
        const view = await ended(read);
        expect(view.status().state).toBe(state);
        view.known("running");
        expect(view.status().state).toBe(state);
        view.dispose();
    });

it("takes from the list how a session without its owner ended, but nothing about a removed one", async () => {
    const lost = await ended(refuse("owner-absent"));
    lost.known("unknown");
    expect(lost.status().state).toBe("unknown");
    lost.known("exited");
    expect(lost.status().state).toBe("exited");
    const gone = await ended(refuse("not-found"));
    gone.known("exited");
    expect(gone.status().state).toBe("gone");
});

it("ends a session although another window has taken the input meanwhile", async () => {
    let lease = 1;
    const asked: [string,{lease?: number}][] = [];
    const request = async (name: string, input: {lease?: number}) => {
        asked.push([name,input]);
        if (name === "sessionClaim") return {lease:++lease};
        if (name === "sessionStop" && input.lease !== lease) throw Object.assign(new Error("x"),{code:"stale-lease"});
        return name === "sessionStop" ? {} : new Promise(() => undefined);
    };
    const view = openTerminal({project:"p",id:"s"},{request:request as never,image:vi.fn(),client:"c",ended:vi.fn()},true);
    await view.claim();
    expect(view.status().owner).toBe(true);
    // Another window claims, and nothing tells this one.
    lease++;
    await view.stop();
    expect(asked.filter(([name]) => name === "sessionStop")).toHaveLength(1);
    view.dispose();
});

it("still sends sessionStop on a drained unknown-state terminal and when disposed during claim (H5)", async () => {
    const asked: [string,{lease?: number}][] = [];
    const over = vi.fn();
    const drainedRequest = async (name: string, input: {lease?: number}) => {
        asked.push([name,input]);
        if (name === "sessionRead") throw Object.assign(new Error("owner-absent"),{code:"owner-absent"});
        if (name === "sessionClaim") return {lease:7};
        return {};
    };
    const lost = openTerminal({project:"p",id:"s"},{request:drainedRequest as never,image:vi.fn(),client:"c",ended:over},true);
    Object.assign(lost.root,{clientHeight:100,clientWidth:100});
    lost.setVisible(true);
    await vi.waitFor(() => expect(over).toHaveBeenCalledOnce());
    expect(lost.status().state).toBe("lost");
    await lost.stop();
    expect(asked.filter(([name]) => name === "sessionStop")).toEqual([["sessionStop",expect.objectContaining({lease:7})]]);
    expect(lost.status().owner).toBe(false);
    lost.dispose();

    // Also when disposed while sessionClaim is in flight after user confirmed stop.
    let resolveClaim!: (v: {lease: number}) => void;
    const asked2: [string,{lease?: number}][] = [];
    const disposedRequest = async (name: string, input: {lease?: number}) => {
        asked2.push([name,input]);
        if (name === "sessionClaim") return new Promise<{lease: number}>(done => { resolveClaim = done; });
        return {};
    };
    const gone = openTerminal({project:"p",id:"s2"},{request:disposedRequest as never,image:vi.fn(),client:"c",ended:vi.fn()},true);
    const stopping = gone.stop();
    gone.dispose();
    resolveClaim({lease:9});
    await stopping;
    expect(asked2.filter(([name]) => name === "sessionStop")).toEqual([["sessionStop",expect.objectContaining({lease:9})]]);
});

it("turns an offline input note into an undelivered warning on reconnect until the next key (M3)", async () => {
    let failInput = true;
    const request = async (name: string) => {
        if (name === "sessionInput" && failInput) throw Object.assign(new Error("offline"),{code:"offline"});
        if (name === "sessionRead") return {data:"",cursor:0,end:0,gap:false,owner:true,lease:1,sequence:0,exited:false,state:"running",cols:80,rows:24};
        return {};
    };
    const view = openTerminal({project:"p",id:"s"},{request:request as never,image:vi.fn(),client:"c",ended:vi.fn()},true), term = drawn.at(-1) as Drawn;
    try {
        Object.assign(view.root,{clientHeight:100,clientWidth:100});
        view.setVisible(true);
        await vi.waitFor(() => expect(view.status()).toMatchObject({owner:true,answered:true}));
        term.type("x");
        // Reconnect read runs immediately after the failed input: the note must warn that the last input was not delivered.
        await vi.waitFor(() => expect(view.status().note?.text).toContain("마지막 입력이 전달되지 않았습니다"),{timeout:2000});
        // Typing again clears the undelivered note.
        failInput = false;
        term.type("y");
        expect(view.status().note).toBeUndefined();
    } finally { view.dispose(); }
});

it("does not take a session that the list knows as ended for a lost one, also when nothing keeps its output any more", async () => {
    const over = vi.fn(), view = openTerminal({project:"p",id:"s"},{request:refuse("owner-absent") as never,image:vi.fn(),client:"c",ended:over},true);
    Object.assign(view.root,{clientHeight:100,clientWidth:100});
    view.known("exited");
    view.setVisible(true);
    await vi.waitFor(() => expect(over).toHaveBeenCalledOnce());
    expect(view.status()).toMatchObject({state:"exited",note:{kind:"info"}});
    view.dispose();
});

/** A terminal that this window types into, whose program prints what the test says. */
async function typing() {
    let output = "", fail = false, waiting = false, wake = () => { /* nobody reads yet */ };
    const sent: string[] = [];
    const request = async (name: string, input: {after: number; wait: number; data: string}, signal?: AbortSignal) => {
        if (name === "sessionInput") { sent.push(input.data); return {}; }
        if (name !== "sessionRead") return {};
        if (input.wait && input.after === output.length) {
            waiting = true;
            try { await new Promise<void>((done,stop) => { wake = done; signal!.addEventListener("abort",() => stop(new Error("aborted"))); }); }
            finally { waiting = false; }
        }
        if (fail) throw Object.assign(new Error("offline"),{code:"offline"});
        return {data:output.slice(input.after),cursor:output.length,end:output.length,gap:false,owner:true,lease:1,sequence:0,exited:false,state:"running",cols:80,rows:24};
    };
    const image = vi.fn(), view = openTerminal({project:"p",id:"s"},{request:request as never,image,client:"c",ended:vi.fn()},true), term = drawn.at(-1) as Drawn;
    Object.assign(view.root,{clientHeight:100,clientWidth:100});
    const print = (text: string) => { output += text; wake(); };
    view.setVisible(true);
    print("$ ");
    await vi.waitFor(() => expect(view.status()).toMatchObject({owner:true,answered:true}));
    return {view,term,sent,image,print,waits:() => vi.waitFor(() => expect(waiting).toBe(true)),cut(next: boolean) { fail = next; wake(); }};
}
const question = "\x1b[c", answer = "\x1b[?1;2c";

it("answers a program only while it follows the output, not what was asked while it was hidden or cut off", async () => {
    const {view,term,sent,print,waits,cut} = await typing();
    await waits();
    print(question);
    await vi.waitFor(() => expect(sent).toEqual([answer]));
    view.setVisible(false);
    print(question + "$ ");
    view.setVisible(true);
    // The user is back at once, and what they do counts before the old output is there.
    term.type("a");
    await vi.waitFor(() => expect(sent).toEqual([answer,"a"]));
    await new Promise(done => setTimeout(done,100));
    expect(sent).toEqual([answer,"a"]);
    print(question);
    await vi.waitFor(() => expect(sent).toEqual([answer,"a",answer]));
    cut(true);
    await vi.waitFor(() => expect(view.status().connected).toBe(false));
    print(question + "$ ");
    cut(false);
    view.wake();
    await vi.waitFor(() => expect(view.status().connected).toBe(true));
    await waits();
    expect(sent).toHaveLength(3);
    print(question);
    await vi.waitFor(() => expect(sent).toHaveLength(4));
    view.dispose();
});

it("answers what a program asks after the user is back, although it printed nothing meanwhile", async () => {
    const {view,sent,print,waits} = await typing();
    await waits();
    view.setVisible(false);
    await new Promise(done => setTimeout(done,0));
    view.setVisible(true);
    await waits();
    print(question);
    await vi.waitFor(() => expect(sent).toEqual([answer]));
    await waits();
    // Out of view for a moment, while the page goes on waiting for output.
    inView(false);
    inView(true);
    print(question);
    await vi.waitFor(() => expect(sent).toEqual([answer,answer]));
    view.dispose();
});

it("sends nothing for a composition that ends without a text", async () => {
    const {view,term,sent} = await typing();
    term.type("");
    expect(view.typing()).toBe(false);
    term.type("a");
    await vi.waitFor(() => expect(sent).toEqual(["a"]));
    view.dispose();
});

it("lets Option select on a Mac while a program takes the mouse, and select columns or move the cursor otherwise", async () => {
    const {view,term} = await typing();
    for (const [mode,forced] of [["none",false],["any",true],["none",false]] as const) {
        term.modes.mouseTrackingMode = mode;
        view.root.dispatchEvent(new Event("mousedown"));
        expect(term.options.macOptionClickForcesSelection).toBe(forced);
        // The arrow keys of a click would go to that program.
        expect(term.options.altClickMovesCursor).toBe(!forced);
    }
    view.dispose();
});

it("opens a link of a program after showing its address", async () => {
    const {view,term} = await typing(), open = vi.fn();
    Object.assign(window,{open});
    ask.mockResolvedValueOnce(false);
    term.options.linkHandler.activate({},"https://example.org/a");
    await vi.waitFor(() => expect(ask).toHaveBeenCalledOnce());
    expect(ask.mock.calls[0][0].text).toContain("https://example.org/a");
    await new Promise(done => setTimeout(done,0));
    expect(open).not.toHaveBeenCalled();
    term.options.linkHandler.activate({},"https://example.org/a");
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith("https://example.org/a","_blank","noopener,noreferrer"));
    view.dispose();
});

it("takes the question about a link away with its terminal", async () => {
    const {view,term} = await typing(), signal = () => ask.mock.calls.at(-1)![0].signal!;
    Object.assign(window,{open:vi.fn()});
    term.options.linkHandler.activate({},"https://example.org/a");
    await vi.waitFor(() => expect(signal().aborted).toBe(false));
    view.setVisible(false);
    expect(signal().aborted).toBe(true);
    view.setVisible(true);
    term.options.linkHandler.activate({},"https://example.org/a");
    expect(signal().aborted).toBe(false);
    view.dispose();
    expect(signal().aborted).toBe(true);
});

describe("files given to a terminal",() => {
    const png = new File(["x"],"화면.png",{type:"image/png"}), pdf = new File(["x"],"요구 사항.pdf",{type:"application/pdf"});
    const give = (type: "paste" | "drop" | "dragover", files: File[]) => {
        const data = {files,types:files.length ? ["Files"] : [],getData:() => ""};
        return Object.assign(new Event(type,{cancelable:true}),type === "paste" ? {clipboardData:data} : {dataTransfer:data});
    };
    const holding = (read: () => Promise<unknown>) => { vi.stubGlobal("navigator",{clipboard:{read:vi.fn(read)}}); };

    it("takes a dropped picture like a pasted one, and leaves nothing to the browser",async () => {
        const {view,sent,image} = await typing();
        image.mockResolvedValue({path:"/images/1.png"});
        for (const type of ["dragover","drop"] as const) {
            const event = give(type,[png]);
            view.root.dispatchEvent(event);
            expect(event.defaultPrevented).toBe(true);
        }
        await vi.waitFor(() => expect(sent).toEqual(["/images/1.png "]));
        expect(image).toHaveBeenCalledExactlyOnceWith("p","s",png);
        view.dispose();
    });
    it.each(["paste","drop"] as const)("says after a %s that another file cannot go this way",async type => {
        const {view,image} = await typing();
        view.root.dispatchEvent(give(type,[pdf]));
        expect(view.status().note).toMatchObject({kind:"state",text:expect.stringContaining("그림만")});
        expect(image).not.toHaveBeenCalled();
        view.dispose();
    });
    it("keeps what it says until the user types, also when the program asks where the cursor is",async () => {
        const {view,term,sent} = await typing();
        view.root.dispatchEvent(give("drop",[pdf]));
        expect(term.asks[0]([6])).toBe(false);
        term.type("\x1b[5;3R");
        await vi.waitFor(() => expect(sent).toEqual(["\x1b[5;3R"]));
        expect(view.status().note).toBeDefined();
        // Shift+F3 looks the same.
        term.type("\x1b[1;2R");
        expect(view.status().note).toBeUndefined();
        view.dispose();
    });
    it("looks for the picture that a paste as plain text does not mention",async () => {
        const {view,sent,image} = await typing();
        image.mockResolvedValue({path:"/images/2.png"});
        holding(async () => [{types:["image/png"],getType:async () => png}]);
        view.root.dispatchEvent(give("paste",[]));
        await vi.waitFor(() => expect(sent).toEqual(["/images/2.png "]));
        holding(async () => { throw new Error("not allowed"); });
        view.root.dispatchEvent(give("paste",[]));
        await new Promise(done => setTimeout(done));
        expect(image).toHaveBeenCalledOnce();
        expect(view.status().note).toBeUndefined();
        view.dispose();
    });
    it("stops in-flight read writes, image uploads, IME timers, and invalid links cleanly on dispose or claim (Batch 8)", async () => {
        // 1) dispose() during pending term.write in read() does not invoke ports.ended() or printed listeners.
        let finishWrite: (() => void) | undefined;
        let readCount = 0;
        const over = vi.fn(), printed = vi.fn();
        const view1 = openTerminal({project:"p",id:"s"},{request:(async (name: string) => {
            if (name === "sessionRead" && readCount++ === 0) return {data:"hello",cursor:5,end:5,gap:false,owner:true,lease:1,sequence:0,exited:true,state:"exited",cols:80,rows:24};
            return new Promise(() => undefined);
        }) as never,image:vi.fn(),client:"c",ended:over},true);
        const term1 = drawn.at(-1) as {write(data: string, done: () => void): void};
        term1.write = (_data,done) => { finishWrite = done; };
        view1.onPrinted(printed);
        Object.assign(view1.root,{clientHeight:100,clientWidth:100});
        view1.setVisible(true);
        await vi.waitFor(() => expect(finishWrite).toBeDefined());
        view1.dispose();
        finishWrite!();
        await new Promise(done => setTimeout(done,10));
        expect(over).not.toHaveBeenCalled();
        expect(printed).not.toHaveBeenCalled();

        // 2) dispose() while dropped image upload is pending never sends sessionInput or calls status listeners.
        let resolveImage!: (r: {path: string}) => void;
        const {view:view2,sent:sent2,image:image2,term:term2} = await typing();
        image2.mockImplementationOnce(() => new Promise<{path: string}>(ok => { resolveImage = ok; }));
        const onStatus = vi.fn();
        view2.onStatus(onStatus);
        view2.root.dispatchEvent(give("drop",[png]));
        onStatus.mockClear();
        view2.dispose();
        resolveImage({path:"/images/late.png"});
        await new Promise(done => setTimeout(done,10));
        expect(sent2).toEqual([]);
        expect(onStatus).not.toHaveBeenCalled();

        // 3) Invalid link URL does not reject unhandled (flush microtasks to verify).
        let rejected = false;
        const onReject = () => { rejected = true; };
        process.once("unhandledRejection",onReject);
        term2.options.linkHandler.activate({},"not a valid url");
        await new Promise(done => setTimeout(done,10));
        process.off("unhandledRejection",onReject);
        expect(rejected).toBe(false);

        // 4) Back-to-back compositionend cancels first timer so first timer firing does not reset second syllable's completed flag.
        const {view:view3} = await typing();
        const queued: {id: number; fn: () => void; cleared: boolean}[] = [];
        let nextTimerId = 9000;
        const realSet = globalThis.setTimeout, realClear = globalThis.clearTimeout;
        vi.stubGlobal("setTimeout",(fn: () => void) => { const entry = {id:++nextTimerId,fn,cleared:false}; queued.push(entry); return entry.id; });
        vi.stubGlobal("clearTimeout",(id: number) => { const hit = queued.find(e => e.id === id); if (hit) hit.cleared = true; });
        try {
            view3.root.dispatchEvent(new Event("compositionend"));
            const firstTimer = queued.at(-1)!;
            view3.root.dispatchEvent(new Event("compositionend"));
            expect(firstTimer.cleared).toBe(true);
            if (!firstTimer.cleared) firstTimer.fn();
            const inputEv = Object.assign(new Event("input",{bubbles:true}),{inputType:"insertText"});
            const stopSpy = vi.spyOn(inputEv,"stopPropagation");
            view3.root.dispatchEvent(inputEv);
            expect(stopSpy).toHaveBeenCalledOnce();
        } finally {
            vi.stubGlobal("setTimeout",realSet);
            vi.stubGlobal("clearTimeout",realClear);
        }
        view3.dispose();

        // 5) claim() and stop() preserve undelivered note and convert offlineNote to undelivered while clearing offlineNote.
        let nextLease = 1;
        let failInput = true;
        const view4 = openTerminal({project:"p",id:"s"},{request:(async (name: string) => {
            if (name === "sessionClaim") return {lease:++nextLease};
            if (name === "sessionStop") return {};
            if (name === "sessionInput" && failInput) throw Object.assign(new Error("offline"),{code:"offline"});
            return new Promise(() => undefined);
        }) as never,image:vi.fn(),client:"c",ended:vi.fn()},true);
        const term4 = drawn.at(-1) as Drawn;
        Object.assign(view4.root,{clientHeight:100,clientWidth:100});
        view4.known("running");
        await view4.claim();
        term4.type("a");
        await vi.waitFor(() => expect(view4.status().note?.text).toContain("연결이 끊겨"));
        failInput = false;
        await view4.claim();
        expect(view4.status().note?.text).toContain("마지막 입력이 전달되지 않았습니다");
        // Calling claim/stop again keeps the undelivered note (offlineNote was cleared).
        await view4.stop();
        expect(view4.status().note?.text).toContain("마지막 입력이 전달되지 않았습니다");
        view4.dispose();
    });

    it("cancels inherit() if claim() or stop() runs while openTabs() is pending, and marks zero-output exited session empty (Step 4 P2A-11 & P2A-13)", async () => {
        // P2A-11: openTabs() hangs on navigator.locks.query; claim()/stop() runs meanwhile -> inherit() must NOT issue a second sessionClaim!
        let releaseLocks!: (v: {held: {name: string}[]}) => void;
        vi.stubGlobal("navigator",{locks:{query:() => new Promise(ok => { releaseLocks = ok; })}});
        const claims: unknown[] = [], stops: unknown[] = [];
        let lease = 1;
        let readN = 0;
        const view = openTerminal({project:"p",id:"s-race"},{request:(async (name: string, params: unknown) => {
            if (name === "sessionRead") {
                if (++readN === 1) return {data:"$ ",cursor:2,end:2,gap:false,owner:false,exited:false,state:"running",cols:80,rows:24};
                return new Promise(() => undefined);
            }
            if (name === "sessionClaim") { claims.push(params); return {lease:++lease}; }
            if (name === "sessionStop") { stops.push(params); return {}; }
            return {};
        }) as never,image:vi.fn(),client:"c",ended:vi.fn()},true);
        try {
            Object.assign(view.root,{clientHeight:100,clientWidth:100});
            view.known("running");
            view.setVisible(true);
            await vi.waitFor(() => expect(releaseLocks).toBeTypeOf("function"));
            // User clicks stop() while inherit() is suspended inside openTabs():
            const stopDone = view.stop();
            await vi.waitFor(() => expect(claims).toHaveLength(1));
            releaseLocks({held:[]});
            await stopDone;
            await new Promise(r => setTimeout(r,20));
            expect(claims).toHaveLength(1);
            expect(stops).toEqual([expect.objectContaining({lease:2})]);
        } finally { view.dispose(); }

        // P2A-13: zero-output exited session ({data:"", cursor:0, gap:false, exited:true}) sets status.empty = true.
        const over = vi.fn();
        const emptyView = openTerminal({project:"p",id:"s-empty"},{request:(async (name: string) => {
            if (name === "sessionRead") return {data:"",cursor:0,end:0,gap:false,owner:false,exited:true,state:"exited",cols:80,rows:24};
            return {};
        }) as never,image:vi.fn(),client:"c",ended:over},true);
        try {
            Object.assign(emptyView.root,{clientHeight:100,clientWidth:100});
            emptyView.setVisible(true);
            await vi.waitFor(() => expect(over).toHaveBeenCalledOnce());
            expect(emptyView.status()).toMatchObject({state:"exited",empty:true});
        } finally { emptyView.dispose(); }

        // P2A-13 (evicted-only exit): gap with lost > 0 means output existed before eviction, so exited must NOT mark empty: true!
        const overEvicted = vi.fn();
        const evictedView = openTerminal({project:"p",id:"s-evicted"},{request:(async (name: string) => {
            if (name === "sessionRead") return {data:"",cursor:0,end:0,gap:true,missing:{from:0,to:100},owner:false,exited:true,state:"exited",cols:80,rows:24};
            return {};
        }) as never,image:vi.fn(),client:"c",ended:overEvicted},true);
        try {
            Object.assign(evictedView.root,{clientHeight:100,clientWidth:100});
            evictedView.setVisible(true);
            await vi.waitFor(() => expect(overEvicted).toHaveBeenCalledOnce());
            expect(evictedView.status()).toMatchObject({state:"exited"});
            expect(evictedView.status().empty).not.toBe(true);
        } finally { evictedView.dispose(); }
    });

    it("uses ended-session offline copy when sessionRead fails offline on an exited session or when known('exited') arrives while offline (Pass 6 terminal #1)", async () => {
        const {RequestError} = await import("../../web/app/contract.js");
        const view1 = openTerminal({project:"p",id:"s-exited-off"},{request:(async (name: string) => {
            if (name === "sessionRead") throw new RequestError("offline","offline",undefined,{kind:"outside"});
            return {};
        }) as never,image:vi.fn(),client:"c",ended:vi.fn()},true);
        try {
            Object.assign(view1.root,{clientHeight:100,clientWidth:100});
            view1.known("exited");
            view1.setVisible(true);
            await vi.waitFor(() => expect(view1.status().trouble).toBeDefined());
            expect(view1.status().trouble!.text).toContain("출력을 읽지 못했습니다");
            expect(view1.status().trouble!.text).not.toContain("아직 실행 중일 수 있습니다");
        } finally { view1.dispose(); }

        // Connecting terminal fails offline first, then known("exited") arrives -> trouble immediately swaps to ended copy!
        const view2 = openTerminal({project:"p",id:"s-swap-off"},{request:(async (name: string) => {
            if (name === "sessionRead") throw new RequestError("unconfirmed","unconfirmed",undefined,{kind:"outside"});
            return {};
        }) as never,image:vi.fn(),client:"c",ended:vi.fn()},true);
        try {
            Object.assign(view2.root,{clientHeight:100,clientWidth:100});
            view2.setVisible(true);
            await vi.waitFor(() => expect(view2.status().trouble?.text).toContain("아직 실행 중일 수 있습니다"));
            view2.known("exited");
            expect(view2.status().state).toBe("exited");
            expect(view2.status().trouble!.text).toContain("출력을 읽지 못했습니다");
            expect(view2.status().trouble!.text).not.toContain("아직 실행 중일 수 있습니다");
        } finally { view2.dispose(); }
    });

    it("keeps offline undelivered note across key/paste and output.gap without picture, and does not burn inherit cooldown on local !placed() bailout (Pass 7 terminal #1, #2, #4)", async () => {
        const {RequestError} = await import("../../web/app/contract.js");

        // #1: Offline keydown/paste before first sessionRead keeps undelivered note and never shows "아직 연결하는 중..."
        let rejectRead!: (e: unknown) => void;
        let resolveRead!: (v: unknown) => void;
        let reads = 0;
        const view1 = openTerminal({project:"p",id:"s-p7-1"},{request:(async (name: string) => {
            if (name === "sessionRead") {
                reads++;
                return new Promise((res,rej) => { resolveRead = res; rejectRead = rej; });
            }
            return {};
        }) as never,image:vi.fn(),client:"c",ended:vi.fn()},true);
        try {
            Object.assign(view1.root,{clientHeight:100,clientWidth:100});
            view1.setVisible(true);
            await vi.waitFor(() => expect(reads).toBe(1));
            // Type early while connecting online -> then read fails offline -> forgo() sets undelivered:
            (drawn.at(-1) as Drawn).type("rm");
            rejectRead(new RequestError("offline","offline",undefined,{kind:"outside"}));
            await vi.waitFor(() => expect(view1.status().note?.text).toContain("마지막 입력이 전달되지 않았습니다"));
            // Dispatch keydown("x") and paste("ls") while offline:
            view1.root.dispatchEvent(Object.assign(new Event("keydown"),{key:"x",ctrlKey:false,metaKey:false,altKey:false}));
            view1.root.dispatchEvent(Object.assign(new Event("paste"),{clipboardData:{files:[],getData:() => "ls"},preventDefault(){},stopPropagation(){}}));
            expect(view1.status().note?.text).toContain("마지막 입력이 전달되지 않았습니다");
            expect(view1.status().note?.text).not.toContain("아직 연결하는 중");

            // #2: Reconnect sessionRead with output.gap (no picture) must preserve undelivered input note!
            await vi.waitFor(() => expect(reads).toBeGreaterThanOrEqual(2),{timeout:3000});
            resolveRead({data:"",cursor:500,end:500,gap:true,missing:{from:0,to:500},owner:true,lease:2,sequence:0,exited:false,state:"running",cols:80,rows:24});
            await vi.waitFor(() => expect(view1.status().connected).toBe(true));
            expect(view1.status().note?.text).toContain("마지막 입력이 전달되지 않았습니다");
        } finally { view1.dispose(); }

        // #4: Hiding terminal while inherit() awaits openTabs() must NOT burn 4s asked cooldown or flip answered = true!
        let releaseLocks!: (v: {held: {name: string}[]}) => void;
        let lockCalls = 0;
        vi.stubGlobal("navigator",{locks:{query:() => {
            lockCalls++;
            if (lockCalls === 1) return new Promise<{held: {name: string}[]}>(r => { releaseLocks = r; });
            return Promise.resolve({held:[]});
        }}});
        const waitsSeen: number[] = [];
        const claims: unknown[] = [];
        let readCalls = 0;
        const view4 = openTerminal({project:"p",id:"s-p7-4"},{request:(async (name: string, params?: Record<string,unknown>, signal?: AbortSignal) => {
            if (name === "sessionRead") {
                readCalls++;
                waitsSeen.push(Number(params?.wait ?? -1));
                if (readCalls === 1 || lockCalls >= 2) return {data:"$ ",cursor:2,end:2,gap:false,owner:claims.length > 0,exited:false,state:"running",cols:80,rows:24};
                return new Promise((_r,rej) => {
                    if (signal?.aborted) rej(new DOMException("aborted","AbortError"));
                    else signal?.addEventListener("abort",() => rej(new DOMException("aborted","AbortError")),{once:true});
                });
            }
            if (name === "sessionClaim") { claims.push(params); return {lease:5}; }
            return {};
        }) as never,image:vi.fn(),client:"c",ended:vi.fn()},true);
        try {
            Object.assign(view4.root,{clientHeight:100,clientWidth:100});
            view4.setVisible(true);
            await vi.waitFor(() => expect(lockCalls).toBe(1));
            // Hide before openTabs() resolves -> local !placed() bailout!
            view4.setVisible(false);
            releaseLocks({held:[]});
            await new Promise(r => setTimeout(r,20));
            expect(claims).toHaveLength(0);
            expect(view4.status().answered).toBe(false);
            // Immediately show again -> must NOT wait 4s cooldown or 5s long-poll; claims right away!
            lockCalls = 2;
            view4.setVisible(true);
            await vi.waitFor(() => expect(claims).toHaveLength(1));
            expect(waitsSeen.slice(0,2)).toEqual([0,0]);
            expect(view4.status()).toMatchObject({owner:true,answered:true});
        } finally { view4.dispose(); }
    });

    it("gates unsent/onSent on input.push acceptance and clears watchPaste notice on claim() (Pass 8 terminal #2 & #3)", async () => {
        // #2: Typing a line then rejecting Enter while !ready (after delivery failure, before recovery read settles) must NOT fire onSent or clear unsent!
        let failSend = false, holdRead = false;
        const sentSpy = vi.fn();
        const view2 = openTerminal({project:"p",id:"s-p8-2"},{request:(async (name: string, _params?: unknown, signal?: AbortSignal) => {
            if (name === "sessionRead") {
                if (holdRead) return new Promise((_r,rej) => {
                    if (signal?.aborted) rej(new DOMException("aborted","AbortError"));
                    else signal?.addEventListener("abort",() => rej(new DOMException("aborted","AbortError")),{once:true});
                });
                return {data:"$ ",cursor:2,end:2,gap:false,owner:true,lease:1,sequence:0,exited:false,state:"running",cols:80,rows:24};
            }
            if (name === "sessionInput") {
                if (failSend) throw Object.assign(new Error("stale"),{code:"stale-lease"});
                return {};
            }
            return {};
        }) as never,image:vi.fn(),client:"c",ended:vi.fn()},true);
        try {
            Object.assign(view2.root,{clientHeight:100,clientWidth:100});
            view2.onSent(sentSpy);
            view2.setVisible(true);
            await vi.waitFor(() => expect(view2.status()).toMatchObject({owner:true,answered:true}));
            const term = drawn.at(-1) as Drawn;
            term.type("hello");
            expect(view2.typing()).toBe(true);
            // Make next push fail delivery and hold recovery sessionRead so input stays !ready:
            failSend = true;
            holdRead = true;
            term.type("!");
            await vi.waitFor(() => expect(view2.status().note?.text).toContain("마지막 입력이 전달되지 않았습니다"));
            // Now press Enter while !ready -> push("\r") returns false -> must NOT clear unsent or fire onSent!
            term.type("\r");
            expect(sentSpy).not.toHaveBeenCalled();
            expect(view2.typing()).toBe(true);
            expect(view2.status().note?.text).toContain("마지막 입력이 전달되지 않았습니다");
        } finally { view2.dispose(); }

        // #3: Pasting while not owner shows watchPaste notice, and claiming ownership clears watchPaste immediately!
        let owner = false;
        const view3 = openTerminal({project:"p",id:"s-p8-3"},{request:(async (name: string, params?: {open?: unknown}) => {
            if (name === "sessionRead") return {data:"$ ",cursor:2,end:2,gap:false,owner,lease:owner ? 2 : undefined,sequence:0,exited:false,state:"running",cols:80,rows:24};
            if (name === "sessionClaim") {
                if (params?.open !== undefined) throw Object.assign(new Error("owned"),{code:"already-owned"});
                owner = true;
                return {lease:2};
            }
            return {};
        }) as never,image:vi.fn(),client:"c",ended:vi.fn()},true);
        try {
            Object.assign(view3.root,{clientHeight:100,clientWidth:100});
            view3.setVisible(true);
            await vi.waitFor(() => expect(view3.status()).toMatchObject({answered:true,owner:false}));
            view3.root.dispatchEvent(Object.assign(new Event("paste"),{clipboardData:{files:[],getData:() => "ls"},preventDefault(){},stopPropagation(){}}));
            expect(view3.status().note?.text).toBe("실행 중이고 이 창에서 입력하는 세션에만 붙여넣을 수 있습니다.");
            await view3.claim();
            expect(view3.status().owner).toBe(true);
            expect(view3.status().note).toBeUndefined();
        } finally { view3.dispose(); }
    });
});
