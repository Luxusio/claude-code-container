import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createChange } from "../../web/app/change.js";
import { RequestError, type App, type Scope } from "../../web/app/contract.js";
import { explain } from "../../web/app/errors.js";
import { createHost } from "../../web/app/host.js";
import { setPage } from "../../web/app/page.js";
import type { Session } from "../../web/app/store.js";
import { inPage, standInPage } from "./helpers/page-elements.js";

vi.mock("../../web/terminal/surface",() => ({createSurface:() => ({nodes:[],show() {},setVisible() {},dispose() {}})}));
vi.mock("../../web/sessions/work",() => ({createWork:() => ({root:document.createElement("div"),show() {},dispose() {}})}));
import * as view from "../../web/sessions/view.js";
import { resumeSession } from "../../web/sessions/resume.js";

const project = {id:"p1",name:"shop",checkouts:[{id:"a",path:"/w/a",state:"ready"},{id:"b",path:"/w/b",state:"ready"}]};
let away: boolean, answer: {done(value: unknown): void; failed(error: unknown): void}, sent: string[], toasts: string[], said: string[], app: App;
beforeEach(() => {
    standInPage();
    [away,sent,toasts,said] = [false,[],[],[]];
    const request = (action: string) => {
        // The page reads these by itself.
        if (action === "borrowList") return Promise.resolve({browsers:[],phones:[]});
        if (action === "threadRead") return Promise.resolve({turns:0,stopped:false,most:3,threads:[],decisions:[]});
        sent.push(action);
        return new Promise((done,failed) => { answer = {done,failed}; });
    };
    const failed: App["failed"] = (error,{about,why} = {}) => {
        const shown = explain(error,about,why);
        if (shown) toasts.push(shown.text);
    };
    const say = (text: string) => { said.push(text); };
    const change = createChange({allow:async () => false,failed,say,send:request as never,tell() {},projectName:id => id === "p1" ? "shop" : undefined});
    app = {failed,say,request,confirm:async () => true,select() {},onEvents:() => () => undefined,change} as unknown as App;
    const store = {on:() => () => undefined,project:() => project,projects:() => [project],session:() => undefined,sessions:() => [],rows:() => ({active:[],archived:[]}),listed:() => "read",visits:() => 0,visitedFrom:() => null,
        options:() => ({defaultTool:"claude",missing:[]}),load:async () => undefined,loadSessions:async () => undefined,add() {}};
    setPage({store,connection:{request,reachable:async () => true},terminal:{client:"c"}} as never);
});
afterEach(() => { vi.unstubAllGlobals(); });
const settle = () => new Promise(done => setTimeout(done));

const refused = (code: string) => new RequestError(code,"",undefined,{kind:"state",action:"sessionStart",original:"English."});
const ended = (runtime: string, environment: string) =>
    ({id:"s",title:"작업",project:"p1",refs:{runtime,environment}}) as unknown as Session;
it.each([["conversation-open","claude","docker",/다른 세션에서 이미 열려/],["conversation-open","antigravity","local",/다른 Antigravity 세션/],
    ["conversation-unknown","codex","docker",/대화 ID를 알려 주지 않아/],["conversation-account","codex","docker",/어느 계정으로 시작했는지/],
    ["other-account","claude","docker",/이 프로필은 지금/],["other-account","claude","local",/이 컴퓨터에 지금 로그인된 계정/],
    ["unknown-account","claude","docker",/연결되어 있지 않습니다/]])("says why %s of %s in %s keeps a conversation closed, wherever the user is",
    async (code,runtime,environment,words) => {
        const elsewhere: App = {...app,change:change => app.change({...change,shown:() => !away})};
        const stayed = resumeSession(elsewhere,ended(runtime,environment));
        answer.failed(refused(code));
        await stayed;
        expect(toasts).toEqual([expect.stringMatching(words)]);
        const left = resumeSession(elsewhere,ended(runtime,environment));
        away = true;
        answer.failed(refused(code));
        await left;
        // Once, although the session bar gets the failure too.
        expect(toasts).toEqual([toasts[0],"‘작업’ 세션의 대화 이어가기 (프로젝트 shop): " + toasts[0]]);
    });
it("explains a failure that is not about the conversation the usual way", async () => {
    const left = resumeSession({...app,change:change => app.change({...change,shown:() => false})},ended("claude","docker"));
    answer.failed(refused("some-code"));
    await left;
    expect(toasts).toEqual([expect.stringContaining("(some-code)")]);
});

it("leads from a refused container to the environments of the session", async () => {
    const failed = vi.fn(), error = refused("replace-needed"), {refs,...session} = ended("claude","docker");
    const stayed = resumeSession({...app,failed},{...session,refs:{...refs,cwdRef:"a",profile:"work"}} as Session);
    answer.failed(error);
    await stayed;
    expect(failed.mock.calls).toEqual([[error,{scope:{project:"p1",checkout:"a",profile:"work"},why:undefined}]]);
    expect(said).toEqual([]);
});

async function overview() {
    vi.stubGlobal("window",new EventTarget());
    const root = inPage(document.createElement("div"));
    const host = createHost({id:"session",load:async () => view},root as unknown as HTMLElement,app,{project:"p1"});
    host.setVisible(true);
    const button = () => root.all.filter(e => e.tag === "button" && e.textContent === "연결 해제")[1];
    await vi.waitFor(() => expect(root.all.some(e => e.dataset.tab === "about")).toBe(true));
    root.all.find(e => e.dataset.tab === "about")!.press();
    await vi.waitFor(() => expect(button()).toBeDefined());
    button().press();
    await vi.waitFor(() => expect(sent).toEqual(["checkoutDisconnect"]));
    return host;
}
const about = "/w/b 폴더 (프로젝트 shop): ";
it.each<[string,Scope]>([["a session of the same project",{project:"p1",session:"s"}],["another project",{project:"p2"}]])(
    "tells the end of a change in the overview by name to who went on to %s", async (_where,scope) => {
        const host = await overview();
        host.setScope(scope);
        answer.done({});
        await settle();
        expect(said).toEqual([about + "연결을 해제했습니다."]);
    });
it("names the folder also if the answer is lost, and says nothing more to who still sees the overview", async () => {
    const lost = () => new RequestError("unconfirmed","",undefined,{kind:"unsure"});
    (await overview()).setScope({project:"p1",session:"s"});
    answer.failed(lost());
    await settle();
    expect(toasts).toEqual([expect.stringContaining(about)]);
    sent.length = 0;
    await overview();
    answer.done({});
    await settle();
    expect(said).toEqual([]);
});
