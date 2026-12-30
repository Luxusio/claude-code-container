import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { App, ServerEvent } from "../../web/app/contract.js";
import type { Page } from "../../web/app/page.js";
import type { Select } from "../../web/ui/index.js";
import { inPage, StandInElement, standInPage } from "./helpers/page-elements.js";

beforeEach(() => {
    standInPage();
    const create = document.createElement.bind(document);
    // Not in a document, so the panel puts its content there with every drawing.
    Object.assign(document,{activeElement:null,removeEventListener:() => undefined,createElement:(tag: string) => Object.assign(create(tag),{isConnected:false,contains:() => false})});
});
afterEach(() => { vi.unstubAllGlobals(); });
const settle = () => new Promise(done => setTimeout(done));

it("says that a result is being read only if the server says so, and shows the text when it is there", async () => {
    const {mount} = await import("../../web/messages/panel.js");
    const {setPage} = await import("../../web/app/page.js");
    const listed = [{id:"s",title:"s",state:"running",refs:{runtime:"claude"},agent:{phase:"open",job:false,queued:0}},
        {id:"job",title:"일",state:"exited",refs:{runtime:"codex"},agent:{phase:"completed",job:true,queued:0}}];
    setPage({store:{on:() => () => undefined,session:(_project: string, id: string) => listed.find(s => s.id === id)}} as unknown as Page);
    const view = {session:{id:"s",receives:true,queued:0,delegates:false,parentMissing:false},
        others:[{id:"job",receives:false,linked:false,relation:"child"}],elsewhere:[],messages:[]};
    const answers: ((answer: object) => void)[] = [];
    const listeners = new Set<(events: ServerEvent[], gap: boolean) => void>();
    const onEvents = (_types: string[], handle: (events: ServerEvent[], gap: boolean) => void) => {
        listeners.add(handle);
        return () => { listeners.delete(handle); };
    };
    const app = {failed:vi.fn(),onEvents,
        request:(action: string) => action === "messageList" ? Promise.resolve(view) : new Promise(done => answers.push(done))};
    const root = inPage(document.createElement("div"));
    const panel = mount(root as unknown as HTMLElement,app as unknown as App,{project:"p",session:"s"});
    panel.setVisible(true);
    await settle();
    root.all.find(e => e.tag === "button" && e.textContent === "결과")!.press();
    const changed = () => { for (const heard of listeners) heard([{sequence:1,at:1,type:"delegate.changed",project:"p",session:"job"}],false); };
    const shown = () => root.all.filter(e => e.className === "msgs-body").map(e => e.textContent);
    answers[0]({phase:"completed",reading:true});
    await settle();
    expect(shown()).toEqual(["결과를 읽는 중입니다."]);
    changed();
    changed();
    expect(answers).toHaveLength(3);
    answers[2]({phase:"completed",result:"THE ANSWER"});
    await settle();
    answers[1]({phase:"completed",reading:true});
    await settle();
    expect(shown(),"a late answer does not count").toEqual(["THE ANSWER"]);
    changed();
    answers[3]({phase:"completed"});
    await settle();
    expect(shown()).toEqual(["남긴 내용이 없습니다."]);
    expect(app.failed).not.toHaveBeenCalled();
    // Another session has no question about this result, and an answer that is still on its way is not for it.
    changed();
    panel.setScope!({project:"p",session:"job"});
    answers[4]({phase:"completed",result:"TOO LATE"});
    await settle();
    changed();
    expect(answers).toHaveLength(5);
    panel.setScope!({project:"p",session:"s"});
    await settle();
    expect(shown()).toEqual([]);
    panel.dispose();
    expect(listeners.size).toBe(0);
});

