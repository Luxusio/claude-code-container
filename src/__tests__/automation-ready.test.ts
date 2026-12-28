import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { github, jira } from "../../scripts/real-tests/integration-standins.mjs";
import { localRegistry } from "../automation/adapters/steps.js";
import { readyMade } from "../automation/domain/ready.js";
import type { Definition } from "../automation/domain/rule.js";
import { createAutomationFeature } from "../automation/presentation/feature.js";
import { commandsOf, hooksOf } from "../git/adapters/hooks.js";
import { trust } from "../git/adapters/settings.js";
import { gitFeature } from "../git/presentation/feature.js";
import { createIntegrationFeature } from "../integration/presentation/feature.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import type { Feature, FeatureContext } from "../server/presentation/feature.js";
import type { DelegationService, NewNotice, Work, WorkOutcome } from "../server/presentation/services.js";
import { startsManyProcesses } from "./helpers/limits.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

startsManyProcesses();
/** The ready automations with the real engine, integrations and Git, with a bare repository as the remote. Stand-ins: Jira, GitHub, Slack, the agents and the new branch. */
const token = "tok-1", report = vi.fn();
let home: string, root: string, bare: string, project: string, checkout: string, features: Feature[], closing: {close(): void}[], works: Work[], posted: {id: string; input: Record<string,unknown>}[];
let emit: ((e: {id: string; data: object}) => void) | undefined, agent: (work: Work) => Pick<WorkOutcome,"answer" | "fields">;
const run = (cwd: string, ...args: string[]) => execFileSync("git",args,{cwd,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim(), git = (...args: string[]) => run(root,...args);
beforeEach(async () => {
    home = temporaryHome();
    vi.stubEnv("HOME",home); vi.stubEnv("GIT_CONFIG_GLOBAL",join(home,"gitconfig")); vi.stubEnv("GIT_CONFIG_NOSYSTEM","1");
    writeFileSync(join(home,"gitconfig"),"[user]\n\tname = t\n\temail = t@example.org\n[init]\n\tdefaultBranch = main\n");
    root = join(home,"app"); bare = join(home,"remote.git");
    mkdirSync(root); mkdirSync(bare);
    run(bare,"init","-q","--bare"); git("init","-q"); git("commit","-q","--allow-empty","-m","first"); git("push","-q",bare,"main");
    // The other computer. Nothing is sent to a folder of this one without a question.
    writeFileSync(join(home,"ssh"),`#!/bin/sh\nfor last; do :; done\ncase $last in *receive-pack*) exec git receive-pack "${bare.replaceAll("\\","/")}";; esac\nexec git upload-pack "${bare.replaceAll("\\","/")}"\n`);
    vi.stubEnv("GIT_SSH_COMMAND",`sh "${join(home,"ssh").replaceAll("\\","/")}"`); vi.stubEnv("GIT_SSH_VARIANT","ssh");
    const projects = nativeProjects();
    ({project:{id:project},checkout:{id:checkout}} = projects.open(root));
    projects.trust(project,true);
    works = []; posted = []; closing = []; emit = undefined;
    const jobs = new Map<string,WorkOutcome>(), plugins = localRegistry(), string = {type:"string"};
    plugins.registerBuiltin("slack","1",{triggers:[{id:"slack/message",title:"",settings:["channel","from"].map(key => ({key,title:"",type:"text" as const})),
        output:{type:"object",properties:{channel:string,ts:string,text:string,link:string}},watch(_s,e,_signal,told) { emit = e as typeof emit; told!(); }}],
    steps:["reply"].map(id => ({id:"slack/" + id,title:"",effect:"write" as const,input:{type:"object"},output:{type:"object"},execute:async (input: unknown) => { posted.push({id,input:input as never}); return {output:{}}; }}))});
    const context = {projects,owner:{},events:createEvents(Date.now,report),operations:nativeOperations(),report,origin:() => "",sessions:{list:async () => ({sessions:[]})},
        services:{contributions:plugins,inbox:{onAnswer() { /* nobody answers */ },raise:(n: NewNotice) => n.key,close() { /* nothing */ }},
            repositories:{list:() => [{id:"app",name:"app"}],async prepare({repositories:[{branch}]}: {repositories: {branch: string}[]}) { git("switch","-qc",branch); return {checkouts:[{repository:"app",checkout,path:root,branch}]}; }},
            delegation:{registry:() => undefined,async start(work: Work) { const id = randomUUID(); works.push(work); jobs.set(id,{state:"completed",...agent(work)}); return {session:id}; },
                find:async () => undefined,outcome:async (_p: string, id: string) => jobs.get(id)!} as unknown as DelegationService}} as unknown as FeatureContext;
    features = [gitFeature(async () => 0)(context),createAutomationFeature(context),createIntegrationFeature(context,{watchUnitMs:2,timeoutMs:20000,tickMs:50})];
    for (const f of features) await f.start?.();
});
afterEach(async () => {
    for (const f of features.reverse()) await f.stop?.();
    for (const c of closing) c.close();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
    expect(report.mock.calls).toEqual([]);
    report.mockReset();
});
async function call(name: string, input: object = {}) {
    const {input:schema,run} = features.map(f => f.actions?.[name]).find(Boolean)!;
    return await run(schema.parse(input) as never) as any;
}
async function connect(kind: string, name: string, service: {url: string; close(): void}) {
    closing.push(service);
    const {id} = await call("integrationConnectionSave",{kind,name,baseUrl:service.url});
    await call("integrationTokenSet",{id,token,baseUrl:service.url});
    return id as string;
}
/** What an agent does with a ready one: it puts something in every gap. */
function filled(id: string, gaps: Record<string,string>): Definition {
    const text = JSON.stringify(readyMade.find(r => r.id === id)!.definition).replace(/<[^<>]+>/g,gap => {
        if (!(gap in gaps)) throw new Error("No value for " + gap);
        return gaps[gap];
    });
    return JSON.parse(text) as Definition;
}
const usual = {"<claude or codex>":"claude","<docker or local, as usual in the project>":"local","<repository ID>":"app","<base branch>":"main"};
async function on(draft: Definition) {
    const {id,revision,problems:found} = await call("automationCreate",{requestId:randomUUID(),name:"r",project,draft});
    expect(found.filter((p: {warning?: true}) => !p.warning)).toEqual([]);
    await call("automationActivate",{rule:id,revision});
}
const done = async () => { const {runs:[first]} = await call("automationRuns"), r = first && await call("automationRun",{run:first.id}); expect(r?.status,JSON.stringify(r?.wait ?? r?.ended ?? r?.steps?.map((s: any) => s.activity?.error))).toBe("done"); return r; };
async function hub() {
    const service = await github(token);
    await connect("github","GitHub",service);
    git("remote","add","origin",service.url + "/team/app.git"); git("remote","set-url","--push","origin","ssh://git.example/app.git");
    return service;
}

it("develops a new issue of the team up to a merge request with a reviewer", async () => {
    const tracker = await jira(token,[]), g = await hub();
    const at = await connect("jira-server","Jira",tracker);
    agent = () => { git("commit","-q","--allow-empty","-m","work"); return {answer:"만들었습니다."}; };
    await on(filled("team-issue",{...usual,"<connection ID>":at,"<project key or repository>":"AB","<prefix>":"ccc","<name without # or spaces>":"{{issue.key}}","<user name of the reviewer>":"kim"}));
    tracker.issues.push({key:"AB-1",title:"로그인",text:"만료되면\n다시 묻기",created:new Date(Date.now() + 60000).toISOString(),assignee:null} as never);
    await vi.waitFor(done,{interval:50,timeout:15000});
    expect(tracker.issues[0]).toMatchObject({status:"개발 중",assignee:"me"});
    expect(works).toMatchObject([{checkout,prompt:expect.stringContaining("AB-1 로그인\n\n만료되면\n다시 묻기")}]);
    expect(works[0].prompt).toContain("되돌리기 어려운 설계 결정이 필요하면 ask_user");
    expect(run(bare,"rev-parse","ccc/AB-1")).toBe(git("rev-parse","HEAD"));
    expect(run(bare,"rev-parse","main")).toBe(git("rev-parse","main"));
    expect(g.merges).toMatchObject([{source:"ccc/AB-1",target:"main",reviewers:["kim"]}]);
});

it.each([true,false])("answers an alert in its thread, and proposes a fix only for a defect in the code: %s", async fixable => {
    const g = await hub();
    agent = work => { if (!work.fields) { git("commit","-q","--allow-empty","-m","fix"); return {answer:"고쳤습니다."}; } return {answer:"토큰 만료",fields:{evidence:"로그",certain:"확실함",check1:fixable}}; };
    await on(filled("alert-cause",{...usual,"<channel ID>":"C1","<ID of the app that writes the alerts>":"B1","<short title>":"알림"}));
    await vi.waitFor(() => expect(emit).toBeDefined());
    emit!({id:"C1:1.1",data:{channel:"C1",ts:"1700000000.000100",text:"500 급증",link:"https://slack.example/1"}});
    await vi.waitFor(done,{interval:50,timeout:15000});
    expect(posted[0]).toEqual({id:"reply",input:{channel:"C1",thread:"1700000000.000100",text:"원인 (확실함): 토큰 만료\n근거: 로그"}});
    expect([works.length,g.merges.length,posted.length]).toEqual(fixable ? [2,1,2] : [1,0,1]);
    if (fixable) expect(posted[1].input.text).toContain(g.url);
});

it("sends to a folder of this computer only if nothing there runs that the user has not allowed", async () => {
    await hub();
    agent = () => ({answer:""});
    git("remote","set-url","--push","origin",bare);
    git("switch","-qc","work"); git("commit","-q","--allow-empty","-m","mine");
    expect((await push()).status).toBe("done");
    git("commit","-q","--allow-empty","-m","more");
    const ran = join(home,"ran");
    mkdirSync(join(bare,"hooks"),{recursive:true});
    writeFileSync(join(bare,"hooks/pre-receive"),`#!/bin/sh\necho x >> '${ran}'\n`,{mode:0o755});
    expect(JSON.stringify(await push())).toContain("이 컴퓨터의 폴더로 보내는 원격");
    expect(existsSync(ran)).toBe(false);
    trust(realpathSync(bare),commandsOf(hooksOf({own:[],user:new Set()},bare,realpathSync(bare),realpathSync(bare))));
    expect((await push()).status).toBe("done");
    expect(existsSync(ran)).toBe(true);
});

/** Runs only the step that sends the branch. */
const push = async () => {
    await on({trigger:{type:"manual",settings:{}},limit:1,steps:[{id:"push",type:"git.push",input:{}}]});
    const [{id}] = (await call("automationList")).rules.slice(-1);
    await call("automationStart",{rule:id,requestId:randomUUID()});
    return vi.waitFor(async () => {
        const all = (await call("automationRuns",{rule:id})).runs, r = await call("automationRun",{run:all[0].id});
        expect(["done","failed"]).toContain(r.status);
        return r;
    },{interval:30,timeout:10000});
};
it("never sends the default branch, commits of others or nothing at all", async () => {
    await hub();
    agent = () => ({answer:""});
    expect(JSON.stringify(await push())).toContain("기본 브랜치 main에는 바로 올리지 않습니다");
    git("switch","-qc","work"); git("fetch","-q",bare,"+refs/heads/*:refs/remotes/origin/*");
    writeFileSync(join(root,"left"),"");
    expect(JSON.stringify(await push())).toContain("올릴 커밋이 없습니다. 커밋하지 않은 변경만 있습니다.");
    git("commit","-q","--allow-empty","-m","mine");
    expect((await push()).steps[0].activity.output).toMatchObject({branch:"work",base:"main",dirty:true});
    // Again: nothing to send, and that is no failure.
    expect((await push()).status).toBe("done");
    git("reset","-q","--hard","HEAD~1"); git("commit","-q","--allow-empty","-m","other");
    const there = run(bare,"rev-parse","work");
    expect((await push()).status).toBe("failed");
    expect(run(bare,"rev-parse","work")).toBe(there);
});

it("starts no hook of the repository, and leaves a push that a hook checks to the user", async () => {
    await hub();
    agent = () => ({answer:""});
    const ran = join(root,"..","ran"), hook = (name: string) => writeFileSync(join(root,".git/hooks",name),"#!/bin/sh\necho x >> '" + ran + "'\n",{mode:0o755});
    git("switch","-qc","work"); git("commit","-q","--allow-empty","-m","mine");
    mkdirSync(join(root,".git/hooks"),{recursive:true});
    hook("pre-push");
    expect(JSON.stringify(await push())).toContain("pre-push 훅");
    expect(() => run(bare,"rev-parse","--verify","-q","work")).toThrow();
    rmSync(join(root,".git/hooks/pre-push"));
    hook("reference-transaction");
    expect((await push()).status).toBe("done");
    expect(run(bare,"rev-parse","work")).toBe(git("rev-parse","HEAD"));
    expect(existsSync(ran)).toBe(false);
});
