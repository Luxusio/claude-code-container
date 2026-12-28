import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import type { Session } from "../../web/app/store.js";
import { standInPage } from "./helpers/page-elements.js";

const surface = vi.hoisted(() => ({shown:[] as [string | undefined,boolean][]}));
vi.mock("../../web/terminal/surface",() => ({createSurface:() => ({nodes:[],typing:() => false,setVisible() {},dispose() {},
    show(session: {id: string} | undefined, focus = false) { surface.shown.push([session?.id,focus]); }})}));
vi.mock("../../web/terminal/pool",() => ({terminalFor:vi.fn(),forget:vi.fn()}));
vi.mock("../../web/sessions/work",() => ({createWork:() => ({root:document.createElement("div"),show() {},dispose() {}})}));
import { mount } from "../../web/sessions/view.js";

beforeEach(() => {
    standInPage();
    surface.shown = [];
    vi.stubGlobal("window",new EventTarget());
});
afterEach(() => { vi.unstubAllGlobals(); });

/** An element with the focus. `inside`: what it lies in, as selectors that `closest` finds. */
const focused = (...inside: string[]) => {
    const element = {closest:(selectors: string) => selectors.split(",").some(s => inside.includes(s)) ? {} : null};
    Object.assign(document,{activeElement:element});
    return element;
};
/** A session that the user has chosen and that is not in the list yet. */
function chosen() {
    let listed: Session | undefined, visits = 1, heard = () => undefined as void;
    const store = {project:() => undefined,session:() => listed,sessions:() => listed ? [listed] : [],listed:() => "read",visits:() => visits,
        on(run: () => void) { heard = run; return () => undefined; },loadSessions:async () => undefined};
    setPage({store,terminal:{},connection:{reachable:() => new Promise(() => undefined)}} as never);
    const root = Object.assign(document.createElement("div"),{closest:() => null});
    const app = {failed:vi.fn(),onEvents:() => () => undefined,request:() => new Promise(() => undefined)};
    const panel = mount(root,app as unknown as App,{project:"p",session:"s"});
    panel.setVisible(true);
    return {choose() { visits++; heard(); },appears() {
        listed = {id:"s",project:"p",source:"ccc",title:"s",label:"s",state:"running",mode:"pty",origin:"user",refs:{runtime:"shell"}} as Session;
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