it("names sessions of other projects with their project, and offers to link only those that run", async () => {
    const {mount} = await import("../../web/messages/panel.js");
    const {setPage} = await import("../../web/app/page.js");
    const session = (id: string, title: string, state = "running") => ({id,title,state,refs:{runtime:"claude"},agent:{phase:"open",job:false,queued:0}});
    const all: Record<string,{name: string; loose?: true; sessions: ReturnType<typeof session>[]}> = {p:{name:"가게",sessions:[session("s","나")]},
        q:{name:"api",sessions:[session("linked","규격"),session("free","검토"),session("gone","끝남","exited")]},r:{name:"아무 이름",loose:true,sessions:[session("alone","질문")]}};
    setPage({store:{on:() => () => undefined,projects:() => Object.entries(all).map(([id,{name,loose}]) => ({id,name,loose})),
        session:(project: string, id: string) => all[project].sessions.find(s => s.id === id)}} as unknown as Page);
    const view = {session:{id:"s",receives:true,queued:0,delegates:false,parentMissing:false},others:[],
        elsewhere:[{project:"q",id:"linked",receives:true,linked:true},{project:"q",id:"free",receives:true,linked:false},{project:"q",id:"gone",receives:true,linked:false},
            {project:"r",id:"alone",receives:true,linked:false},{id:"away",receives:false,linked:true}],
        messages:[{id:"m",from:"linked",to:"s",state:"received",at:1}]};
    const root = inPage(document.createElement("div"));
    const panel = mount(root as unknown as HTMLElement,{failed:vi.fn(),onEvents:() => () => undefined,request:async () => view} as unknown as App,{project:"p",session:"s"});
    panel.setVisible(true);
    await settle();
    const names = root.all.filter(e => e.className === "msgs-name").map(e => e.textContent);
    expect(names).toEqual(["규격 · api → 이 세션","규격 · api","지금 연결할 수 없는 프로젝트의 세션"]);
    expect(root.all.filter(e => e.tag === "button" && e.textContent === "해제")).toHaveLength(2);
    const offered = (root.all.find(e => (e as unknown as HTMLElement).ariaLabel === "연결할 세션") as unknown as Select).offered.filter(o => o.group).map(o => [o.group,o.label]);
    expect(offered).toEqual([["api","검토"],["프로젝트 없이 연 세션","질문"]]);
    panel.dispose();
});

it("shows the messages of the main conversation on the page of a project, and follows it to its next session", async () => {
    const {mount} = await import("../../web/messages/panel.js");
    const {setPage} = await import("../../web/app/page.js");
    setPage({store:{on:() => () => undefined,session:(_project: string, id: string) => ({id,title:id,state:"running",refs:{runtime:"claude"}})}} as unknown as Page);
    let main: {session: string} | undefined;
    const read: unknown[] = [], heard = new Set<(events: ServerEvent[], gap: boolean) => void>();
    const app = {failed:vi.fn(),onEvents:(_types: string[], handle: (events: ServerEvent[], gap: boolean) => void) => { heard.add(handle); return () => { heard.delete(handle); }; },
        async request(action: string, params: {session?: string}) {
            if (action === "threadRead") return {main,threads:[]};
            read.push(params);
            return {session:{id:params.session,receives:true,queued:0,delegates:false,parentMissing:false},others:[],elsewhere:[],messages:[]};
        }};
    const root = inPage(document.createElement("div")), panel = mount(root as unknown as HTMLElement,app as unknown as App,{project:"p"});
    const changed = () => { for (const tell of heard) tell([{sequence:1,at:1,type:"thread.changed",project:"p"}],false); };
    panel.setVisible(true);
    await vi.waitFor(() => expect(root.textContent).toContain("아직 열린 대화가 없습니다."));
    expect(read).toEqual([]);
    main = {session:"first"};
    changed();
    await vi.waitFor(() => expect(read).toEqual([{project:"p",session:"first"}]));
    await vi.waitFor(() => expect(root.textContent).toContain("만들기 권한"));
    main = {session:"second"};
    changed();
    await vi.waitFor(() => expect(read.at(-1)).toEqual({project:"p",session:"second"}));
    // A session that the user opens is the one that is meant.
    panel.setScope!({project:"p",session:"own"});
    await vi.waitFor(() => expect(read.at(-1)).toEqual({project:"p",session:"own"}));
    panel.setScope!({project:"p"});
    await vi.waitFor(() => expect(read.at(-1)).toEqual({project:"p",session:"second"}));
    panel.dispose();
    expect(heard.size).toBe(0);
});

it("does not show '아직 열린 대화가 없습니다.' while threadRead is loading or has failed (Pass 6 sessions #1)", async () => {
    const {mount} = await import("../../web/messages/panel.js");
    const {setPage} = await import("../../web/app/page.js");
    const {RequestError} = await import("../../web/app/contract.js");
    setPage({store:{on:() => () => undefined,session:() => undefined}} as unknown as Page);
    let resolveRead!: (v: unknown) => void, rejectRead!: (e: unknown) => void;
    let calls = 0;
    const app = {
        failed:vi.fn(),
        onEvents:() => () => undefined,
        request(action: string) {
            if (action !== "threadRead") return Promise.resolve({});
            calls++;
            return new Promise((res,rej) => { resolveRead = res; rejectRead = rej; });
        },
    };
    const root = inPage(document.createElement("div"));
    const panel = mount(root as unknown as HTMLElement,app as unknown as App,{project:"p"});
    panel.setVisible(true);
    await settle();
    expect(calls).toBe(1);
    expect(root.textContent).not.toContain("아직 열린 대화가 없습니다.");
    // Fail threadRead offline -> error notice shown, still must NOT show noTalk!
    rejectRead(new RequestError("offline","offline",undefined,{kind:"outside"}));
    await settle();
    expect(root.textContent).not.toContain("아직 열린 대화가 없습니다.");
    // Retry and resolve with no main conversation -> NOW show noTalk!
    const retry = root.all.find(e => e.tag === "button" && e.textContent === "다시 시도");
    expect(retry).toBeDefined();
    retry!.press();
    await settle();
    expect(calls).toBe(2);
    resolveRead({main:undefined,threads:[]});
    await settle();
    expect(root.textContent).toContain("아직 열린 대화가 없습니다.");
    panel.dispose();
});

