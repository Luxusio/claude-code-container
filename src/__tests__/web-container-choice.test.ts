import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createChange } from "../../web/app/change.js";
import { RequestError, type App } from "../../web/app/contract.js";
import { createContainer } from "../../web/sessions/container.js";
import { lacksContainer } from "../../web/sessions/place.js";
import { inPage, standInPage } from "./helpers/page-elements.js";

beforeEach(standInPage);
afterEach(() => { vi.unstubAllGlobals(); });

const settle = () => new Promise(done => setTimeout(done));

/** The part of the form for a container that has to be prepared. The answers to `environmentPrepare` are given by hand. */
async function preparing() {
    let project = "a";
    const sent: {requestId: string; refuse(code: string): void}[] = [], failed = vi.fn();
    const send = (_action: string, params: {requestId: string}) => new Promise((_done,refuse) => {
        sent.push({requestId:params.requestId,refuse:code => refuse(new RequestError(code,"no"))});
    });
    const request = async () => ({ready:false,reason:"none"});
    const change = createChange({allow:async () => false,isRead:() => false,send:send as never,failed,say:vi.fn(),tell:vi.fn(),projectName:id => "project " + id});
    const container = createContainer({request,change,open:vi.fn()} as unknown as App,"app",() => ({project,checkout:"c",profile:"default"}),
        () => ({project}),{changed:vi.fn(),local:vi.fn()});
    const start = async () => {
        container.show(true);
        await settle();
        void container.ensure().catch(() => undefined);
        await settle();
    };
    await start();
    expect(sent).toHaveLength(1);
    return {container,sent,failed,async choose(next: string) { project = next; await start(); }};
}

it("shows a refused preparation in the form while its container is chosen, and nowhere else", async () => {
    const {container,sent,failed} = await preparing();
    sent[0].refuse("engine-unavailable");
    await settle();
    expect(container.state().state).toBe("blocked");
    expect(inPage(container.root).textContent).toContain("Docker");
    expect(failed).not.toHaveBeenCalled();
});

it.each([
    ["this computer was chosen",(c: Awaited<ReturnType<typeof preparing>>) => c.container.show(false)],
    ["another container was chosen",(c: Awaited<ReturnType<typeof preparing>>) => c.choose("b")],
    ["the dialog was closed",(c: Awaited<ReturnType<typeof preparing>>) => c.container.end()],
])("tells a refused preparation on the page when %s meanwhile",async (_case,leave) => {
    const form = await preparing();
    await leave(form);
    form.sent[0].refuse("engine-unavailable");
    await settle();
    expect(form.failed).toHaveBeenCalledOnce();
    expect(form.failed.mock.lastCall).toMatchObject([{code:"engine-unavailable"},{about:"컨테이너 준비 (프로젝트 project a):"}]);
});

it("offers this computer to a message that Docker keeps from starting, whatever is wrong with Docker", () => {
    expect(["environment-not-ready","engine-missing","engine-unavailable","engine-unsupported","engine-forbidden","engine-colima"].filter(c => !lacksContainer(c))).toEqual([]);
    expect(["unconfirmed","conversation-open",undefined].filter(lacksContainer)).toEqual([]);
});

it("says what follows on the preparation in the words of its place", async () => {
    const words = async (more: object) => {
        const request = async (action: string) => action === "environmentReady" ? {ready:false,reason:"busy"} : {operation:{id:"o",action:"prepare",state:"running",phase:"image"}};
        const container = createContainer({request,change:vi.fn(),open:vi.fn()} as unknown as App,"app",() => ({project:"a",checkout:"c",profile:"default"}),() => ({project:"a"}),{changed:vi.fn(),...more});
        container.show(true);
        await settle();
        container.end();
        return inPage(container.root).textContent;
    };
    expect(await words({})).toContain("이 창을 닫으면");
    expect(await words({after:"준비되면 보냅니다."})).toMatch(/준비되면 보냅니다\.$/);
});

it.each([["engine-missing",true],["engine-unavailable",true],["engine-forbidden",true],["engine-unsupported",false]])("offers an agent where one can get Docker to work: %s",async (code,offered) => {
    const container = createContainer({request:async () => ({ready:false,reason:"unavailable",code}),change:vi.fn(),open:vi.fn()} as unknown as App,"app",
        () => ({project:"a",checkout:"c",profile:"default"}),() => ({project:"a"}),{changed:vi.fn(),local:vi.fn()});
    container.show(true);
    await settle();
    expect(inPage(container.root).textContent.includes("Docker 문제를 AI에게 맡기기")).toBe(offered);
    container.end();
});

it("still knows the request of a container whose answer was lost after another one was prepared", async () => {
    const form = await preparing();
    form.sent[0].refuse("unconfirmed");
    await settle();
    await form.choose("b");
    form.sent[1].refuse("engine-unavailable");
    await settle();
    await form.choose("a");
    expect(form.sent).toHaveLength(3);
    expect(form.sent[2].requestId).toBe(form.sent[0].requestId);
    expect(form.sent[2].requestId).not.toBe(form.sent[1].requestId);
});
it("repeats the request of a container whose answer was lost, also when an earlier container was refused meanwhile", async () => {
    const form = await preparing();
    await form.choose("b");
    expect(form.sent).toHaveLength(2);
    form.sent[0].refuse("engine-unavailable");
    await settle();
    form.sent[1].refuse("unconfirmed");
    await settle();
    inPage(form.container.root).all.find(e => e.dataset.action === "check")!.press();
    // The answer is there at once and the same. The user sees for a moment that it was asked for.
    await settle();
    expect(form.container.state().state).toBe("checking");
    await vi.waitFor(() => { expect(form.container.state().state).toBe("prepare"); });
    void form.container.ensure().catch(() => undefined);
    await settle();
    expect(form.sent).toHaveLength(3);
    expect(form.sent[2].requestId).toBe(form.sent[1].requestId);
});

it("shows what Docker said about a preparation that failed", async () => {
    const answers: Record<string,() => object> = {environmentReady:() => ({ready:false,reason:"busy"}),
        environmentOperation:() => ({operation:{id:"1",action:"prepare",state:"failed",phase:"image",code:"failed",message:"Failed to pull CCC image. no space left on device"}})};
    const container = createContainer({request:async (action: string) => answers[action](),change:vi.fn(),open:vi.fn()} as unknown as App,"app",
        () => ({project:"a",checkout:"c",profile:"default"}),() => ({project:"a"}),{changed:vi.fn()});
    container.show(true);
    await settle();
    await settle();
    expect(container.state().state).toBe("blocked");
    expect(inPage(container.root).textContent).toContain("no space left on device");
    container.end();
});
