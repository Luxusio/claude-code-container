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
    const baseCreate = document.createElement;
    vi.spyOn(document,"createElement").mockImplementation(((tag: string) => {
        const el = baseCreate(tag) as unknown as StandInElement & {toggleAttribute?: (name: string, force?: boolean) => boolean};
        el.toggleAttribute = (name: string, force?: boolean) => {
            const has = el.getAttribute(name) !== null, next = force === undefined ? !has : force;
            if (next) el.setAttribute(name,""); else el.removeAttribute(name);
            return next;
        };
        return el as unknown as HTMLElement;
    }) as typeof document.createElement);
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

it("suppresses orphaned day divider for hidden work entry and clears search card cache on recovered written draft (Pass 8 threads #1 & #4)", async () => {
    const yesterday = new Date(Date.now() - 86_400_000).getTime();
    const today = Date.now();
    const workEntry = {id:"w1",kind:"work" as const,at:yesterday,project:"p1",session:"s1",text:"어제 작업",how:"started" as const};
    const reportEntry = {id:"r1",kind:"report" as const,at:today,project:"p1",session:"s1",title:"어제 작업",state:"done" as const,text:"완료 보고"};
    const askEntry = {id:"q1",kind:"question" as const,at:today,text:"진행할까요?",choices:["예"]};

    const request = vi.fn(async (action: string) => {
        if (action === "assistantRead") {
            return {
                agreed:true,status:{state:"idle"},working:0,seen:"w1",
                missed:{done:0,attention:0,questions:0,answers:0},
                entries:[workEntry,reportEntry],
                more:false,
                work:{s1:{state:"done"}},
                rules:{},
            };
        }
        if (action === "projectList") return {projects:[{id:"p1",name:"가게"}]};
        if (action === "assistantSearch") return {entries:[askEntry],work:{},rules:{},more:false};
        return {};
    });
    const app = {
        request,
        change:async ({run}: {run: (send: typeof request) => Promise<unknown>}) => ({value:await run(request),told:false}),
        onEvents:() => () => undefined,
        failed:vi.fn(),say:vi.fn(),open:vi.fn(),select:vi.fn(),
    } as unknown as App;

    // #4: yesterday's only entry is hidden by reported(e), so NO "어제" divider is rendered, while "오늘" and "여기부터 새 소식" render cleanly!
    const root = document.createElement("div");
    const panel = mountAssistant(root,app);
    panel.setVisible(true);
    await vi.waitFor(() => expect(inPage(root).textContent).toContain("완료 보고"));
    const dividers = inPage(root).all.filter(e => e.className.includes("talk-mark")).map(e => e.textContent);
    expect(dividers).not.toContain("어제");
    expect(dividers).toContain("오늘");
    expect(dividers).toContain("여기부터 새 소식");

    // #1: search card ("found:q1") rebuilds and shows recovered draft when written.onLeft delivers a closed-tab draft!
    const findBtn = inPage(root).all.find(e => e.tag === "button" && ((e as unknown as {ariaLabel?: string}).ariaLabel === "대화에서 찾기" || e.getAttribute("aria-label") === "대화에서 찾기"))!;
    findBtn.press();
    const findInput = inPage(root).all.find(e => e.tag === "input") as unknown as StandInElement & {value: string; oninput?: (ev: Event) => void};
    findInput.value = "진행";
    findInput.oninput?.({target:findInput} as unknown as Event);
    await vi.waitFor(() => expect(inPage(root).textContent).toContain("진행할까요?"));
    const {leaveValue} = await import("../../web/app/written.js");
    leaveValue("assistant-answer q1","복구된 답변 초안",{});
    await vi.waitFor(() => {
        const box = inPage(root).all.find(e => e.tag === "textarea" && (e as unknown as {value?: string}).value === "복구된 답변 초안");
        expect(box).toBeDefined();
    });
    panel.dispose();
});
