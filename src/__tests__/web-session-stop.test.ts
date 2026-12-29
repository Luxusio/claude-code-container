import { beforeEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import type { Session } from "../../web/app/store.js";

const terminal = vi.hoisted(() => ({stop:vi.fn(async () => undefined),forget:vi.fn()}));
const shown = vi.hoisted(() => vi.fn(() => () => undefined));
const listed = vi.hoisted(() => ({now:[] as Session[],one:undefined as Session | undefined,of:undefined as {name: string; loose?: true} | undefined,visits:0,onLoad:undefined as (() => void) | undefined}));
vi.mock("../../web/terminal/pool",() => ({terminalFor:() => ({stop:terminal.stop}),forget:terminal.forget}));
vi.mock("../../web/ui",() => ({notice:(shown: {text: string}) => shown,toast:shown}));
vi.mock("../../web/app/page",() => ({page:() => ({terminal:{},store:{visits:() => listed.visits,loadSessions:async () => { listed.onLoad?.(); },session:() => listed.one,sessions:() => listed.now,project:() => listed.of}})}));
import { closeSession, reopenSession, stopLabel, stopSession } from "../../web/sessions/stop.js";

const session = (state: string, runtime = "codex") => ({id:"s",title:"작업",project:"p",state,mode:"pty",refs:{runtime}}) as unknown as Session;
type Run = {run(send: unknown): Promise<unknown>};
let app: Record<"confirm" | "request" | "failed" | "change",ReturnType<typeof vi.fn>>;
beforeEach(() => {
    vi.clearAllMocks();
    listed.now = [];
    listed.one = listed.of = undefined;
    listed.visits = 0;
    listed.onLoad = undefined;
    const request = vi.fn(async () => ({}));
    app = {confirm:vi.fn(async () => true),request,failed:vi.fn(),change:vi.fn(async ({run}: Run) => ({value:await run(request),told:false}))};
});
const act = (value: Session) => stopSession(app as unknown as App,value);

it("ends a running session without removing its output or its place", async () => {
    expect([stopLabel(session("running")),stopLabel(session("unknown"))]).toEqual(["종료","종료"]);
    expect(await act(session("running"))).toBe(false);
    expect(terminal.stop).toHaveBeenCalledOnce();
    expect(app.request).not.toHaveBeenCalled();
    expect(terminal.forget).not.toHaveBeenCalled();
    expect(app.confirm.mock.calls[0][0]).toMatchObject({action:"종료",text:expect.stringMatching(/목록에 남아.*이어갈 수/)});
    // Staying in the list has a limit, and the question names it.
    expect(app.confirm.mock.calls[0][0].text).toMatch(/16개.*끝난 지 가장 오래된 것이 제거/);
    // A shell has no conversation.
    await act(session("running","shell"));
    expect(app.confirm.mock.calls[1][0].text).not.toContain("이어갈");
});

it("removes an ended session only as an action of its own that says what is lost", async () => {
    expect([stopLabel(session("exited")),stopLabel(session("lost"))]).toEqual(["제거","제거"]);
    app.confirm.mockResolvedValueOnce(false);
    expect(await act(session("exited"))).toBe(false);
    expect(app.request).not.toHaveBeenCalled();
    expect(await act(session("exited"))).toBe(true);
    expect(app.request).toHaveBeenCalledExactlyOnceWith("sessionForget",{project:"p",id:"s"});
    expect(terminal.stop).not.toHaveBeenCalled();
    expect(app.confirm.mock.calls[1][0]).toMatchObject({action:"제거",danger:true,text:expect.stringContaining("되돌릴 수 없습니다")});
    // Someone else removed it already.
    app.request.mockRejectedValueOnce(Object.assign(new Error(),{code:"not-found"}));
    expect(await act(session("lost"))).toBe(true);
    const refused = Object.assign(new Error("no"),{code:"invalid"});
    app.request.mockRejectedValueOnce(refused);
    expect(await act(session("lost"))).toBe(false);
    expect(app.failed).toHaveBeenCalledExactlyOnceWith(refused,{about:"‘작업’ 세션 제거:"});
});

it("removes an entry without a terminal, and says when nobody knows whether it ended", async () => {
    const outside = (state: string) => ({...session(state),source:"external"}) as Session;
    expect([stopLabel(outside("unknown")),stopLabel(outside("exited"))]).toEqual(["제거","제거"]);
    expect(await act(outside("unknown"))).toBe(true);
    expect(await act(outside("exited"))).toBe(true);
    expect(terminal.stop).not.toHaveBeenCalled();
    expect(app.request).toHaveBeenCalledTimes(2);
    const [unknown,ended] = app.confirm.mock.calls.map(([question]) => question.text);
    expect(unknown).toMatch(/끝났는지 모릅니다.*아무것도 종료하지 않습니다/);
    expect(ended).not.toContain("모릅니다");
});

it("explains a failure of the removal that follows an end nobody could confirm", async () => {
    const refused = Object.assign(new Error("no"),{code:"invalid"});
    listed.one = session("unknown");
    terminal.stop.mockRejectedValueOnce(Object.assign(new Error(),{code:"unconfirmed"}));
    app.request.mockRejectedValueOnce(refused);
    expect(await act(session("running"))).toBe(false);
    expect(app.confirm.mock.calls[1][0]).toMatchObject({action:"목록에서만 제거",danger:true});
    expect(app.request).toHaveBeenCalledExactlyOnceWith("sessionForget",{project:"p",id:"s"});
    expect(app.failed).toHaveBeenCalledExactlyOnceWith(refused,{about:"‘작업’ 세션 종료:"});
    expect(terminal.forget).not.toHaveBeenCalled();
});

it("says how much work goes on below a session that ends or is removed, also when that work is all that is left of it", async () => {
    const root = {...session("exited"),id:"root"}, ended = {...session("exited"),id:"a",parent:"root",origin:"agent"} as Session;
    listed.now = [root,ended,{...session("running"),id:"b",parent:"a",origin:"agent"} as Session];
    await act(root);
    await act(ended);
    const texts = app.confirm.mock.calls.map(([question]) => question.text);
    for (const text of texts) expect(text).toContain("하위 작업 1개는 함께 종료되지 않습니다");
});

const withShell = (more: Partial<Session> = {}) => {
    const root = {...session("running"),id:"root",source:"ccc",origin:"user"} as Session;
    const extra = {...session("running","shell"),id:"extra",title:"Shell 2",parent:"root",source:"ccc",origin:"user",...more} as Session;
    listed.now = [root,extra];
    return root;
};
const closing = (value: Session) => closeSession(app as unknown as App,value);
const texts = () => app.confirm.mock.calls.map(([question]) => question.text as string);

it("closes the extra shells of a session with it and says so", async () => {
    expect(await closing(withShell())).toBe(true);
    expect(app.confirm).not.toHaveBeenCalled();
    expect(app.request).toHaveBeenCalledExactlyOnceWith("sessionClose",{project:"p",id:"root",along:["extra"]});
    expect(shown.mock.calls.at(-1)).toMatchObject([{text:"‘작업’ 세션을 터미널 1개와 함께 닫았습니다."},{}]);
});

it("names the project of a closed session, because every main conversation has the same name", async () => {
    listed.of = {name:"가게"};
    await closing(withShell());
    expect(shown.mock.calls.at(-1)).toMatchObject([{text:"가게 프로젝트의 ‘작업’ 세션을 터미널 1개와 함께 닫았습니다."},{}]);
    // The name of a session's own folder says nothing to the user.
    listed.of = {name:"s-1",loose:true};
    await closing(withShell());
    expect(shown.mock.calls.at(-1)).toMatchObject([{text:"‘작업’ 세션을 터미널 1개와 함께 닫았습니다."},{}]);
});

it("asks before it closes a session whose extra shell still works", async () => {
    const root = withShell({activity:{state:"working",since:1}} as Partial<Session>);
    app.confirm.mockResolvedValueOnce(false);
    expect(await closing(root)).toBe(false);
    expect(app.request).not.toHaveBeenCalled();
    expect(texts()[0]).toMatch(/^터미널 ‘Shell 2’의 상태는 ‘작업 중’입니다.*터미널 1개도 함께 닫습니다/);
});

it("takes back the shells that were closed with the session, and no earlier one", async () => {
    const root = {...withShell({closed:5}),closed:5} as Session, select = vi.fn();
    listed.now = [root,listed.now[1],{...listed.now[1],id:"earlier",closed:3} as Session];
    await reopenSession({...app,select} as unknown as App,root);
    expect(app.request).toHaveBeenCalledExactlyOnceWith("sessionReopen",{project:"p",id:"root",along:["extra"]});
});

it("says where the output of a closed session is found", async () => {
    await closing({...session("running"),source:"ccc",activity:{state:"working",since:1}} as Session);
    expect(texts()[0]).toContain("왼쪽에서 이름을 검색하면 지난 세션에");
});

it("names the extra shells that go on when only the program ends", async () => {
    await act(withShell());
    expect(texts()[0]).toContain("터미널 1개도 계속 실행됩니다");
    // One that was closed already is over for the user.
    await act(withShell({closed:5}));
    expect(texts()[1]).not.toContain("터미널");
});

it("skips the unconfirmed-stop alone confirm when the user navigated away", async () => {
    listed.one = session("unknown");
    terminal.stop.mockImplementationOnce(async () => {
        listed.visits++;
        throw Object.assign(new Error("uncertain"),{code:"unconfirmed"});
    });
    expect(await act(session("running"))).toBe(false);
    // Initial confirm only; alone confirm must NOT open over another view.
    expect(app.confirm).toHaveBeenCalledTimes(1);
    expect(app.failed).toHaveBeenCalledTimes(1);
});

it("does not steal focus/view in reopenSession if the user navigated away while reopening", async () => {
    const root = {...withShell({closed:5}),closed:5} as Session, select = vi.fn();
    listed.now = [root];
    app.change.mockImplementationOnce(async ({run,shown:isShown}: {run(s: unknown): Promise<unknown>; shown?(): boolean}) => {
        const value = await run(app.request);
        listed.visits++;
        return {value,told:isShown ? !isShown() : false};
    });
    await reopenSession({...app,select} as unknown as App,root);
    expect(select).not.toHaveBeenCalled();
});

it("deduplicates concurrent reopenSession calls for the same session and allows reopening again after settle", async () => {
    const root = {...withShell({closed:5}),closed:5} as Session, select = vi.fn();
    listed.now = [root];
    let release!: () => void;
    app.request.mockImplementationOnce(() => new Promise(done => { release = () => done({}); }));
    const first = reopenSession({...app,select} as unknown as App,root);
    const second = reopenSession({...app,select} as unknown as App,root);
    await second;
    expect(app.request).toHaveBeenCalledTimes(1);
    release();
    await first;
    // Allowed again after settling.
    await reopenSession({...app,select} as unknown as App,root);
    expect(app.request).toHaveBeenCalledTimes(2);
});
