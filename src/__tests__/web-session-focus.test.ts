import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import type { Session } from "../../web/app/store.js";
import { standInPage } from "./helpers/page-elements.js";

const surface = vi.hoisted(() => ({shown:[] as [string | undefined,boolean][]}));
vi.mock("../../web/terminal/surface",() => ({createSurface:() => ({nodes:[],typing:() => false,asks:() => false,setVisible() {},dispose() {},
    show(session: {id: string} | undefined, focus = false) { surface.shown.push([session?.id,focus]); }})}));
vi.mock("../../web/terminal/pool",() => ({terminalFor:vi.fn(),forget:vi.fn()}));
vi.mock("../../web/sessions/work",() => ({createWork:() => ({root:document.createElement("div"),show() {},dispose() {}})}));
const talk = vi.hoisted(() => ({listens:false,shown:[] as [boolean,boolean][],changed:undefined as (() => void) | undefined}));
vi.mock("../../web/talk/view",() => ({createTalk:(_app: App, acts: {changed(): void}) => {
    // The first one is that of the session. The others are those of its project.
    const isOwn = talk.changed === undefined;
    talk.changed ??= acts.changed;
    return {root:document.createElement("div"),listens:() => talk.listens,known:() => false,show(_session: unknown, shown: boolean, focus = false) { if (isOwn) talk.shown.push([shown,focus]); },setVisible() {},dirty:() => false,dispose() {}};
}}));
import { mount } from "../../web/sessions/view.js";

beforeEach(() => {
    standInPage();
    surface.shown = [];
    Object.assign(talk,{listens:false,shown:[],changed:undefined});
    vi.stubGlobal("window",new EventTarget());
});
afterEach(() => { vi.unstubAllGlobals(); });

/** An element with the focus. `inside`: what it lies in, as selectors that `closest` finds. */
const focused = (...inside: string[]) => {
    const element = {closest:(selectors: string) => selectors.split(",").some(s => inside.includes(s)) ? {} : null};
    Object.assign(document,{activeElement:element});
    return element;
};
const running = (runtime: string) => ({id:"s",project:"p",source:"ccc",title:"s",label:"s",state:"running",mode:"pty",origin:"user",refs:{runtime}}) as Session;
let listedFirst = false;
afterEach(() => { listedFirst = false; });
/** A session that the user has chosen and that is not in the list yet. */
function chosen(from: unknown = null) {
    let listed: Session | undefined = listedFirst ? running("shell") : undefined, visits = 1, heard = () => undefined as void;
    const store = {project:() => undefined,session:() => listed,sessions:() => listed ? [listed] : [],listed:() => "read",visits:() => visits,visitedFrom:() => from,
        on(run: () => void) { heard = run; return () => undefined; },loadSessions:async () => undefined};
    setPage({store,terminal:{},connection:{reachable:() => new Promise(() => undefined)}} as never);
    const root = Object.assign(document.createElement("div"),{closest:() => null});
    const app = {failed:vi.fn(),onEvents:() => () => undefined,request:() => new Promise(() => undefined)};
    const panel = mount(root,app as unknown as App,{project:"p",session:"s"});
    panel.setVisible(true);
    return {choose() { visits++; heard(); },appears(runtime = "shell") {
        listed = running(runtime);
        heard();
        return surface.shown.at(-1);
    }};
}

it("gives the keyboard to a terminal that appears late, while the user waits for it", () => {
    const page = chosen();
    Object.assign(document,{activeElement:document.body});
    expect(page.appears()).toEqual(["s",true]);
});

it.each([["types in another panel",[".dock-panel","textarea"]],["pressed something in another panel",[".dock-panel"]],["has a dialog open",["dialog"]]])(
    "leaves the keyboard where it is if the user %s meanwhile",(_title,inside) => {
        const page = chosen();
        focused(...inside);
        expect(page.appears()).toEqual(["s",false]);
        // Choosing the session is a wish for its terminal.
        page.choose();
        expect(surface.shown.at(-1)).toEqual(["s",true]);
    });

it("gives the keyboard to a late terminal if it is still where the user chose the session", () => {
    const page = chosen();
    focused("input");
    page.choose();
    expect(page.appears()).toEqual(["s",true]);
});

it.each([["to the conversation that takes the place of its terminal",[],true],["to nobody who types in another panel",[".dock-panel","textarea"],false]])("gives the keyboard %s",(_title,inside,given) => {
    const page = chosen();
    Object.assign(document,{activeElement:document.body});
    page.appears("claude");
    expect(talk.shown.at(-1)).toEqual([false,true]);
    if (inside.length) focused(...inside);
    talk.listens = true;
    talk.changed!();
    expect(talk.shown.at(-1)).toEqual([true,given]);
    // Only once: afterwards the user may be anywhere.
    talk.changed!();
    expect(talk.shown.at(-1)).toEqual([true,false]);
});

it.each([["stays with a button that the user went to",false],["goes to a panel that was loaded late",true]])("the keyboard %s",(_title,given) => {
    const button = focused();
    Object.assign(button,{isConnected:true});
    // The panel itself was still loading when the user chose, here with the button or before they went there.
    const before = given ? button : Object.assign(focused(),{isConnected:true});
    Object.assign(document,{activeElement:button});
    listedFirst = true;
    chosen(before);
    expect(surface.shown.at(-1)).toEqual(["s",given]);
});
