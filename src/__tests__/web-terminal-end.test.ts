import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StandInElement, standInPage } from "./helpers/page-elements.js";

interface Drawn { options: {linkHandler: {activate(event: unknown, address: string): void}; macOptionClickForcesSelection?: boolean; altClickMovesCursor?: boolean}; modes: {mouseTrackingMode?: string}; type(data: string): void; key(event: object): boolean; input(text: string): void; click(data: string): void; asks: ((params: number[]) => boolean)[] }
const {ask,drawn} = vi.hoisted(() => ({ask:vi.fn(async (_question: {text?: string; signal?: AbortSignal}) => true),drawn:[] as unknown[]}));
vi.mock("../../web/app/questions",() => ({ask}));
vi.mock("@xterm/xterm",() => ({Terminal:class {
    type: (data: string) => void = () => undefined;
    constructor(public options: object) { drawn.push(this); }
    cols = 80; rows = 24; modes = {}; buffer = {active:{type:"normal"}}; unicode = {activeVersion:"6"}; asks: ((params: number[]) => boolean)[] = []; parser = {registerCsiHandler:(_id: object, ask: (params: number[]) => boolean) => { this.asks.push(ask); }};
    loadAddon() { /* nothing to load */ }
    focus() { /* nobody types */ }
    paste(text: string) { this.type(text); }
    onData(type: (data: string) => void) { this.type = type; }
    click: (data: string) => void = () => undefined;
    rendered: () => void = () => undefined;
    onRender(rendered: () => void) { this.rendered = rendered; }
    onBinary(click: (data: string) => void) { this.click = click; }
    key: (event: object) => boolean = () => true;
    attachCustomKeyEventHandler(key: (event: object) => boolean) { this.key = key; }
    input(text: string) { this.type(text); }
    open(root: StandInElement) { const screen = new StandInElement("div"); screen.className = "xterm-screen"; root.append(screen); }
    /** Answers what the program asks about the terminal. */
    write(data: string, done: () => void) { if (data.includes("\x1b[c")) this.type("\x1b[?1;2c"); done(); }
    resize() { /* nothing is drawn */ }
    dispose() { /* nothing is held */ }
}}));
vi.mock("@xterm/addon-fit",() => ({FitAddon:class { proposeDimensions() { return undefined; } }}));
vi.mock("../../web/app/theme",() => ({onTheme:() => () => undefined}));
vi.mock("../../web/terminal/theme",() => ({terminalTheme:() => ({})}));
vi.mock("../../web/app/client",async load => ({...await load<object>(),openTabs:async () => ["c"]}));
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
    const sent: string[] = [], bytes: string[] = [];
    const request = async (name: string, input: {after: number; wait: number; data: string; bytes?: true}, signal?: AbortSignal) => {
        if (name === "sessionInput") { sent.push(input.data); if (input.bytes) bytes.push(input.data); return {}; }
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
    return {view,term,sent,bytes,image,print,waits:() => vi.waitFor(() => expect(waiting).toBe(true)),cut(next: boolean) { fail = next; wake(); }};
}

it("tells a program of the mouse that takes its place as bytes, and marks what is no text", async () => {
    const {view,term,sent,bytes} = await typing(), near = "\x1b[M !!", far = "\x1b[M \xa0!", up = "\x1b[M#\xa0!";
    for (const report of [near,far,up]) term.click(report);
    // Those that wait together go together.
    await vi.waitFor(() => expect(sent).toEqual([near,far + up]));
    expect(bytes).toEqual([far + up]);
    expect(view.typing()).toBe(false);
    view.dispose();
});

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

it("leaves the text of a key to the syllable that it began, also when a busy computer comes to it only after the syllable", async () => {
    const {view,term,sent} = await typing(), target = {value:""}, tell = (name: string) => view.root.dispatchEvent(new Event(name));
    /** A key that the input method has, and what stands in the field before the page has a moment. */
    const key = async (leaves: string, syllable: boolean) => {
        expect(term.key({type:"keydown",keyCode:229,target})).toBe(false);
        if (syllable) tell("compositionstart");
        target.value = leaves;
        if (syllable) tell("compositionend");
        await new Promise(done => setTimeout(done,0));
    };
    await key("둘",true);
    await key("둘1",false);
    await key("둘",false);
    await vi.waitFor(() => expect(sent.join("")).toBe("1\x7f"));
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
});

/** A new session that nobody types into yet. The words come before the server has answered. */
async function atOnce(claim: () => Promise<{lease: number}>, read?: () => Promise<unknown>, typed = "seq 3\r", image = vi.fn()) {
    const sent: string[] = [];
    const request = async (name: string, input: {data: string; wait: number}, signal?: AbortSignal) => {
        if (name === "sessionInput") { sent.push(input.data); return {}; }
        if (name === "sessionClaim") return claim();
        if (name !== "sessionRead") return {};
        if (input.wait) await new Promise<void>((_,stop) => { signal!.addEventListener("abort",() => { stop(new Error("aborted")); }); });
        return read ? read() : {data:"",cursor:0,end:0,gap:false,owner:false,exited:false,state:"running",cols:80,rows:24};
    };
    const view = openTerminal({project:"p",id:"s"},{request:request as never,image,client:"c",ended:vi.fn()},true), term = drawn.at(-1) as Drawn;
    Object.assign(view.root,{clientHeight:100,clientWidth:100});
    view.known("running");
    view.setVisible(true);
    for (const key of typed) term.type(key);
    return {view,term,sent};
}
it("keeps what is typed while a new session is being connected, from its first letter and in its order", async () => {
    let grant: ((lease: {lease: number}) => void) | undefined;
    const {view,term,sent} = await atOnce(() => new Promise(done => { grant = done; }));
    await vi.waitFor(() => { expect(view.status().state).toBe("running"); });
    for (const key of "ls") term.type(key);
    await vi.waitFor(() => { expect(grant).toBeDefined(); });
    expect(sent).toEqual([]);
    grant!({lease:1});
    await vi.waitFor(() => { expect(sent.join("")).toBe("seq 3\rls"); });
    expect(view.status().owner).toBe(true);
    expect(view.status().note).toBeUndefined();
    view.dispose();
});
it.each([["another window types",() => Promise.reject(new Error("held")),undefined],
    ["the server cannot be reached",async () => ({lease:1}),refuse("offline")]] as const)("sends nothing and says so when %s",async (_,claim,read) => {
    const {view,sent} = await atOnce(claim,read);
    await vi.waitFor(() => { expect(view.status().note?.text).toMatch(/전달하지 않았습니다/); });
    expect(sent).toEqual([]);
    view.dispose();
});

