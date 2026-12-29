import { expect, it, vi } from "vitest";
import { RequestError, type App } from "../../web/app/contract.js";
import { explain, placeOfNext } from "../../web/app/errors.js";
import "../../web/app/messages.js";
import type { Session } from "../../web/app/store.js";
import { setPage } from "../../web/app/page.js";
import { resumeSession, whyNot } from "../../web/sessions/resume.js";

const explained = (session: Session, error: unknown) => explain(error,"",whyNot(session,error));
const shown = (code: string, refs: Session["refs"], kind: "state" | "outside" | "defect" = "state") =>
    explained({refs} as Session,new RequestError(code,"x",undefined,{kind,action:"sessionStart",incident:"1-2"}));

it("explains a refused conversation by where and with what it was started", () => {
    const docker = {runtime:"claude",environment:"docker"}, local = {runtime:"claude",environment:"local"}, last = {runtime:"antigravity",environment:"local"};
    expect(shown("other-account",docker)?.text).toMatch(/^이 프로필은 지금/);
    expect(shown("other-account",local)?.text).toMatch(/^이 컴퓨터에 지금 로그인된 계정이/);
    expect(shown("other-account",last)?.text).toMatch(/^이 컴퓨터에 지금 로그인된 계정이/);
    expect(shown("conversation-open",local)?.text).toMatch(/^이 대화는 다른 세션에서/);
    expect(shown("conversation-open",last)?.text).toMatch(/Antigravity 세션이 마지막 대화를/);
    // conversation-open carrying the running session offers a jump button whose session is not clobbered by the ended session's scope.
    const openErr = new RequestError("conversation-open","x",{project:"p",session:"run-1"},{kind:"state",action:"sessionStart"});
    const openShown = explained({refs:local} as Session,openErr);
    expect(openShown?.next).toMatchObject({label:"열린 세션으로 이동",panel:"session",scope:{project:"p",session:"run-1"}});
    expect(placeOfNext(openShown!.next!,{project:"p",session:"ended-0"})).toEqual({project:"p",session:"run-1"});
    // The next step stays, and so do the words for everything that is no matter of the conversation.
    expect(shown("account-login",docker,"outside")).toMatchObject({text:expect.stringMatching(/^이 대화를 시작한 계정이/),next:{panel:"accounts"}});
    expect(shown("runtime-missing",local)?.text).toMatch(/^고른 도구가 이 컴퓨터에 없습니다/);
});

it("keeps the request that failed in the report of a defect", () => {
    expect(shown("internal",{runtime:"claude"},"defect")?.copy).toContain("sessionStart");
    expect(explained({refs:{runtime:"claude"}} as Session,new Error("x"))?.text).toContain("화면에서 오류가 났습니다");
});

it("goes on with another conversation while the first one is still being opened, and with each only once", async () => {
    const asked: string[] = [], request = (_action: string, params: {resumeOf: string}) => { asked.push(params.resumeOf); return new Promise(() => undefined); };
    setPage({connection:{request},terminal:{client:"me"},store:{visits:() => 0,view:() => ({project:"p"}),session:() => undefined,loadSessions:async () => undefined}} as never);
    const app = {change:({run}: {run(): unknown}) => run(),failed:vi.fn()} as unknown as App, ended = (id: string) => ({id,project:"p",title:id,refs:{runtime:"claude"}}) as Session;
    for (const id of ["a","a","b"]) void resumeSession(app,ended(id));
    await vi.waitFor(() => expect(asked).toEqual(["a","b"]));
});

