import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Definition } from "../../web/automation/model.js";
import { runText, runTone } from "../../web/automation/parts/run.js";
import { createAutomationFeature } from "../automation/presentation/feature.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import { sessionApi } from "../server/presentation/api.js";
import type { Feature, FeatureContext } from "../server/presentation/feature.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

let home: string, feature: Feature, call: (action: string, input?: object) => Promise<{status: number; body: unknown}>, printed: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    printed = vi.spyOn(console,"error").mockImplementation(() => undefined);
    const projects = nativeProjects(), events = createEvents(Date.now,() => undefined), sessions = {list:async () => ({sessions:[]})};
    const context = {projects,events,operations:nativeOperations(),services:{},report:() => undefined,origin:() => "http://127.0.0.1:1",owner:{},sessions};
    feature = createAutomationFeature(context as unknown as FeatureContext);
    const api = sessionApi({projects,owner:{} as never,sessions:sessions as never,events,features:[feature],changed:async () => undefined});
    call = (action,input = {}) => api({action,...input});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });
const draft = (more: object = {}): Definition => ({trigger:{type:"manual",settings:{}},steps:[],limit:3,...more});
const create = (value: object, name = "규칙") => call("automationCreate",{requestId:randomUUID(),name,draft:value});

it("tells the user what to correct in the document they wrote, and does not call it an error of CCC", async () => {
    expect((await create(draft())).status).toBe(200);
    for (const [value,text] of [
        [draft({limit:0}),"동시 실행 수는 1부터 20까지"],
        [draft({steps:[{id:"Große",type:"ask",input:{}}]}),"단계 ID는 영문 소문자로 시작합니다. 자동화 문서에서 이 부분을 확인하세요: steps.0.id"],
        [draft({more:1}),"확인하세요: 전체"],
    ] as const) {
        const wrong = {status:400,body:{code:"invalid",kind:"input",message:expect.stringContaining(text)}};
        expect(await create(value)).toMatchObject(wrong);
        expect(await call("automationPreview",{draft:value,event:{type:"manual",data:{}}})).toMatchObject(wrong);
    }
    expect(await create(draft()," ")).toMatchObject({status:400,body:{kind:"input",message:expect.stringContaining("자동화 이름")}});
    expect(printed).not.toHaveBeenCalled();
});

it("still calls a request that the page built wrongly an error of CCC", async () => {
    expect(await call("automationCreate",{requestId:"x",name:"규칙",draft:draft()})).toMatchObject({status:500,body:{code:"bad-request",kind:"defect"}});
});

it("marks exactly the requests that change nothing", () => {
    const reads = Object.entries(feature.actions!).filter(([,a]) => a.reads).map(([name]) => name.replace("automation","")).sort();
    expect(reads).toEqual(["Catalog","Choices","List","Preview","Read","Run","Runs","SetupState"]);
});

it("calls for the user only where a run cannot go on without them", () => {
    const of = (status: string, cause?: "login" | "job") => ({status,...(cause ? {wait:{reason:"event" as const,cause}} : {})});
    expect(["answer","approval","unconfirmed","paused"].map(s => runTone(of(s)))).toEqual(["wait","wait","wait","wait"]);
    expect(["queued","time","limit","event"].map(s => runTone(of(s)))).toEqual(["off","off","off","off"]);
    expect([runText(of("event","login")),runTone(of("event","login"))]).toEqual(["로그인 대기","wait"]);
    expect([runText(of("event","job")),runTone(of("event","job"))]).toEqual(["맡긴 작업 대기","off"]);
    // The cause belongs to the wait, not to what came after it.
    expect(runText(of("done","login"))).toBe("완료");
    const lacks = (account: "login" | "limit") => ({status:"limit",wait:{reason:"limit" as const,cause:"login" as const,account}});
    expect([runText(lacks("login")),runTone(lacks("login"))]).toEqual(["로그인 필요","wait"]);
    expect([runText(lacks("limit")),runTone(lacks("limit"))]).toEqual(["한도 도달","off"]);
    expect([runText(of("toString")),runTone(of("toString"))]).toEqual(["toString","off"]);
});

it("lets the user try a rule that is off, and does not turn it on by that", async () => {
    const made = (await create(draft({steps:[{id:"note",type:"transform",input:{text:"a"}}]}))).body as {id: string; revision: number};
    const start = (more = {}) => call("automationStart",{rule:made.id,requestId:randomUUID(),...more});
    expect(await start({off:true})).toMatchObject({status:400,body:{message:expect.stringContaining("먼저 내용을 적용")}});
    const ready = await call("automationActivate",{rule:made.id,revision:made.revision,enabled:false});
    expect(ready.body).toMatchObject({enabled:false,active:1});
    expect((await start()).body).toMatchObject({code:"disabled"});
    expect(await start({off:true})).toMatchObject({status:200,body:{run:expect.any(String)}});
    expect((await call("automationRead",{rule:made.id})).body).toMatchObject({enabled:false,active:1});
});

it("names every value that a condition or a text can use in the language of the user", async () => {
    interface Shape { title?: string; properties?: Record<string,Shape>; items?: Shape }
    interface Offer { id?: string; type?: string; output: Shape }
    const {body} = await call("automationCatalog") as {body: Record<"operations" | "triggers" | "events",Offer[]>}, unnamed: string[] = [];
    const look = (shape: Shape, path: string) => {
        for (const [key,child] of Object.entries(shape.properties ?? {})) {
            if (!/[가-힣]/.test(child.title ?? "")) unnamed.push(path + "." + key);
            look(child,path + "." + key);
        }
        if (shape.items) look(shape.items,path);
    };
    for (const {id,type,output} of [...body.operations,...body.triggers,...body.events]) look(output,id ?? type!);
    expect(unnamed).toEqual([]);
});

it("automationChoices returns global profiles even when project is omitted (Step 4 P2C-4)", async () => {
    expect(await call("automationChoices",{})).toEqual({
        status:200,
        body:{checkouts:[],repositories:[],profiles:[{id:"default",label:"default"}]},
    });
    const {choicesFrom} = await import("../../web/automation/choices.js");
    const req = vi.fn(async () => ({checkouts:[],repositories:[],profiles:[{id:"default",label:"default"},{id:"work",label:"work"}]}));
    const got = await choicesFrom({request:req} as never).of(undefined);
    expect(req).toHaveBeenCalledWith("automationChoices",{});
    expect(got.profiles).toEqual([{id:"default",label:"default"},{id:"work",label:"work"}]);
});