describe("what is given to a terminal that is still being connected",() => {
    const png = new File(["x"],"a.png",{type:"image/png"}), pdf = new File(["x"],"a.pdf",{type:"application/pdf"});
    const paste = (view: {root: HTMLElement}, text: string, files: File[] = []) => view.root.dispatchEvent(Object.assign(new Event("paste",{cancelable:true}),{clipboardData:{files,types:[],getData:() => text}}));
    async function waiting(image = vi.fn()) {
        let grant!: () => void, asked = false;
        const all = await atOnce(() => new Promise(done => { asked = true; grant = () => { done({lease:1}); }; }),undefined,"rm -r ",image);
        return {...all,ready:() => vi.waitFor(() => { expect(asked).toBe(true); }),grant:() => { grant(); }};
    }
    const later = () => new Promise(done => setTimeout(done,50));

    it("sends pasted text and pictures where the user put them between the keys",async () => {
        const {view,term,sent,ready,grant} = await waiting(vi.fn(async () => ({path:"/images/1.png"})));
        paste(view,"old ");
        paste(view,"",[png]);
        term.type("\r");
        await ready();
        expect(sent).toEqual([]);
        expect(view.typing()).toBe(true);
        grant();
        await vi.waitFor(() => { expect(sent.join("")).toBe("rm -r old /images/1.png \r"); },3000);
        expect(view.typing()).toBe(false);
        view.dispose();
    });
    it.each([["a file that is no picture",(view: {root: HTMLElement}) => paste(view,"",[pdf]),"그림만"],["a paste that is too large",(view: {root: HTMLElement}) => paste(view,"x".repeat(3_000_000)),"너무 큽니다"]] as const)(
        "sends nothing behind %s, and says both",async (_,give,why) => {
            const {view,term,sent,ready,grant} = await waiting();
            give(view);
            term.type("\r");
            await ready();
            grant();
            await vi.waitFor(() => { expect(view.status().note?.text).toMatch(new RegExp(why + ".*그 뒤에 입력한 것도 보내지 않았으니")); });
            await later();
            expect(sent.join("")).toBe("rm -r ");
            view.dispose();
        });
    it("sends nothing of it after the terminal was hidden, and still says so when the user is back",async () => {
        const {view,term,sent,ready,grant} = await waiting();
        term.type("\r");
        view.setVisible(false);
        expect(view.status().note?.text).toMatch(/다시 입력하세요/);
        view.setVisible(true);
        await ready();
        grant();
        await vi.waitFor(() => { expect(view.status()).toMatchObject({owner:true,answered:true}); });
        await later();
        expect(sent).toEqual([]);
        expect(view.status().note?.text).toMatch(/다시 입력하세요/);
        view.dispose();
    });
});

// The rows belong to the larger window that types. Their end is in sight, which is empty after a short output.
it.each([["a short output",["$ echo","hello","$"],2,"-140px"],["an output that ends a little below the middle",Array.from({length:14},() => "x"),13,"-100px"],
    ["a line that is typed below everything",["$ echo"],23,""],["a full screen",Array.from({length:24},() => "x"),0,""]])("shows %s in a window that is lower than the rows", (_title,lines,cursorY,moved) => {
    const view = openTerminal({project:"p",id:"s"},{request:async () => new Promise(() => undefined),image:vi.fn(),client:"c",ended:vi.fn()},true), root = view.root as unknown as StandInElement;
    const rows = Object.assign(new StandInElement("div"),{className:"xterm",offsetHeight:240}), screen = Object.assign(new StandInElement("div"),{className:"xterm-screen",clientHeight:240});
    Object.assign(root,{clientHeight:100}); rows.append(screen); root.append(rows);
    const term = drawn.at(-1) as {buffer: object; rendered(): void};
    term.buffer = {active:{type:"normal",baseY:0,cursorY,getLine:(y: number) => ({translateToString:() => lines[y] ?? ""})}};
    term.rendered(); expect(rows.style.marginBottom).toBe(moved);
    // A window that has room for all rows needs nothing of it, and the full screen of a program has no end.
    Object.assign(root,{clientHeight:240}); term.rendered(); expect(rows.style.marginBottom).toBe("");
    Object.assign(root,{clientHeight:100}); Object.assign(term.buffer,{active:{type:"alternate"}}); term.rendered(); expect(rows.style.marginBottom).toBe("");
    view.dispose();
});
