import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { mountNotices } from "../../web/inbox/panel.js";
import { standInPage, StandInElement } from "./helpers/page-elements.js";

beforeEach(standInPage);
afterEach(() => { vi.unstubAllGlobals(); });

it("leaves the answer that the user is writing in its place when another question comes before it",async () => {
    const root = new StandInElement("section"), asks = (id: string) => ({id,kind:"input",state:"open",title:id,revision:1,feature:"agent",project:"p",session:id,attention:true,read:false,answerable:true,reply:true,choices:[{id:"yes",label:"네 " + id}]});
    let notices = [asks("a")], changed: () => void = () => undefined;
    const app = {request:async (action: string) => action === "inboxList" ? {notices} : {projects:[]},onEvents(_types: string[], listener: () => void) { changed = listener; return () => undefined; },failed:vi.fn()} as unknown as App;
    const panel = mountNotices(root as unknown as HTMLElement,app,{lead:true,shows:() => true,key:() => "",count:vi.fn()});
    panel.setVisible(true);
    await panel.ready;
    const field = () => root.all.find(e => e.getAttribute("aria-label") === "a 답변" || (e as unknown as {ariaLabel?: string}).ariaLabel === "a 답변"), kindOf = (label: string) => root.all.find(e => e.tag === "button" && e.textContent === label)!.className;
    const before = field();
    expect(before).toBeDefined();
    expect(kindOf("네 a")).toBe("ui-button main");
    notices = [asks("b"),...notices];
    changed();
    await vi.waitFor(() => expect(root.textContent).toContain("네 b"));
    expect(field()).toBe(before);
    expect([kindOf("네 b"),kindOf("네 a")]).toEqual(["ui-button main","ui-button plain"]);
    panel.dispose();
});
