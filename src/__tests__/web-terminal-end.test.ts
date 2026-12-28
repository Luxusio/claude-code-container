import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StandInElement, standInPage } from "./helpers/page-elements.js";

vi.mock("@xterm/xterm",() => ({Terminal:class {
    options = {}; cols = 80; rows = 24; modes = {}; buffer = {active:{type:"normal"}}; unicode = {activeVersion:"6"}; parser = {registerCsiHandler() { /* not asked */ }};
    loadAddon() { /* nothing to load */ }
    onData() { /* nobody types */ }
    attachCustomKeyEventHandler() { /* nobody types */ }
    open(root: StandInElement) { const screen = new StandInElement("div"); screen.className = "xterm-screen"; root.append(screen); }
    write(_data: string, done: () => void) { done(); }
    resize() { /* nothing is drawn */ }
    dispose() { /* nothing is held */ }
}}));
vi.mock("@xterm/addon-fit",() => ({FitAddon:class { proposeDimensions() { return undefined; } }}));
vi.mock("../../web/app/theme",() => ({onTheme:() => () => undefined}));
vi.mock("../../web/terminal/theme",() => ({terminalTheme:() => ({})}));
import { openTerminal } from "../../web/terminal/terminal.js";

beforeEach(() => {
    standInPage();
    Object.assign(document,{hidden:false,hasFocus:() => true});
    vi.stubGlobal("window",{setTimeout});
    vi.stubGlobal("requestAnimationFrame",(run: () => void) => setTimeout(run));
    vi.stubGlobal("cancelAnimationFrame",clearTimeout);
    vi.stubGlobal("ResizeObserver",class { observe() { /* never resized */ } disconnect() { /* nothing to end */ } });
    vi.stubGlobal("IntersectionObserver",class {
        constructor(private readonly tell: (entries: {isIntersecting: boolean}[]) => void) {}
        observe() { setTimeout(() => this.tell([{isIntersecting:true}])); }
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
