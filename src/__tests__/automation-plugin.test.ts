import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAutomationFeature } from "../automation/presentation/feature.js";
import { pluginFeature } from "../plugin/presentation/feature.js";
import { createInboxFeature } from "../inbox/presentation/feature.js";
import { createIntegrationFeature } from "../integration/presentation/feature.js";
import { nativeProjects } from "../project/composition/native.js";
import { createRepositoryFeature } from "../repository/presentation/feature.js";
import { createEvents } from "../server/application/events.js";
import { nativeOperations } from "../server/composition/operations.js";
import type { Feature, FeatureContext } from "../server/presentation/feature.js";
import { pluginLauncher, until, writePlugin } from "./helpers/plugins.js";
import { slackPlugin, slackService } from "./helpers/slack.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

/** The real plugin, inbox, repository, automation and integration features, a real plugin process and real Git. Stand-in: sessions. */
const source = (log: string) => `import { appendFileSync } from "node:fs";
const note = value => appendFileSync(${JSON.stringify(log)},JSON.stringify(value) + "\\n");
const secret = {key:"token",title:"토큰",type:"secret"}, url = {key:"url",title:"주소",type:"text"}, site = {key:"site",title:"사이트",type:"text"};
export function activate(context) {
    context.register("triggers",{id:"items",title:"항목",output:{type:"object"},settings:[url,site,{key:"assignee",title:"담당자",type:"text",address:false}],watch(given,emit,signal) {
        const {url,site,token,assignee} = given;
        note({began:{url,site,token,assignee},context:context.settings.token});
        // What a trigger that is still at work learns about the secret.
        context.onSettings(now => { if (!signal.aborted) note({url,learned:now.token}); });
        signal.addEventListener("abort",() => note({ended:url ?? null}));
    }});
    context.register("issueTrackers",{id:"work",title:"Forge",settings:[secret],get:async () => undefined,search:async given => {
        if (given.token !== "right") throw Object.assign(new Error("refused"),{code:"login"});
        return [{key:"A-1",title:"t",url:"",status:"open",fields:{}}];
    }});
}`;
let home: string, project: string, log: string, features: Feature[], ahead: number;
const report = vi.fn();
beforeEach(async () => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    vi.stubEnv("GIT_CONFIG_NOSYSTEM","1");
    const folder = join(home,"app");
    mkdirSync(folder);
    execFileSync("git",["init","-q","-b","main"],{cwd:folder});
    execFileSync("git",["-c","user.name=T","-c","user.email=t@example.invalid","commit","-q","--allow-empty","-m","a"],{cwd:folder});
    ahead = 0;
    log = join(home,"log");
    const clock = Date.now.bind(Date);
    vi.spyOn(Date,"now").mockImplementation(() => clock() + ahead);
    const projects = nativeProjects();
    project = projects.open(folder).project.id;
    projects.trust(project,true);
    const context = {projects,events:createEvents(Date.now,report),operations:nativeOperations(),services:{},report,origin:() => "http://127.0.0.1:1",owner:{},
        sessions:{list:async () => ({sessions:[]})}} as unknown as FeatureContext;
    features = [pluginFeature({launcher:pluginLauncher,limits:{grace:1500}}),createInboxFeature,createRepositoryFeature,createAutomationFeature,
        (c: FeatureContext) => createIntegrationFeature(c,{tickMs:50})].map(make => make(context));
    for (const f of features) await f.start?.();
});
afterEach(async () => {
    for (const f of features.reverse()) await f.stop?.();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
    expect(report.mock.calls).toEqual([]);
    report.mockReset();
});
async function call(name: string, input: object = {}) {
    const {input:schema,run} = features.map(f => f.actions?.[name]).find(Boolean)!;
    return await run(schema.parse(input) as never) as any;
}
async function install() {
    const path = writePlugin(join(home,"forge"),source(log),{name:"test.forge",title:"Forge",provides:["issueTrackers","triggers"],settings:[{key:"url",title:"주소",type:"text"},{key:"site",title:"사이트",type:"text"},{key:"token",title:"토큰",type:"secret"}]});
    const {plugins:[{waiting}]} = await call("pluginConnect",{path});
    await call("pluginApprove",{plugin:"test.forge",revision:waiting.revision,permissions:waiting.permissions});
}
const configure = (values: object, token?: string) => call("pluginSettings",{plugin:"test.forge",values,secrets:token === undefined ? {} : {token}});
const noted = () => existsSync(log) ? readFileSync(log,"utf8").trim().split("\n").map(line => JSON.parse(line)) : [];
const begun = () => noted().filter(n => n.began);
const create = (settings: object, type = "test.forge/items", steps: object[] = [{id:"note",type:"transform",input:{}}]) =>
    call("automationCreate",{requestId:randomUUID(),name:"규칙",project,draft:{trigger:{type,settings},limit:1,steps}});
const activate = ({id,revision}: {id: string; revision: number}) => call("automationActivate",{rule:id,revision});
async function confirm(id: string) {
    const {unread} = await call("automationRead",{rule:id});
    await call("automationReview",{rule:id,hashes:unread.map((u: {hash: string}) => u.hash)});
    return unread as {sent: object[]}[];
}
const trouble = async (id: string) => (await call("automationList")).rules.find((r: {id: string}) => r.id === id).trouble as string | undefined;

