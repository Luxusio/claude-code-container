import { afterEach, describe, expect, it, vi } from "vitest";
import { changeSetting, fields } from "../../web/app/setting.js";
import { typedFolder } from "../../web/app/folders.js";
import { watchChanges } from "../../web/git/count.js";
import { firstPlace, keepScope, remember, remembered, scopeKept } from "../../web/app/last.js";
import { containerOf, startButton, unusable } from "../../web/sessions/place.js";

afterEach(() => vi.unstubAllGlobals());

describe("the place where a page opens", () => {
    const projects = [{id:"old",archived:true},{id:"a",archived:false},{id:"b",archived:false}];
    const sessions = (project: string) => project === "b" ? [{id:"s1"}] : [];
    it("is the last session, then its project, then the first one", () => {
        expect(firstPlace({project:"b",session:"s1"},projects,sessions)).toEqual({project:"b",session:"s1"});
        expect(firstPlace({project:"b",session:"gone"},projects,sessions)).toEqual({project:"b"});
        // Archived or removed since. A session of another project must not be mixed in.
        expect(firstPlace({project:"old",session:"s1"},projects,sessions)).toEqual({project:"a"});
        expect(firstPlace({},[],sessions)).toBeUndefined();
    });
    it("is a session without a project only if there is no project, and never its unused folder", () => {
        const loose = [{id:"b",archived:false,loose:true as const},{id:"unused",archived:false,loose:true as const}];
        expect(firstPlace({project:"b",session:"s1"},[...projects,...loose],sessions)).toEqual({project:"b",session:"s1"});
        expect(firstPlace({},[...loose,projects[1]],sessions)).toEqual({project:"a"});
        expect(firstPlace({project:"unused"},loose,sessions)).toEqual({project:"b",session:"s1"});
        expect(firstPlace({project:"unused"},[loose[1]],sessions)).toBeUndefined();
    });
    it("survives a browser without storage and a damaged entry", () => {
        vi.stubGlobal("localStorage",{getItem() { throw new Error("denied"); },setItem() { throw new Error("denied"); }});
        remember({project:"a"});
        expect(remembered()).toEqual({});
        vi.stubGlobal("localStorage",{getItem:() => "{broken"});
        expect(remembered()).toEqual({});
        vi.stubGlobal("localStorage",{getItem:() => "null"});
        expect(remembered()).toEqual({});
    });
});

it("keeps the page scope in the entry of the history, which a reload leaves as it is", () => {
    let state: unknown = null;
    const replaceState = vi.fn((next: unknown) => { state = next; });
    vi.stubGlobal("history",{get state() { return state; },replaceState});
    expect(scopeKept()).toBeUndefined();
    keepScope({task:"t1"});
    keepScope({task:"t1"});
    expect(scopeKept()).toEqual({task:"t1"});
    keepScope(undefined);
    expect(scopeKept()).toBeUndefined();
    expect(replaceState).toHaveBeenCalledTimes(2);
});

describe("the container of a new session", () => {
    it("says what the button will do and never offers a start that cannot work", () => {
        const button = (answer: Parameters<typeof containerOf>[0]) => startButton("docker",containerOf(answer),true);
        expect(button({ready:true})).toEqual({label:"시작",blocked:""});
        for (const reason of ["none","stopped","busy"]) expect(button({ready:false,reason})).toEqual({label:"시작",blocked:""});
        for (const reason of ["unavailable","unverified","replace-needed","profile-missing","something-new"]) expect(button({ready:false,reason}).blocked).toBeTruthy();
        expect(startButton("local",unusable("x"),true)).toEqual({label:"시작",blocked:""});
        expect(startButton("local",unusable("x"),false).blocked).toBeTruthy();
        expect(startButton("local",unusable("x"),true,"Codex가 없습니다.").blocked).toBe("Codex가 없습니다.");
    });
    it("names the reason for choosing this computer", () => {
        expect(containerOf({ready:false,reason:"unavailable",code:"engine-missing"}).instead).toBe("Docker가 설치되어 있지 않아");
        expect(containerOf({ready:false,reason:"unavailable",code:"constructor"}).instead).toBe("Docker가 꺼져 있거나 응답하지 않아");
        expect(containerOf({ready:false,reason:"replace-needed"})).toMatchObject({text:expect.stringContaining("교체하세요"),instead:"기존 컨테이너를 교체해야 해"});
        expect(containerOf({ready:false,reason:"new"}).instead).toBeTruthy();
    });
});

