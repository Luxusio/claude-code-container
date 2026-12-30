import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import ts from "typescript";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { createChange, createIntent, type ChangePorts } from "../../web/app/change.js";
import { RequestError, type App, type Change, type PanelModule } from "../../web/app/contract.js";
import { explain } from "../../web/app/errors.js";
import { createHost } from "../../web/app/host.js";
import { setPage } from "../../web/app/page.js";
import { inPage, standInPage } from "./helpers/page-elements.js";

const web = join(dirname(fileURLToPath(import.meta.url)),"../../web");

/** An answer that comes when the test says so. */
function later<T>() {
    let done!: (value: T) => void, failed!: (error: unknown) => void;
    const answer = new Promise<T>((yes,no) => { done = yes; failed = no; });
    return {answer,done,failed};
}
const lost = () => new RequestError("unconfirmed","",undefined,{kind:"unsure"});

describe("a change that outlives its panel", () => {
    let signals: (AbortSignal | undefined)[], answers: ReturnType<typeof later<unknown>>[];
    let failed: ReturnType<typeof vi.fn>, say: ReturnType<typeof vi.fn>, tell: Mock<ChangePorts["tell"]>, allow: Mock<ChangePorts["allow"]>, base: App, panel: App;
    beforeEach(() => {
        standInPage();
        setPage({connection:{reachable:async () => true}} as never);
        panel = undefined as unknown as App;
        signals = [];
        answers = [];
        failed = vi.fn();
        say = vi.fn();
        tell = vi.fn();
        allow = vi.fn(async () => false);
        const send = (_action: string, _params?: object, signal?: AbortSignal) => {
            const next = later<unknown>();
            signals.push(signal);
            answers.push(next);
            return next.answer;
        };
        const ports = {failed,say} as unknown as Pick<App,"failed" | "say">;
        base = {...ports,request:send,onEvents:() => () => undefined,
            change:createChange({allow:(...args) => allow(...args),isRead:() => false,...ports,send:send as never,tell,projectName:id => id === "p1" ? "shop" : undefined})} as unknown as App;
    });
    afterEach(() => { vi.unstubAllGlobals(); });
    async function open(over = base, scope = {project:"p1"}) {
        const module: PanelModule = {mount(_root,app) { panel = app; return {setVisible() {},dispose() {}}; }};
        const host = createHost({id:"x",load:async () => module},inPage(document.createElement("div")) as unknown as HTMLElement,over,scope);
        host.setVisible(true);
        await vi.waitFor(() => expect(panel).toBeDefined());
        return host;
    }
    const change = (more: Partial<Change<unknown>> = {}) =>
        panel.change({about:"로그인 저장소",of:{project:"p1"},done:() => "추가했습니다.",run:send => send("repositoryAdd"),...more});
    const about = {about:"로그인 저장소 (프로젝트 shop):",scope:{project:"p1"}};

    it("cancels what a closed panel was reading, and never what it was changing", async () => {
        const host = await open(), read = panel.request("repositoryList"), write = change();
        host.dispose();
        expect(signals[0]?.aborted).toBe(true);
        expect(signals[1]).toBeUndefined();
        answers[0].done({});
        await expect(read).rejects.toMatchObject({code:"aborted"});
        answers[1].done({name:"login"});
        expect(await write).toEqual({value:{name:"login"},told:true});
        expect(say.mock.calls).toEqual([["로그인 저장소 (프로젝트 shop): 추가했습니다."]]);
    });
    it("asks for the trust that a change needs, sends the same again, and takes a no as the end", async () => {
        await open();
        const refusal = new RequestError("trust-needed","",{project:"p1"}), going = change();
        allow.mockResolvedValueOnce(true);
        answers[0].failed(refusal);
        await vi.waitFor(() => expect(answers).toHaveLength(2));
        answers[1].done("on");
        expect([await going,allow.mock.calls[0][1]]).toEqual([{value:"on",told:false},refusal]);
        const stopped = change();
        answers[2].failed(refusal);
        await expect(stopped).rejects.toBe(refusal);
        expect([answers.length,allow.mock.calls.length]).toEqual([3,2]);
    });
    it("leaves the end to a panel that still shows the object", async () => {
        await open();
        const good = change(), bad = change(), error = lost();
        answers[0].done(1);
        expect(await good).toEqual({value:1,told:false});
        answers[1].failed(error);
        await expect(bad).rejects.toBe(error);
        expect(explain(error)?.kind).toBe("unsure");
        expect([say,failed,tell].map(f => f.mock.calls.length)).toEqual([0,0,0]);
    });
    it("does not take the container of a session for another place", async () => {
        await open(base,{project:"p1",checkout:"c1",session:"s1"} as {project: string});
        const here = change({of:{project:"p1",checkout:"c1",session:"s1",profile:"default"}}), there = change({of:{project:"p1",session:"s2",profile:"default"}});
        answers[0].done(1);
        answers[1].done(2);
        expect([await here,await there]).toEqual([{value:1,told:false},{value:2,told:true}]);
    });
    it.each([["closed",(host: Awaited<ReturnType<typeof open>>) => host.dispose()],["hidden",host => host.setVisible(false)],
        ["at another project",host => host.setScope({project:"p2"})],
        ["hidden and at another project",host => { host.setVisible(false); host.setScope({project:"p2"}); }]] as
        [string,(host: Awaited<ReturnType<typeof open>>) => void][])("tells a failure once if the panel is %s", async (_state,leave) => {
        const host = await open(), write = change(), error = lost();
        leave(host);
        answers[0].failed(error);
        await expect(write).rejects.toBe(error);
        expect(failed.mock.calls).toEqual([[error,about]]);
        // Whatever the panel does with it now, nobody reads it a second time.
        expect(explain(error)).toBeUndefined();
    });
    it("believes the panel about its own choice, and waits for who looks at another tab of the browser", async () => {
        const host = await open();
        let chosen = "a";
        const own = change({shown:() => chosen === "a"});
        chosen = "b";
        answers[0].done(1);
        expect((await own).told).toBe(true);
        const write = change();
        (document as {hidden: boolean}).hidden = true;
        host.setVisible(false);
        answers[1].done(1);
        expect((await write).told).toBe(false);
    });
    it("keeps a longer explanation on the page, and says nothing that nobody needs", async () => {
        const host = await open(), refused = change({done:() => ({kind:"state",title:"정리할 수 없습니다",text:"세션이 있습니다."})}), quiet = change({done:() => undefined});
        host.dispose();
        for (const answer of answers) answer.done(1);
        await refused;
        await quiet;
        expect(tell.mock.calls).toEqual([[{kind:"state",title:"정리할 수 없습니다",text:about.about + " 세션이 있습니다."},about.about + " "]]);
        expect(say).not.toHaveBeenCalled();
        const step = {label:"Git 열기",run:vi.fn()};
        const withNext = change({done:() => ({kind:"state",text:"충돌이 있습니다.",next:step})});
        answers[2].done(1);
        await withNext;
        expect(tell.mock.calls.at(-1)).toEqual([{kind:"state",text:about.about + " 충돌이 있습니다.",next:step},about.about + " "]);
    });
    it("counts also the host around the host, as in the settings", async () => {
        const outer = await open(), around = panel;
        panel = undefined as unknown as App;
        const inner = await open(around), write = change({of:undefined});
        inner.setVisible(true);
        outer.setVisible(false);
        answers[0].done(1);
        expect((await write).told).toBe(true);
        expect(say.mock.calls).toEqual([["로그인 저장소: 추가했습니다."]]);
    });
    it("turns a post-mutation offline read into unconfirmed inside send and outer catch without cross-talk (M14 & M15)", async () => {
        const offline = (action: string) => new RequestError("offline","offline",undefined,{kind:"outside",action});
        const reads = new Set(["dashboardList"]);
        const failedCalls: unknown[] = [];
        let listFails = false, saveFails = false, seenInside: unknown;
        const rawSend = async (action: string) => {
            if (action === "dashboardList" && listFails) throw offline("dashboardList");
            if (action === "dashboardSave" && saveFails) throw offline("dashboardSave");
            return {ok:true};
        };
        const runChange = createChange({send:rawSend as never,isRead:a => reads.has(a),allow:async () => false,failed:e => { failedCalls.push(e); },say:vi.fn(),tell:vi.fn(),projectName:() => undefined});
        // Pre-mutation read offline stays offline.
        listFails = true;
        await expect(runChange({about:"홈",done:() => undefined,run:send => send("dashboardList")})).rejects.toMatchObject({code:"offline",kind:"outside"});
        // Mutation itself failing offline stays offline.
        listFails = false; saveFails = true;
        await expect(runChange({about:"홈",done:() => undefined,run:send => send("dashboardSave")})).rejects.toMatchObject({code:"offline",kind:"outside"});
        // Post-mutation read failing offline becomes unconfirmed immediately inside send AND for unseen failure reporting.
        saveFails = false; listFails = true;
        await expect(runChange({about:"홈",shown:() => false,done:() => undefined,async run(send) {
            await send("dashboardSave",{project:"p1"});
            try { await send("dashboardList"); } catch (e) { seenInside = e; throw e; }
        }})).rejects.toMatchObject({code:"unconfirmed",kind:"unsure",action:"dashboardSave",about:{project:"p1"}});
        expect(seenInside).toMatchObject({code:"unconfirmed",kind:"unsure",action:"dashboardSave"});
        expect(failedCalls.at(-1)).toMatchObject({code:"unconfirmed",kind:"unsure",action:"dashboardSave"});
        // Non-offline post-mutation error stays untouched.
        await expect(runChange({about:"홈",done:() => undefined,async run(send) {
            await send("dashboardSave");
            throw new RequestError("changed","changed",undefined,{kind:"state",action:"dashboardList"});
        }})).rejects.toMatchObject({code:"changed",kind:"state"});
        // Post-mutation offline thrown directly (bypassing send) is converted in outer catch too.
        await expect(runChange({about:"홈",done:() => undefined,async run(send) {
            await send("dashboardSave");
            throw offline("dashboardList");
        }})).rejects.toMatchObject({code:"unconfirmed",kind:"unsure",action:"dashboardSave"});
        // Post-mutation write (not a read) failing offline stays offline with its own action and marks details.partial=true (R4 M8 & R6 L1).
        await expect(runChange({about:"자동화",done:() => undefined,async run(send) {
            await send("dashboardSave");
            throw offline("automationStart");
        }})).rejects.toMatchObject({code:"offline",kind:"outside",action:"automationStart",details:{partial:true}});
        const runChange2 = createChange({
            send:(async (action: string) => {
                if (action === "automationStart") throw offline("automationStart");
                return {ok:true};
            }) as never,
            isRead:a => reads.has(a),allow:async () => false,failed:vi.fn(),say:vi.fn(),tell:vi.fn(),projectName:() => undefined,
        });
        const partialErr = await runChange2({about:"자동화",done:() => undefined,async run(send) {
            await send("automationActivate");
            await send("automationStart");
        }}).catch(e => e);
        expect(partialErr).toMatchObject({code:"offline",kind:"outside",action:"automationStart",details:{partial:true}});
        const {explain} = await import("../../web/app/errors.js");
        const partialText = explain(partialErr)?.text ?? "";
        expect(partialText).toContain("앞선 단계");
        expect(partialText).toContain("보내지 못했습니다");
        // Single-step offline write has no partial flag and keeps the plain not-sent wording.
        const singleErr = await runChange2({about:"자동화",done:() => undefined,run:send => send("automationStart")}).catch(e => e);
        expect((singleErr as {details?: {partial?: boolean}}).details?.partial).toBeUndefined();
        expect(explain(singleErr)?.text).toContain("요청을 보내지 못했습니다. 연결된 뒤 다시 시도하세요.");
        // Concurrent runs do not share mutated state.
        let release!: () => void;
        const held = new Promise<void>(r => { release = r; });
        const mutating = runChange({about:"a",done:() => undefined,async run(send) { await send("dashboardSave"); await held; }});
        await Promise.resolve();
        await expect(runChange({about:"b",done:() => undefined,run:send => send("dashboardList")})).rejects.toMatchObject({code:"offline",kind:"outside"});
        release();
        await mutating;
    });

    it("suppresses unseen completion and failure toasts when quiet is true or returns true, including through createHost (Pass 7 app #1)", async () => {
        const failed = vi.fn(), say = vi.fn(), tell = vi.fn();
        let shouldFail = false;
        const send = async (action: string) => {
            if (shouldFail) throw new RequestError("offline","offline",undefined,{kind:"outside",action});
            return {ok:true};
        };
        const runChange = createChange({send:send as never,isRead:() => false,allow:async () => false,failed,say,tell,projectName:() => "가게"});
        const {explain} = await import("../../web/app/errors.js");

        // 1) quiet: true suppresses unseen success & failure toasts and does NOT markTold:
        const okRes = await runChange({about:"앱 화면",of:{project:"p"},shown:() => false,visible:() => false,quiet:true,done:() => "완료",run:s => s("liveClose")});
        expect(okRes.told).toBe(false);
        expect(say).not.toHaveBeenCalled();
        expect(tell).not.toHaveBeenCalled();

        shouldFail = true;
        const err1 = await runChange({about:"앱 화면",of:{project:"p"},shown:() => false,visible:() => false,quiet:true,done:() => undefined,run:s => s("liveClose")}).catch(e => e);
        expect(err1).toBeInstanceOf(RequestError);
        expect(failed).not.toHaveBeenCalled();
        expect(explain(err1)).toBeDefined();

        // 2) quiet: () => flag through createHost (disposed/hidden host):
        let aborted = true;
        const hostChange = (c: Parameters<typeof runChange>[0]) => runChange({...c,shown:() => false,visible:() => false});
        const err2 = await hostChange({about:"앱 화면",of:{project:"p"},quiet:() => aborted,done:() => undefined,run:s => s("liveInput")}).catch(e => e);
        expect(err2).toBeInstanceOf(RequestError);
        expect(failed).not.toHaveBeenCalled();

        // 3) quiet: () => false still reports unseen failures normally:
        aborted = false;
        const err3 = await hostChange({about:"앱 화면",of:{project:"p"},quiet:() => aborted,done:() => undefined,run:s => s("liveInput")}).catch(e => e);
        expect(err3).toBeInstanceOf(RequestError);
        expect(failed).toHaveBeenCalledTimes(1);
    });
});