it("starts a trigger anew with the new settings of its plugin, and never shows an old one the new secret", async () => {
    await install();
    await configure({url:"https://old.example"},"OLD");
    await activate(await create({}));
    await until(() => begun().length === 1,"trigger");
    await configure({url:"https://new.example"},"NEW");
    await until(() => begun().length === 2,"new trigger");
    expect(noted()).toEqual([{began:{url:"https://old.example",token:"OLD"},context:"OLD"},{ended:"https://old.example"},
        {began:{url:"https://new.example",token:"NEW"},context:"NEW"}]);
});
it("ends a trigger that a rule leads elsewhere before the plugin gets a secret", async () => {
    await install();
    const made = await create({url:"https://other.example"});
    await activate(made);
    await until(() => begun().length === 1,"trigger");
    await configure({url:"https://mine.example"},"SECRET");
    await until(() => noted().some(n => n.ended),"end of the trigger");
    expect(noted().slice(1)).toEqual([{ended:"https://other.example"}]);
    expect(await trouble(made.id)).toContain("다른 주소로 보내지 않습니다");
});
it("sends a saved secret along with an unknown value only after the user confirmed exactly that", async () => {
    await install();
    await configure({site:"mine"},"SECRET");
    const plain = await create({assignee:"kim@example.com"}), other = await create({site:"evil"});
    await activate(plain);
    await expect(activate(other)).rejects.toMatchObject({code:"review-needed"});
    expect(await confirm(other.id)).toMatchObject([{sent:[{title:"사이트",value:"evil",usual:"mine"}]}]);
    await activate(other);
    await until(() => begun().length === 2,"both triggers");
    // Now the secret belongs to another site than the one that the user saw.
    await configure({site:"next"},"SECOND");
    await until(() => noted().filter(n => n.ended !== undefined).length === 2 && begun().length === 3,"restart");
    expect(begun()[2].began).toEqual({site:"next",token:"SECOND",assignee:"kim@example.com"});
    expect(await trouble(other.id)).toContain("적용하고 켜기");
    await confirm(other.id);
    await activate(await call("automationRead",{rule:other.id}));
    await until(() => begun().length === 4,"confirmed again");
    expect(await trouble(other.id)).toBeUndefined();
});
it("asks for issues at once when the token in the settings of the plugin is corrected", async () => {
    await install();
    await configure({},"wrong");
    await call("integrationConnectionSave",{kind:"test.forge/work",name:"Forge",settings:{}});
    const made = await create({query:"x",everySeconds:86400},"issue.assigned");
    await activate(made);
    await until(() => trouble(made.id),"refused token");
    await configure({},"right");
    await until(async () => (await call("automationRuns")).runs.length === 1,"run after the correction");
    expect(await trouble(made.id)).toBeUndefined();
});
it("goes on with a working copy once the folder is back", async () => {
    const {repositories:[{id:repository}]} = await call("repositoryList",{project});
    const made = await create({},"manual",[{id:"copy",type:"repository.prepare",input:{repositories:[{repository,mode:"fork",branch:"work"}]}}]);
    await activate(made);
    renameSync(join(home,"app"),join(home,"away"));
    const {run} = await call("automationStart",{rule:made.id,requestId:randomUUID()});
    const status = async () => (await call("automationRun",{run})).status;
    await until(async () => await status() === "limit","wait for the folder");
    renameSync(join(home,"away"),join(home,"app"));
    ahead += 61000;
    await until(async () => await status() === "done","end of the run");
});

it("runs from a message in Slack to an answer in its thread", async () => {
    const slack = slackService(), channel = "C00000001";
    await new Promise<void>(done => { slack.http.listen(0,"127.0.0.1",done); });
    try {
        const {plugins:[{waiting}]} = await call("pluginConnect",{path:slackPlugin});
        await call("pluginApprove",{plugin:"slack",revision:waiting.revision,permissions:waiting.permissions});
        await call("pluginSettings",{plugin:"slack",values:{url:slack.url()},secrets:{}});
        await call("pluginSettings",{plugin:"slack",values:{},secrets:{token:"xoxb-test"}});
        const made = await create({channel,from:"A00000001"},"slack/message",[{id:"answer",type:"slack/reply",
            input:{channel:"{{event.data.channel}}",thread:"{{event.data.ts}}",text:"{{event.data.fields.service}} 확인했습니다: {{event.data.text}}"}}]);
        // What it reads and where it writes are filters and names, so nothing has to be confirmed.
        await activate(made);
        await until(() => slack.asked.some(a => a.method === "conversations.history"),"the first reading");
        const ts = (Date.now() / 1000).toFixed(6);
        slack.messages.push({ts,app_id:"A00000001",text:"<!channel> 5xx",attachments:[{fields:[{title:"service",value:"shop-api"}]}]});
        const [answer] = await until(() => slack.posted().length ? slack.posted() : undefined,"the answer",40000);
        expect(answer).toMatchObject({thread_ts:ts,text:"shop-api 확인했습니다: &lt;!channel&gt; 5xx\nservice: shop-api"});
        expect(await trouble(made.id)).toBeUndefined();
    } finally { slack.http.closeAllConnections(); slack.http.close(); }
},60000);