it("passes explicit shown predicate in act() on project overview and enables buttons on restore()/continued() (Pass 7 sessions #1 & #2)", async () => {
    const {mount} = await import("../../web/messages/panel.js");
    const {createChange} = await import("../../web/app/change.js");
    const {createHost} = await import("../../web/app/host.js");
    const {continued} = await import("../../web/app/drafts.js");
    const {setPage} = await import("../../web/app/page.js");
    const {RequestError} = await import("../../web/app/contract.js");
    const origCreate = document.createElement.bind(document);
    Object.assign(document,{createElement:(tag: string) => {
        const el = origCreate(tag) as unknown as StandInElement;
        Object.defineProperty(el,"classList",{get() {
            const names = () => (el.className || "").split(/\s+/).filter(Boolean);
            return {contains:(n: string) => names().includes(n),add:(...m: string[]) => { el.className = [...names(),...m].join(" "); },remove:(...l: string[]) => { el.className = names().filter(n => !l.includes(n)).join(" "); }};
        },configurable:true});
        return el as unknown as HTMLElement;
    }});
    setPage({
        store:{on:() => () => undefined,projects:() => [{id:"p",name:"가게"}],sessions:() => [],session:(_project: string, id: string) => ({id,title:"메인 대화",state:"running",refs:{runtime:"claude"}})},
        connection:{reachable:async () => undefined,onChange:() => () => undefined,online:() => true},
    } as unknown as Page);

    let failSend = false;
    const failed = vi.fn(), say = vi.fn(), tell = vi.fn();
    const rawSend = async (action: string, params?: Record<string,unknown>) => {
        if (action === "threadRead") return {main:{session:"s1"},threads:[]};
        if (action === "messageList") return {session:{id:params?.session ?? "s1",receives:true,queued:0,delegates:false,parentMissing:false},others:[],elsewhere:[],messages:[]};
        if (action === "messageSend") {
            if (failSend) throw new RequestError("unconfirmed","unconfirmed",undefined,{kind:"unsure",action:"messageSend"});
            return {};
        }
        return {};
    };
    const change = createChange({send:rawSend as never,isRead:a => a === "threadRead" || a === "messageList",allow:async () => false,failed,say,tell,projectName:() => "가게"});
    const baseApp = {
        request:rawSend,change,failed,say,onEvents:() => () => undefined,open:vi.fn(),select:vi.fn(),
        sessionName:(_p: string, id: string) => id === "s1" ? "메인 대화" : id,
    } as unknown as App;

    const labelOf = (e: StandInElement) => (e as unknown as {ariaLabel?: string}).ariaLabel || e.getAttribute("aria-label") || "";
    const root = inPage(document.createElement("div"));
    const host = createHost({id:"messages",load:async () => ({mount})},root as unknown as HTMLElement,baseApp,{project:"p"});
    host.setVisible(true);
    await host.ready;
    await vi.waitFor(() => expect(root.all.some(e => e.tag === "button" && e.textContent === "보내기")).toBe(true));

    const msgBox = root.all.find(e => e.tag === "textarea" && labelOf(e) === "보낼 메시지")! as unknown as StandInElement & {value: string; oninput?: (ev: Event) => void};
    const sendBtn = root.all.find(e => e.tag === "button" && e.textContent === "보내기")!;
    msgBox.value = "안녕";
    msgBox.oninput?.({target:msgBox} as unknown as Event);
    sendBtn.press();
    await settle();
    // On project overview (#p/p), sending while panel is visible must NOT fire unsolicited away toast!
    expect(say).not.toHaveBeenCalled();

    // Failure while visible must call act()'s catch with check callback (not createChange's away toast without check):
    failSend = true;
    msgBox.value = "실패 테스트";
    msgBox.oninput?.({target:msgBox} as unknown as Event);
    sendBtn.press();
    await settle();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(failed.mock.calls[0][1]).toMatchObject({about:"‘메시지’:"});
    expect(typeof (failed.mock.calls[0][1] as {check?: unknown}).check).toBe("function");

    // Pass 7 sessions #2: draft arriving via continued() updates textarea AND enables "보내기" immediately!
    failSend = false;
    host.setScope({project:"p",session:"s2"});
    await vi.waitFor(() => expect(sendBtn.getAttribute("aria-disabled")).toBe("true"));
    continued("s1","s2");
    await settle();
    expect(msgBox.value).toBe("실패 테스트");
    expect(sendBtn.getAttribute("aria-disabled")).not.toBe("true");
    host.dispose();
});