it("does not abort openPrepared when the user re-clicks the same session (visits increments, view unchanged) (L2)", async () => {
    const {openPrepared} = await import("../../web/sessions/prepared.js");
    let visits = 0;
    let view: Record<string,string> = {project:"p",session:"s1"};
    let reachedContainer = false;
    setPage({
        store:{visits:() => visits,view:() => view},
        connection:{reachable:async () => { reachedContainer = true; throw new Error("reached-container"); }},
    } as never);
    const app = {
        change:async () => {
            visits++; // Re-clicking the same session bumps visits without changing view().
            throw new RequestError("environment-not-ready","not ready",undefined,{kind:"state"});
        },
    } as unknown as App;
    await expect(openPrepared(app,{project:"p",checkout:"c",environment:"docker"},{title:"이어가기",action:"이어가기"},async () => ({}) as Session,{about:"test",done:() => undefined}))
        .rejects.toThrow("reached-container");
    expect(reachedContainer).toBe(true);

    // Navigating to another view DOES abort container dialog (rethrows environment-not-ready directly).
    reachedContainer = false;
    const appNav = {
        change:async () => {
            view = {project:"p",session:"s2"};
            throw new RequestError("environment-not-ready","not ready",undefined,{kind:"state"});
        },
    } as unknown as App;
    await expect(openPrepared(appNav,{project:"p",checkout:"c",environment:"docker"},{title:"이어가기",action:"이어가기"},async () => ({}) as Session,{about:"test",done:() => undefined}))
        .rejects.toMatchObject({code:"environment-not-ready"});
    expect(reachedContainer).toBe(false);
});

it("withOpenSession only attaches goesOnIn when that session is still running (R2 L8)", async () => {
    const failed = vi.fn();
    let targetState: "running" | "exited" = "exited";
    setPage({
        store:{
            visits:() => 0,
            view:() => ({project:"p",session:"old"}),
            session:(_p: string, id: string) => id === "next" ? {id:"next",project:"p",state:targetState} : undefined,
            loadSessions:async () => undefined,
        },
        connection:{request:async () => { throw new RequestError("conversation-open","open",undefined,{kind:"state",action:"sessionStart"}); },reachable:async () => true},
        terminal:{client:"me"},
    } as never);
    const app = {change:async ({run}: {run(): unknown}) => ({value:await run(),told:false}),failed} as unknown as App;
    const ended = {id:"old",project:"p",title:"old",goesOnIn:"next",refs:{runtime:"claude",environment:"local"}} as Session;

    await resumeSession(app,ended);
    expect((failed.mock.calls[0][0] as RequestError).details).toBeUndefined();

    failed.mockClear();
    targetState = "running";
    await resumeSession(app,ended);
    expect((failed.mock.calls[0][0] as RequestError).details).toEqual({project:"p",session:"next"});
});

it("reuses the same requestId across resumeSession retries after unconfirmed and resets after definite failure (Batch 10B)", async () => {
    const ids: string[] = [];
    let outcome: "unconfirmed" | "invalid" | "ok" = "unconfirmed";
    const request = vi.fn(async (_action: string, params: {requestId: string}) => {
        ids.push(params.requestId);
        if (outcome === "unconfirmed") throw new RequestError("unconfirmed","unsure",undefined,{kind:"unsure"});
        if (outcome === "invalid") throw new RequestError("invalid","bad",undefined,{kind:"input"});
        return {id:"new-1",project:"p",title:"resumed",state:"running",source:"ccc",refs:{runtime:"claude",environment:"local"}};
    });
    setPage({
        store:{visits:() => 0,view:() => ({project:"p",session:"s-retry"}),session:() => undefined,add:vi.fn(),loadSessions:async () => undefined},
        connection:{request,reachable:async () => true},
        terminal:{client:"me"},
    } as never);
    const app = {change:async ({run}: {run(): unknown}) => ({value:await run(),told:false}),failed:vi.fn(),select:vi.fn()} as unknown as App;
    const ended = {id:"s-retry",project:"p",title:"old",refs:{runtime:"claude",environment:"local"}} as Session;

    await resumeSession(app,ended);
    await resumeSession(app,ended);
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);

    // Definite failure clears cached intent so the next click creates a fresh requestId.
    outcome = "invalid";
    await resumeSession(app,ended);
    expect(ids[2]).toBe(ids[0]);
    outcome = "ok";
    await resumeSession(app,ended);
    expect(ids[3]).not.toBe(ids[0]);
});
