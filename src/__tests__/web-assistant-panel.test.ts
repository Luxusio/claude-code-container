import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { setPage } from "../../web/app/page.js";
import { mountAssistant } from "../../web/assistant/panel.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

beforeEach(() => {
    standInPage();
    (document as unknown as {removeEventListener?: unknown}).removeEventListener = vi.fn();
    vi.stubGlobal("HTMLElement",StandInElement);
    vi.stubGlobal("Node",StandInElement);
    vi.stubGlobal("window",{addEventListener:vi.fn(),removeEventListener:vi.fn(),setTimeout,clearTimeout});
    vi.stubGlobal("requestAnimationFrame",(cb: () => void) => { cb(); return 1; });
    vi.stubGlobal("cancelAnimationFrame",vi.fn());
    vi.stubGlobal("localStorage",{getItem:() => null,setItem:vi.fn(),removeItem:vi.fn()});
    setPage({connection:{online:() => true,onChange:() => () => undefined}} as never);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("updates search result text immediately when accepting an edited automation offer (Step 4 P2A-10)", async () => {
    const offer = {id:"offer-1",kind:"offer" as const,at:100,text:"원래 자동화 요청",before:[]};
    const requests: [string,unknown][] = [];
    const request = vi.fn(async (action: string, params?: unknown) => {
        requests.push([action,params]);
        if (action === "assistantRead") return {agreed:true,status:{state:"idle"},working:0,missed:{done:0,attention:0,questions:0,answers:0},entries:[],more:false,work:{},rules:{}};
        if (action === "projectList") return {projects:[]};
        if (action === "assistantSearch") return {entries:[offer],work:{},rules:{},more:false};
        if (action === "assistantOffer") return {};
        return {};
    });
    const app = {
        request,
        change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
        onEvents:() => () => undefined,
        failed:vi.fn(),
        say:vi.fn(),
        open:vi.fn(),
        select:vi.fn(),
    } as unknown as App;
    const root = document.createElement("div");
    const panel = mountAssistant(root,app);
    panel.setVisible(true);
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith("assistantRead",expect.anything(),expect.anything()));

    const findBtn = inPage(root).all.find(e => e.tag === "button" && ((e as unknown as {ariaLabel?: string}).ariaLabel === "대화에서 찾기" || e.getAttribute("aria-label") === "대화에서 찾기"))!;
    expect(findBtn).toBeDefined();
    findBtn.press();
    const findInput = inPage(root).all.find(e => e.tag === "input") as unknown as StandInElement & {value: string; oninput?: (ev: Event) => void};
    expect(findInput).toBeDefined();
    findInput.value = "자동화";
    findInput.oninput?.({target:findInput} as unknown as Event);
    await vi.waitFor(() => expect(inPage(root).textContent).toContain("원래 자동화 요청"));

    const editBtn = inPage(root).all.find(e => e.tag === "button" && e.textContent === "고치기")!;
    expect(editBtn).toBeDefined();
    editBtn.press();

    const editArea = inPage(root).all.find(e => e.tag === "textarea" && (e as unknown as {value: string}).value === "원래 자동화 요청") as unknown as StandInElement & {value: string; oninput?: (ev: Event) => void};
    expect(editArea).toBeDefined();
    editArea.value = "수정된 자동화 요청";
    editArea.oninput?.({target:editArea} as unknown as Event);

    const acceptBtn = inPage(root).all.find(e => e.tag === "button" && e.textContent === "자동화로 만들기")!;
    expect(acceptBtn).toBeDefined();
    acceptBtn.press();

    await vi.waitFor(() => expect(requests.some(([a]) => a === "assistantOffer")).toBe(true));
    expect(requests.find(([a]) => a === "assistantOffer")?.[1]).toEqual({offer:"offer-1",accept:true,text:"수정된 자동화 요청"});
    await vi.waitFor(() => expect(inPage(root).textContent).toContain("수정된 자동화 요청"));
    expect(inPage(root).textContent).not.toContain("원래 자동화 요청");
    panel.dispose();
});
