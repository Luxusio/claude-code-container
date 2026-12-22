import { beforeEach, expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import type { Session } from "../../web/app/store.js";

const terminal = vi.hoisted(() => ({stop:vi.fn(async () => undefined),forget:vi.fn()}));
vi.mock("../../web/terminal/pool",() => ({terminalFor:() => ({stop:terminal.stop}),forget:terminal.forget}));
vi.mock("../../web/app/page",() => ({page:() => ({terminal:{},store:{loadSessions:async () => undefined,session:() => undefined}})}));
import { stopLabel, stopSession } from "../../web/sessions/stop.js";

const session = (state: string, runtime = "codex") => ({id:"s",project:"p",state,mode:"pty",refs:{runtime}}) as unknown as Session;
let app: {confirm: ReturnType<typeof vi.fn>; request: ReturnType<typeof vi.fn>; say: ReturnType<typeof vi.fn>};
beforeEach(() => { vi.clearAllMocks(); app = {confirm:vi.fn(async () => true),request:vi.fn(async () => ({})),say:vi.fn()}; });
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
    app.request.mockRejectedValueOnce(Object.assign(new Error("no"),{code:"invalid"}));
    expect(await act(session("lost"))).toBe(false);
    expect(app.say).toHaveBeenCalledExactlyOnceWith("no","error");
});

it("removes an entry without a terminal, and says when nobody knows whether it ended", async () => {
    const outside = (state: string) => ({...session(state),source:"external"}) as Session;
    expect([stopLabel(outside("unknown")),stopLabel(outside("exited"))]).toEqual(["제거","제거"]);
    expect(await act(outside("unknown"))).toBe(true);
    expect(await act(outside("exited"))).toBe(true);
    expect(terminal.stop).not.toHaveBeenCalled();
    expect(app.request).toHaveBeenCalledTimes(2);
    const [unknown,ended] = app.confirm.mock.calls.map(([question]) => question.text);
    expect(unknown).toContain("끝났는지 모르며");
    expect(ended).not.toContain("모르며");
});
