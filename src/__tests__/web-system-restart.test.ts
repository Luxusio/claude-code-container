import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { mount } from "../../web/system/panel.js";
import { inPage, standInPage } from "./helpers/page-elements.js";

beforeEach(() => {
    standInPage();
    vi.stubGlobal("location",{origin:"http://127.0.0.1:1",pathname:"/"});
});
afterEach(() => { vi.unstubAllGlobals(); });
const settle = () => new Promise(done => setTimeout(done,20));

it("says that the server was started again only once the panel shows the new one", async () => {
    const stateOf = (id: string, release: string, more = {}) => ({id,release,startedAt:0,now:1,pid:1,node:"24",system:"linux",owner:{state:"absent"},sessions:[],ended:0,login:"unsupported",...more});
    let present = stateOf("a","1.0.0",{update:{version:"1.0.1"}}), slow: (() => void) | undefined, reads = 0;
    const request = (action: string) => {
        if (action === "systemRestart") { present = stateOf("b","1.0.1"); return Promise.resolve({}); }
        const answer = present;
        // The first reading of the panel, that of the restart, and the one of the panel after it, for which a busy computer takes a while.
        return ++reads < 3 ? Promise.resolve(answer) : new Promise(done => { slow = () => done(answer); });
    };
    const app = {request,onEvents:() => () => undefined,confirm:() => Promise.resolve(true),change:({run}: {run(send: typeof request): unknown}) => run(request)};
    const root = inPage(document.createElement("div")), panel = mount(root as unknown as HTMLElement,app as unknown as App,{});
    panel.setVisible!(true);
    await settle();
    const status = root.querySelector(".sys-status")!, shown = () => root.all.filter(e => e.tag === "dd")[0].textContent;
    expect(shown()).toBe("1.0.0");
    root.all.find(e => e.tag === "button" && e.textContent === "다시 시작해서 적용")!.press();
    await vi.waitFor(() => expect(slow).toBeDefined());
    await settle();
    expect([status.textContent,shown()]).toEqual(["다시 시작하는 중입니다.","1.0.0"]);
    slow!();
    await settle();
    expect(status.textContent).toContain("서버를 다시 시작했습니다.");
    expect([shown(),root.querySelector(".sys-news")!.hidden]).toEqual(["1.0.1",true]);
    panel.dispose();
});
it("asks again at once after a cancelled question, also while the server takes long to answer", async () => {
    let reads = 0, asked = 0;
    const state = {id:"a",release:"1.0.0",startedAt:0,now:1,pid:1,node:"24",system:"win32",owner:{state:"absent"},sessions:[],ended:0,login:"unsupported",update:{version:"1.0.1"}};
    const app = {request:() => ++reads === 1 ? Promise.resolve(state) : new Promise(() => undefined),onEvents:() => () => undefined,confirm:() => { asked++; return Promise.resolve(false); }};
    const root = inPage(document.createElement("div")), panel = mount(root as unknown as HTMLElement,app as unknown as App,{});
    panel.setVisible!(true);
    await settle();
    const apply = root.all.find(e => e.tag === "button" && e.textContent === "다시 시작해서 적용")!;
    apply.press();
    await settle();
    apply.press();
    await settle();
    expect(asked).toBe(2);
    panel.dispose();
});
