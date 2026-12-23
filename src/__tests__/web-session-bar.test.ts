import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App, Change } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import type { Session } from "../../web/app/store.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

vi.mock("../../web/terminal/surface",() => ({createSurface:() => ({nodes:[],show() {},setVisible() {},dispose() {}})}));
vi.mock("../../web/terminal/pool",() => ({terminalFor:vi.fn(),forget:vi.fn()}));
import { mount } from "../../web/sessions/view.js";

beforeEach(() => {
    standInPage();
    vi.stubGlobal("window",new EventTarget());
});
afterEach(() => { vi.unstubAllGlobals(); });

function shown(more: Partial<Session>) {
    const session = {id:"s",project:"p",source:"ccc",title:"s",label:"s",state:"running",mode:"pty",origin:"user",refs:{runtime:"claude"},...more} as Session;
    const store = {project:() => undefined,session:() => session,sessions:() => [session],visits:() => 0,on:() => () => undefined,loadSessions:async () => undefined};
    setPage({store,terminal:{}} as never);
    const failed = vi.fn();
    const request = async () => { throw Object.assign(new Error("no"),{code:"invalid"}); };
    const change = async ({run}: Change<unknown>) => ({value:await run(request),told:false});
    const app = {failed,confirm:async () => true,request,change,onEvents:() => () => undefined};
    const root = new StandInElement("div");
    const panel = mount(root as unknown as HTMLElement,app as unknown as App,{project:"p",session:"s"});
    panel.setVisible(true);
    const opener = inPage(root).all.find(e => e.dataset.action === "session-menu")!, list = inPage(root).all.find(e => e.getAttribute("role") === "menu")!;
    // Without an entry there is no menu to open.
    if (!opener.hidden) list.dispatchEvent(Object.assign(new Event("beforetoggle"),{newState:"open"}));
    const buttons = inPage(root).all.filter(e => e.dataset.action && e !== opener);
    return {root,failed,buttons,actions:buttons.map(b => b.dataset.action + " " + b.textContent)};
}

it("offers for a session from outside only to remove it, and only once it does not run", () => {
    const outside = (state: Session["state"]) => shown({source:"external",state});
    expect(outside("running").actions).toEqual([]);
    expect(outside("exited").actions).toEqual(["stop 제거"]);
    // Nothing here can end it, so the button does not say so.
    expect(outside("unknown").actions).toEqual(["stop 제거"]);
    expect(outside("unknown").root.textContent).toContain("CCC는 이 세션이 끝났는지 모릅니다");
    expect(outside("exited").root.textContent).toContain("출력은 더 이상 보관하지 않습니다");
});

it("ends a session of its own that may still run, and says how long its output is kept", () => {
    expect(shown({state:"unknown"}).actions).toContain("stop 종료");
    expect(shown({state:"exited"}).actions).toContain("stop 제거");
    const archive = shown({}).buttons.find(b => b.dataset.action === "archive") as unknown as HTMLElement;
    expect(archive.title).toMatch(/보관해도 출력은 저장하지 않습니다.*30분/);
});

it("shows a failed removal as a failure with its code", async () => {
    const {buttons,failed} = shown({state:"exited"});
    buttons.find(b => b.dataset.action === "stop")!.press();
    await vi.waitFor(() => expect(failed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({code:"invalid"}),{about:"‘s’ 세션 제거:"}));
});