describe("a changed setting", () => {
    const settings = (seconds: number, defaultTool = "claude") => ({version:1 as const,defaultTool,inbox:{showRead:false,refreshSeconds:seconds},usage:{warningPercent:20}});
    const through = (send: unknown) => ({change:async ({run}: {run(send: unknown): unknown}) => ({value:await run(send),told:false})}) as unknown as
        Parameters<typeof changeSetting>[0];
    it("keeps what another window changed meanwhile", async () => {
        let current = settings(10), other = true;
        const request = vi.fn(async (action: string, params?: {candidate: typeof current; expected: typeof current}) => {
            if (action === "pageSettings") return structuredClone(current);
            if (other) { other = false; current = settings(10,"codex"); }
            if (JSON.stringify(params!.expected) !== JSON.stringify(current)) throw Object.assign(new Error("changed"),{code:"changed"});
            return current = params!.candidate;
        });
        // Older settings do not say it. Then sessions get names, and the other settings stay as they are.
        expect(fields.names.get(settings(10))).toBe(true);
        expect(fields.names.set(settings(10),false)).toEqual({...settings(10),sessions:{nameFromPrompt:false}});
        const {before,saved} = await changeSetting(through(request),"seconds",30);
        expect(before).toBe(10);
        expect(saved).toEqual(settings(30,"codex"));
    });
    it("gives up when the file changes all the time, and passes other failures on", async () => {
        const failing = (code: string) => vi.fn(async (action: string) => {
            if (action === "pageSettings") return settings(10);
            throw Object.assign(new Error(code),{code});
        });
        const busy = failing("changed"), refused = failing("invalid");
        await expect(changeSetting(through(busy),"seconds",30)).rejects.toMatchObject({code:"changed"});
        expect(busy).toHaveBeenCalledTimes(6);
        await expect(changeSetting(through(refused),"seconds",30)).rejects.toMatchObject({code:"invalid"});
        expect(refused).toHaveBeenCalledTimes(2);
    });
});

describe("a typed folder", () => {
    it("may start with ~, and says why it names nothing", () => {
        expect(typedFolder(" /a/b ")).toEqual({path:"/a/b"});
        expect(typedFolder("~/work/shop-api","/Users/kim")).toEqual({path:"/Users/kim/work/shop-api"});
        expect(typedFolder("~","/Users/kim")).toEqual({path:"/Users/kim"});
        expect(typedFolder("~/","/Users/kim")).toEqual({path:"/Users/kim"});
        expect(typedFolder("~\\work","C:\\Users\\kim")).toEqual({path:"C:\\Users\\kim\\work"});
        for (const text of ["","work/shop-api","./x","~other/x"]) expect(typedFolder(text,"/Users/kim"),text).toHaveProperty("blocked");
        expect(typedFolder("~/work")).toHaveProperty("blocked");
        // No folder of this computer, and no drive to choose either.
        for (const text of ["C:\\Users\\kim","D:","\\\\nas\\work","\\"]) expect(typedFolder(text,"/home/kim"),text).toEqual({blocked:expect.stringMatching(/^\/로 시작하는/)});
    });
});

describe("the number of changed files", () => {
    const failure = (code: string) => Object.assign(new Error(code),{code});
    function watch() {
        vi.useFakeTimers();
        vi.stubGlobal("window",globalThis);
        const request = vi.fn(async (_action: string): Promise<unknown> => ({stamp:"1",changes:[{path:"a"}],truncated:false}));
        const shown: unknown[] = [];
        const look = watchChanges({request,onEvents:() => () => undefined} as never,count => { shown.push(count); });
        look({project:"p",checkout:"c"},true);
        return {request,shown,pass:(ms: number) => vi.advanceTimersByTimeAsync(ms)};
    }
    afterEach(() => { vi.useRealTimers(); });
    it("stays through one failure, tells of a lasting one, and comes back soon", async () => {
        const {request,shown,pass} = watch();
        await pass(0);
        expect(shown).toEqual([undefined,1]);
        request.mockRejectedValueOnce(failure("git-slow"));
        await pass(10000);
        expect(request).toHaveBeenCalledTimes(2);
        expect(shown).toEqual([undefined,1]);
        await pass(3000);
        expect(request).toHaveBeenCalledTimes(3);
        for (let i = 0; i < 2; i++) request.mockRejectedValueOnce(failure("git-slow"));
        await pass(13000);
        expect(shown.at(-1)).toBe("failed");
        await pass(6000);
        expect(shown.at(-1)).toBe(1);
    });
    it("asks a folder without a repository rarely, and does not call that a failure", async () => {
        const {request,shown,pass} = watch();
        await pass(0);
        const none = {repositories:[{problem:"not-a-repository"}]}, other = {repositories:[{problem:"not-a-repository"},{changes:0}]};
        let project: unknown = none;
        const looks = () => request.mock.calls.filter(([action]) => action === "gitStatus").length;
        request.mockImplementation(async (action: string) => { if (action === "gitStatus") throw failure("not-a-repository"); return project; });
        await pass(10000);
        expect(shown.at(-1)).toBe("none");
        await pass(59000);
        expect(looks()).toBe(2);
        // Another folder of the project has a repository, so there is something to open.
        project = other;
        await pass(1000);
        expect(looks()).toBe(3);
        expect(shown.at(-1)).toBeUndefined();
        expect(shown).not.toContain("failed");
    });
});
