import { expect, it, vi } from "vitest";
import type { App } from "../../web/app/contract.js";
import { setPage, type Page } from "../../web/app/page.js";
import type { Session } from "../../web/app/store.js";
import { resumeSession } from "../../web/sessions/resume.js";

const ended = {id:"s1",title:"Task 1",project:"p1",refs:{runtime:"antigravity",environment:"docker",profile:"default",cwdRef:"c1",checkouts:["c1"]}} as unknown as Session;

it("lets the user decide about a conversation that may have been deleted, and opens nothing without them", async () => {
    const opened = {id:"s2",project:"p1"}, app = {select:vi.fn(),say:vi.fn(),confirm:vi.fn(async () => false),
        change:async ({run}: {run(): Promise<unknown>}) => ({value:await run(),told:false})};
    const request = vi.fn(async (_action: string, input: {evenIfGone?: boolean; requestId: string}) => {
        if (!input.evenIfGone) throw Object.assign(new Error("x"),{code:"conversation-unverified"});
        return opened;
    });
    setPage({connection:{request},terminal:{client:"me"},store:{add:vi.fn(),loadSessions:vi.fn()}} as unknown as Page);
    await resumeSession(app as unknown as App,ended);
    expect(request).toHaveBeenCalledTimes(1);
    expect([app.select.mock.calls,app.say.mock.calls]).toEqual([[],[]]);

    app.confirm.mockResolvedValue(true);
    await resumeSession(app as unknown as App,ended);
    expect(request.mock.calls.map(([,input]) => input.evenIfGone)).toEqual([undefined,undefined,true]);
    expect(app.select).toHaveBeenCalledExactlyOnceWith({project:"p1",session:"s2"});
    expect(app.say).not.toHaveBeenCalled();
});