describe("the id of a wish", () => {
    it("stays while nobody knows how it went, and goes when the server shows that it has ended", async () => {
        const intent = createIntent(), ids: string[] = [];
        const press = (meaning: unknown = "a") => intent.run(meaning,async id => { ids.push(id); throw lost(); }).catch(() => undefined);
        await press();
        intent.ended("another one");
        await press();
        expect([ids[1] === ids[0],intent.open()]).toEqual([true,true]);
        intent.ended(ids[0]);
        expect(intent.open()).toBe(false);
        await press();
        await press("b");
        expect(new Set(ids).size,"another content is another wish").toBe(3);
    });
});

describe("App.request", () => {
    /** Only looks for the user, but the server may change something of its own on the way: a login is renewed, a dead container is
     *  forgotten. Nobody who closed the panel waits for that. */
    const lookups = new Set(["environmentLeft"]);
    let kinds: Map<string,"reading" | "action">;
    /** What the server says about each request. The features are created but not started, in a home folder of their own. */
    beforeAll(async () => {
        const home = mkdtempSync(join(tmpdir(),"ccc-kinds-"));
        vi.stubEnv("HOME",home);
        vi.stubEnv("USERPROFILE",home);
        const [{features},{createPageFeature},{createFileFeature},{requestKinds}] = await Promise.all([import("../server/composition/features.js"),
            import("../web/presentation/feature.js"),import("../files/presentation/feature.js"),import("../server/presentation/api.js")]);
        const nothing: unknown = new Proxy(() => undefined,{apply:() => nothing,
            get:(_target,key) => key === Symbol.toPrimitive ? () => "" : key === "then" ? undefined : nothing});
        kinds = requestKinds([createPageFeature(),createFileFeature,...features].map(create => create(nothing as never)));
        return () => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); };
    });

    /** Every use in the pages that is not proven to be a reading. */
    function unproven() {
        const {config} = ts.readConfigFile(join(web,"tsconfig.json"),ts.sys.readFile);
        const {fileNames,options} = ts.parseJsonConfigFileContent(config,ts.sys,web);
        const program = ts.createProgram(fileNames,options), checker = program.getTypeChecker(), found: string[] = [], followed = new Set<ts.Node>();
        const webRoot = web.replace(/\\/g,"/");
        const contract = program.getSourceFile(join(web,"app/contract.ts"))!;
        const isRequest = (symbol?: ts.Symbol) => !!symbol?.declarations?.some(d => d.getSourceFile() === contract
            && (ts.isMethodSignature(d) || ts.isPropertySignature(d)) && ts.isInterfaceDeclaration(d.parent) && d.parent.name.text === "App" && d.name.getText() === "request");
        const readings = (node: ts.Expression) => {
            const type = checker.getTypeAtLocation(node);
            return (type.isUnion() ? type.types : [type]).every(t => t.isStringLiteral() && (kinds.get(t.value) === "reading" || lookups.has(t.value)));
        };
        let checked = 0;
        for (const file of program.getSourceFiles()) {
            const fileName = file.fileName.replace(/\\/g,"/");
            const path = fileName.slice(webRoot.length + 1);
            // The host is what adds the end of the panel.
            if (!fileName.startsWith(webRoot + "/") || path === "app/host.ts") continue;
            const report = (node: ts.Node, why: string) => found.push(path + ":" + (file.getLineAndCharacterOfPosition(node.getStart()).line + 1) + " " + why);
            const calls = (use: ts.Expression) => {
                const {parent} = use;
                if (ts.isCallExpression(parent) && parent.expression === use) {
                    if (!parent.arguments[0] || !readings(parent.arguments[0])) report(parent,parent.arguments[0]?.getText() ?? "");
                    return;
                }
                const given = (call: ts.CallExpression) => checker.getResolvedSignature(call)?.parameters[call.arguments.indexOf(use)]?.valueDeclaration;
                const taken = ts.isParameter(parent) ? parent : ts.isCallExpression(parent) ? given(parent) : undefined;
                if (!taken || !ts.isParameter(taken) || !(taken.parent as ts.FunctionLikeDeclaration).body) report(use,"passed on");
                else follow(taken);
            };
            /** A function that is given the way to send. What it sends has to be a reading too. */
            const follow = (taken: ts.ParameterDeclaration) => {
                if (followed.has(taken)) return;
                followed.add(taken);
                const name = checker.getSymbolAtLocation(taken.name);
                const visit = (node: ts.Node) => {
                    if (ts.isIdentifier(node) && node.parent !== taken && checker.getSymbolAtLocation(node) === name) calls(node);
                    ts.forEachChild(node,visit);
                };
                visit(taken.parent);
            };
            const visit = (node: ts.Node) => {
                if (ts.isPropertyAccessExpression(node) && isRequest(checker.getSymbolAtLocation(node.name))) { checked++; calls(node); }
                else if (ts.isBindingElement(node) && (node.propertyName ?? node.name).getText() === "request"
                    && isRequest(checker.getTypeAtLocation(node.parent).getProperty("request"))) { checked++; report(node,"taken out"); }
                ts.forEachChild(node,visit);
            };
            visit(file);
        }
        return {found,checked};
    }
    it("sends only what the server calls a reading, because the end of a panel cancels it", () => {
        expect(kinds.get("repositoryAdd")).toBe("action");
        expect(kinds.get("fileRead")).toBe("reading");
        for (const name of lookups) expect(kinds.get(name)).toBe("action");
        const {found,checked} = unproven();
        expect(checked).toBeGreaterThan(50);
        expect(found).toEqual([]);
    });
});
