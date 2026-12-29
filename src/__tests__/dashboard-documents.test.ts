import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { gitSandbox } from "./helpers/git-repository.js";
import { work } from "./helpers/limits.js";
import { createAutomationFeature } from "../automation/presentation/feature.js";
import { maximumDocuments, maximumFile, maximumText, addWidget, bounded, moved, buildGraph, checkDashboard, checkLayout, defaultDashboard, defaultLayout, difference, duplicate, formatDocument, overlap, place, removeWidget,
    updateWidget, withoutPrivate, type DashboardDocument, type GraphSession, type Known } from "../dashboard/domain/index.js";
import { createDashboardFeature } from "../dashboard/presentation/feature.js";
import { nativeProjects } from "../project/composition/native.js";
import { createEvents } from "../server/application/events.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import type { Services } from "../server/presentation/services.js";
import { maxRequest } from "../web/presentation/server.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

let home: string;
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME",home); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

const known: Known = {widgets:[{id:"ccc.recentSessions",minimum:[3,2],settings:[]},{id:"ccc.action",minimum:[2,1],settings:[]},{id:"x.board",minimum:[2,2],settings:[{key:"pin",type:"secret"}]}],automations:["review"],projects:["p1"]};
/** Written by hand: unknown fields at every level, an unknown widget type and an order the editor would not choose. */
const written = `{
  "zeta": {"kept": [1, {"deep": null}]},
  "schemaVersion": 1,
  "id": "work",
  "columns": 12,
  "widgets": [
    {"note": "first", "id": "later", "type": "acme.unknown", "rect": [6,3,3,2], "settings": {"q": "a = \\"b\\""}, "x-extra": false},
    {"id": "sessions", "type": "ccc.recentSessions", "rect": [0,0,6,3], "limit": 5, "filter": {"runtime": ["codex"]}}
  ],
  "theme": "\\u2603"
}`;
const errors = (value: unknown) => checkDashboard(value,known).filter(p => p.level === "error").map(p => p.path);

it("code -> visual edits -> code keeps every field the editor does not know", () => {
    const source = JSON.parse(written) as DashboardDocument;
    let edited = place(source,"sessions",[3,2,6,3]);
    edited = addWidget(edited,"ccc.action",[2,1]);
    edited = updateWidget(edited,"action",{automationId:"review"});
    edited = updateWidget(edited,"action",{automationId:undefined});
    edited = removeWidget(edited,"action");
    const back = JSON.parse(formatDocument(edited)) as DashboardDocument;
    expect(back.widgets.some(w => w.id === "action")).toBe(false);
    expect(back.widgets[1].rect).toEqual([3,2,6,3]);
    expect(back.widgets[0].rect).toEqual([6,5,3,2]); // it was in the way
    const restored = {...back,widgets:back.widgets.map((w,i) => ({...w,rect:source.widgets[i].rect}))};
    expect(JSON.stringify(restored)).toBe(JSON.stringify(source)); // also the order of the keys
    expect(formatDocument(JSON.parse(formatDocument(source)))).toBe(formatDocument(source));
    expect(formatDocument(source)).toContain('"rect": [6,3,3,2]');
    const copy = duplicate(source,["work","work-copy"]);
    expect([copy.id,copy.title,copy.zeta]).toEqual(["work-copy-2","work 사본",source.zeta]);
});

it("refuses ambiguous documents and only warns about parts that are missing here", () => {
    const w = {id:"a",type:"ccc.recentSessions",rect:[0,0,6,3]}, doc = (...widgets: object[]) => ({schemaVersion:1,id:"d",columns:12,widgets});
    expect(checkDashboard(JSON.parse(written),known).map(p => p.level)).toEqual(["warning"]);
    expect(errors(doc(w))).toEqual([]);
    expect(errors(doc(w,{...w,rect:[6,0,6,3]}))).toEqual(["widgets[1].id"]);
    expect(errors(doc(w,{...w,id:"b",rect:[5,2,3,3]}))).toEqual(["widgets[1].rect"]);
    for (const rect of [[7,0,6,3],[-1,0,3,3],[0,0,0,3],[0,0,3],[0,199,3,3],[0,0,1.5,2]]) expect(errors(doc({...w,rect})),String(rect)).toEqual(["widgets[0].rect"]);
    expect(errors(doc({...w,type:"ccc.action",automationId:"gone"}))).toEqual(["widgets[0].automationId"]);
    expect(errors(doc({...w,type:"x.board",settings:{pin:"1234"}}))).toEqual(["widgets[0].settings.pin"]);
    expect(errors({...doc(w),schemaVersion:2})).toEqual(["schemaVersion"]);
    expect(errors([])).toEqual([""]);
    expect(errors({...doc(w),id:"../x",columns:0})).toEqual(["id","columns","widgets[0].rect"]);
    expect(checkDashboard(defaultDashboard,{...known,widgets:known.widgets}).some(p => p.level === "error")).toBe(false);
    expect(checkLayout(defaultLayout,known)).toEqual([]);
    const layout = (root: unknown) => checkLayout({schemaVersion:1,id:"l",root},{...known,panels:["git","terminal"]}).map(p => p.level + p.path);
    expect(layout({split:"row",children:[{tabs:["git"]},{tabs:["git"]}]})).toEqual(["errorroot.children[1].tabs"]);
    expect(layout({split:"row",sizes:[1],children:[{tabs:["git"]},{tabs:["terminal","acme.panel"],active:"terminal"}]})).toEqual(["errorroot.sizes","warningroot.children[1].tabs"]);
});

it("random moves never overlap, leave the grid or lose a widget", () => {
    let seed = 7; const random = (n: number) => (seed = seed * 48271 % 2147483647) % n;
    let doc: DashboardDocument = {schemaVersion:1,id:"d",columns:12,widgets:[]};
    for (let i = 0; i < 14; i++) doc = addWidget(doc,"t",[1 + random(6),1 + random(4)]);
    for (let i = 0; i < 400; i++) {
        const w = doc.widgets[random(14)], width = 1 + random(12);
        doc = place(doc,w.id,[random(13 - width),random(30),width,1 + random(5)]);
        for (const [n,a] of doc.widgets.entries()) for (const b of doc.widgets.slice(n + 1)) expect(overlap(a.rect,b.rect)).toBe(false);
    }
    expect(errors(doc)).toEqual([]);
    expect(doc.widgets).toHaveLength(14);
});

it("moving a widget never changes its size", () => {
    expect(moved([1,0,6,60],12)).toEqual([1,0,6,60]);
    expect(moved([9.4,180,6,60],12)).toEqual([6,140,6,60]);
    expect(moved([-2,-1,1,1],12)).toEqual([0,0,1,1]);
    // Another width leaves the height alone.
    expect(bounded([1,0,7,60],12,[2,2])).toEqual([1,0,7,60]);
    expect(bounded([1,0,1,1],12,[2,2])).toEqual([1,0,2,2]);
});

it("differences name the widget, not its position", () => {
    const a = JSON.parse(written), b = JSON.parse(written);
    b.widgets.reverse(); b.widgets[0].limit = 9; delete b.theme; b.widgets.push({id:"n",type:"t",rect:[0,9,1,1]});
    expect(difference(a,b).map(c => c.kind + " " + c.path)).toEqual(["changed widgets[sessions].limit","added widgets[n]","removed theme"]);
});

it("a file for another computer has no tokens, environment values or folders, and says what is missing", () => {
    const {value,omitted} = withoutPrivate({a:{apiToken:"x",env:{A:"1"},title:"Release 1/2",url:"https://git.example.com/team/app",maxTokens:5},list:["/Users/me/app","ok"],
        b:"C:\\work\\app",c:"see ~/notes",d:"ghp_0123456789abcdefghij",e:"https://user:pw@example.com",environment:"docker",key:"PROJ-1"});
    expect(value).toEqual({a:{title:"Release 1/2",url:"https://git.example.com/team/app",maxTokens:5},list:["ok"],environment:"docker",key:"PROJ-1"});
    expect(omitted.sort()).toEqual(["a.apiToken","a.env","b","c","d","e","list[0]"]);
});

it("the graph keeps one node per session with several repositories and separates the relations", () => {
    const s = (id: string, more: Partial<GraphSession> = {}): GraphSession => ({id,project:"p",title:id,runtime:"claude",state:"running",completed:false,external:false,peers:[],checkouts:[],...more});
    const graph = buildGraph([s("a",{checkouts:["one","two"],peers:["b"]}),s("b",{parent:"a",peers:["a"],checkouts:["one"]}),s("c",{parent:"gone",checkouts:["old"],subagents:[{id:"h",type:"Explore",state:"running"}]})],
        [{id:"one",project:"p",name:"app",path:"/x/app"},{id:"two",project:"p",name:"app",path:"/y/app"},{id:"idle",project:"p",name:"z",path:"/z"}]);
    expect(graph.sessions.map(n => n.id)).toEqual(["a","b","c"]);
    expect(graph.sessions[2].subagents).toEqual([{id:"h",type:"Explore",state:"running"}]);
    expect(graph.sessions[0]).not.toHaveProperty("subagents");
    expect(graph.edges.map(e => e.kind + e.from + ">" + e.to).sort()).toEqual(["createda>b","talksa>b","usesa>one","usesa>two","usesb>one","usesc>old"]);
    expect(graph.checkouts.map(c => c.id)).toEqual(["one","two","old"]);
});

function feature(services: Services = {}, more: object = {}) {
    const events = createEvents(Date.now,() => {}), projects = nativeProjects();
    const forbidden = new Proxy({},{get: (_t,name) => { throw new Error("used " + String(name)); }});
    const context = {events,services,projects,owner:forbidden,operations:forbidden,sessions:{list:async () => ({sessions:[]}),start:() => { throw new Error("started"); }},report() {},origin:() => "",...more} as unknown as FeatureContext;
    const made = createDashboardFeature(context);
    return {events,projects,call:async (name: string, input: object = {}) => { const a = made.actions![name]; return await a.run(a.input.parse(input) as never) as any; }};
}
const save = (doc: any, base = 0) => ({kind:"dashboard",id:doc.id,base,doc});

it("two editors: the later save gets the difference, a repeated save does not write twice", async () => {
    const {call,events} = feature(), doc = JSON.parse(written);
    const {revision} = await call("dashboardSave",save(doc));
    const mine = {...doc,title:"Mine"}, theirs = place(doc,"sessions",[0,6,6,3]);
    const second = await call("dashboardSave",save(theirs,revision));
    expect((await call("dashboardSave",save(theirs,revision))).revision).toBe(second.revision);
    const refused = await call("dashboardSave",save(mine,revision)).catch(e => e);
    expect(refused).toMatchObject({code:"changed",details:{revision:second.revision,doc:{widgets:theirs.widgets}}});
    expect(refused.details.changes.map((c: {path: string}) => c.path).sort()).toEqual(["title","widgets[sessions].rect"]);
    expect(events.since(0).events.filter(e => e.type === "dashboard.changed")).toHaveLength(2);
    // An editor of a removed document cannot overwrite its successor.
    await call("dashboardRemove",{kind:"dashboard",id:"work",base:second.revision});
    await call("dashboardSave",save(doc));
    await expect(call("dashboardSave",save(mine,second.revision))).rejects.toMatchObject({code:"changed"});
    expect(JSON.parse(readFileSync(join(home,".ccc/server/dashboard/documents.json"),"utf8")).content.dashboard[0].doc).toEqual(doc);
});

it("a broken reference stops a new entry but not another change of a saved dashboard", async () => {
    const list = [{id:"r1",title:"Review",enabled:true}], start = vi.fn(async () => ({run:"run-1"}));
    const services = {automations:{receive:async () => ({runs:[]}),start,rules:() => list}} as Services;
    const {call} = feature(services), doc = {schemaVersion:1,id:"b",columns:12,widgets:[{id:"go",type:"ccc.action",rect:[0,0,2,1],automationId:"r1"}]};
    await expect(call("dashboardSave",save({...doc,widgets:[{...doc.widgets[0],automationId:"zz"}]}))).rejects.toMatchObject({code:"invalid"});
    const {revision} = await call("dashboardSave",save(doc));
    const requestId = randomUUID();
    expect(await call("dashboardStart",{automation:"r1",requestId})).toEqual({run:"run-1"});
    expect(start).toHaveBeenCalledWith("r1",requestId);
    list.length = 0;
    await expect(call("dashboardStart",{automation:"r1",requestId})).rejects.toMatchObject({code:"not-found"});
    expect((await call("dashboardSave",save({...doc,title:"T"},revision))).problems).toMatchObject([{level:"warning"}]);
});

it("settings travel in one file: v1 is still read, a review changes nothing and applying is all or nothing", async () => {
    mkdirSync(join(home,".ccc"),{recursive:true}); writeFileSync(join(home,".ccc/config.json"),JSON.stringify({defaultTool:"codex",remote:{key:"private"},inbox:{showRead:true}}));
    const doc = {...JSON.parse(written),folder:"/Users/me/app",nested:{token:"abc"}};
    const start = vi.fn(), register = vi.fn(() => () => {});
    const one = feature({automations:{start,receive:start} as never,contributions:{registerBuiltin:register,list:() => [],get:() => undefined,hold:vi.fn(),release:vi.fn(),settings:() => ({}),changed:() => () => {}}});
    await one.call("dashboardSave",save(doc));
    const {file,omitted} = await one.call("settingsExport");
    expect(file).toMatchObject({version:2,defaultTool:"codex",inbox:{showRead:true},usage:{warningPercent:20},layouts:[]});
    expect(JSON.stringify(file)).not.toMatch(/private|abc|Users/);
    expect(omitted).toEqual(["dashboards[0].folder","dashboards[0].nested.token"]);
    const alone = await one.call("settingsExport",{only:{kind:"dashboard",id:"work"}});
    expect(Object.keys(alone.file)).toEqual(["version","dashboards","layouts"]);
    const before = readFileSync(join(home,".ccc/server/dashboard/documents.json"),"utf8"), sequence = one.events.since(0).sequence;
    const review = await one.call("settingsReview",{file:{...file,defaultTool:"claude",dashboards:[...file.dashboards,{...defaultDashboard,id:"new",widgets:[{id:"x",type:"evil.run",rect:[0,0,1,1],automationId:"rm"}]}]}});
    expect(readFileSync(join(home,".ccc/server/dashboard/documents.json"),"utf8")).toBe(before);
    expect(one.events.since(0).sequence).toBe(sequence);
    expect(start).not.toHaveBeenCalled(); expect(register).toHaveBeenCalledTimes(1);
    expect(review.documents.map((d: any) => [d.id,d.exists,d.problems.some((p: any) => p.level === "error")])).toEqual([["work",true,false],["new",false,false]]);
    const entries = review.documents.map(({kind,doc,revision}: any) => ({kind,doc,revision}));
    // Nothing is written if one part changed since the review.
    await expect(one.call("settingsApply",{general:{change:review.general.incoming,expected:{...review.general.current,defaultTool:"agy"}},documents:entries})).rejects.toMatchObject({code:"changed"});
    expect(readFileSync(join(home,".ccc/server/dashboard/documents.json"),"utf8")).toBe(before);
    expect(await one.call("settingsApply",{general:{change:review.general.incoming,expected:review.general.current},documents:entries})).toEqual({written:2,chosen:[]});
    expect(JSON.parse(readFileSync(join(home,".ccc/config.json"),"utf8"))).toMatchObject({defaultTool:"claude",remote:{key:"private"}});
    const old = await one.call("settingsReview",{file:{version:1,defaultTool:"agy",inbox:{},usage:{}}});
    expect(old).toMatchObject({documents:[],general:{incoming:{defaultTool:"agy",inbox:{refreshSeconds:10}}}});
    await expect(one.call("settingsReview",{file:{version:2,remote:{}}})).rejects.toMatchObject({code:"invalid"});
});

it("offers the views of running plugins as widgets and panels, and the issue widget needs a tracker", async () => {
    const views = [{plugin:"acme",id:"board",title:"판",place:["panel"]},{plugin:"acme",id:"tile",title:"타일",place:["widget"]}];
    const {call} = feature({plugins:{views:() => views} as never}), {widgets,panels} = await call("dashboardCatalog");
    expect(Object.fromEntries(widgets.map((w: any) => [w.id,w.available]))).toMatchObject({"acme/tile":true,"ccc.issues":false,"ccc.action":false,"ccc.usage":true});
    expect(widgets.filter((w: any) => w.plugin)).toEqual([{id:"acme/tile",title:"타일",minimum:[3,2],settings:[],source:{view:"tile"},plugin:"acme",available:true}]);
    expect(panels).toEqual([{id:"plugin:acme/board",title:"판"}]);
    expect((await feature().call("dashboardCatalog")).panels).toEqual([]);
    await expect(call("dashboardQuery",{query:"sessionStop"})).rejects.toThrow();
});

it("a hostile file is refused with a short answer", async () => {
    const widgets = (n: number) => Array.from({length:n},(_,i) => ({id:"w" + i,type:"t",rect:[0,0,1,1]})), doc = (n: number) => ({schemaVersion:1,id:"d",columns:1,widgets:widgets(n)});
    expect(checkDashboard(doc(6300),known).map(p => p.path)).toEqual(["widgets"]);
    // One overlap for each widget, not one for each pair.
    expect(checkDashboard(doc(60),known).filter(p => p.path.endsWith("rect"))).toHaveLength(59);
    expect(JSON.stringify(checkDashboard({...doc(0),widgets:widgets(60).map(w => ({...w,id:"x".repeat(1000),type:"y".repeat(1000)}))},known)).length).toBeLessThan(40000);
    expect(checkLayout({schemaVersion:1,id:"l",root:{tabs:Array.from({length:5000},(_,i) => "p" + i)}},{...known,panels:[]})).toHaveLength(1);
    const {call} = feature(), review = await call("settingsReview",{file:{version:2,dashboards:[doc(6300)],layouts:[{schemaVersion:1,id:"default",root:{tabs:["session"]},big:"x".repeat(200000)}]}});
    expect(review.documents.map((d: any) => [d.problems.length,d.problems[0].level,d.changes.length])).toEqual([[1,"error",0],[1,"error",0]]);
});

it("the largest possible export fits into what an import accepts", () => {
    const general = {defaultTool:"opencode",inbox:{showRead:true,refreshSeconds:300},usage:{warningPercent:100}};
    const entries = Array.from({length:2 * maximumDocuments},() => ({kind:"dashboard",doc:"x".repeat(maximumText - 2),revision:Number.MAX_SAFE_INTEGER}));
    expect(JSON.stringify({action:"settingsApply",documents:entries,general:{change:general,expected:general}}).length).toBeLessThan(maximumFile);
    expect(maximumFile * 3).toBeLessThan(maxRequest); // a Korean character has three bytes
});

it("secret names are found in every spelling, also in lists of variables and addresses", () => {
    const {value,omitted} = withoutPrivate({secretKey:"a",signingKey:"b",SSHKey:"c",envVars:{API:"x"},environment:["DB_PASSWORD=hunter2"],environmentVariables:{A:"1"},env_file:"x",tokens:["t"],
        url:"https://tok3n@git.example.com/x",call:"https://x.example.com/?access_token=abc",list:[{name:"API_TOKEN",value:"v"},{name:"PLAIN",value:"v"}],flags:["A=1","DB_PASSWORD=x"],
        issueKey:"AB-1",sortKey:"n",key:"AB-2",compass:"n",monkey:"m",maxTokens:5,repo:"ssh://git@example.com/a.git",query:"project = AB AND key=AB-1",environmentName:"qa"});
    expect(value).toEqual({list:[{name:"API_TOKEN"},{name:"PLAIN",value:"v"}],flags:["A=1"],issueKey:"AB-1",sortKey:"n",key:"AB-2",compass:"n",monkey:"m",maxTokens:5,repo:"ssh://git@example.com/a.git",query:"project = AB AND key=AB-1",environmentName:"qa"});
    expect(omitted).toHaveLength(12);
    expect(work(() => withoutPrivate({a:"a".repeat(60000),b:"a=".repeat(30000)}))).toBeLessThan(1000);
});

it("an exported file has no names in one word, encoded logins or webhook addresses", () => {
    const hidden = {secretkey:"a",signingkey:"b",authkey:"c",accesskey:"d",encryptionkey:"e",dbpassword:"f",githubtoken:"g",githubtokens:["g"],authHeader:"Basic " + btoa("user:pass word"),
        hook:"https://hooks.slack.com/services/T000/B000/XXXXXXXX",chat:"https://discord.com/api/webhooks/123456/abcdefghijk",bot:"https://api.telegram.org/bot12:AbC/send"};
    const kept = {title:"Basic settings",note:"Basic authentication",monkey:"m",hotkeys:["a"],secretary:"Kim",maxtokens:5,docs:"https://example.com/webhooks/overview",key:"AB-1",value:"v"};
    const {value,omitted} = withoutPrivate({...hidden,...kept,list:[{key:"API_TOKEN",value:"leak"},{key:"AB-2",value:"v"}]});
    expect(value).toEqual({...kept,list:[{key:"API_TOKEN"},{key:"AB-2",value:"v"}]});
    expect(omitted.sort()).toEqual([...Object.keys(hidden),"list[0].value"].sort());
    expect(work(() => { for (const part of ["/hooks/","hook.","Basic ","token","//"]) withoutPrivate({a:part.repeat(60000 / part.length),[part.repeat(9000)]:"b"}); })).toBeLessThan(1000);
});

it("the graph shows real messages, also between parent and child, and tells a mere link apart", () => {
    const s = (id: string, more: Partial<GraphSession> = {}): GraphSession => ({id,project:"p",title:id,runtime:"claude",state:"running",completed:false,external:false,peers:[],checkouts:[],...more});
    const {edges} = buildGraph([s("a",{peers:["b"]}),s("b",{peers:["a"]}),s("c",{parent:"a"}),s("d",{peers:["a"]})],[],[{from:"a",to:"c"},{from:"d",to:"a"},{from:"a",to:"gone"}]);
    expect(edges).toEqual([{kind:"talks",from:"a",to:"c"},{kind:"talks",from:"a",to:"d"},{kind:"talks",from:"a",to:"b",silent:true},{kind:"created",from:"a",to:"c"}]);
});

it("helpers of a session that ended are not shown as running, and rows say how a session ended", async () => {
    const helper = {id:"h",type:"Explore",state:"running"}, list = ["running","exited","unknown"].map((state,i) => ({id:"s" + i,source:"ccc",title:"T",state,mode:i === 1 ? "pipe" : "pty",exitCode:i === 1 ? 1 : undefined,completed:false,createdAt:3 - i,refs:{runtime:"claude",checkouts:[]},agent:{phase:i === 1 ? "failed" : "open",peers:[]}}));
    const project = randomUUID(), {call} = feature({},{projects:{list:() => [{id:project,name:"P",checkouts:[]}]},sessions:{list:async () => ({sessions:list})},agents:() => [{project,registry:{list:() => list.map(s => ({id:s.id,subagents:[helper]})),exchanges:() => []}}]});
    const graph = await call("dashboardQuery",{query:"graph"});
    expect(graph.sessions.map((s: any) => s.subagents?.[0].state)).toEqual(["running","ended",undefined]);
    expect((await call("dashboardQuery",{query:"recentSessions"})).rows.map((r: any) => [r.phase,r.job,r.exitCode])).toEqual([["open",false,undefined],["failed",true,1],["open",false,undefined]]);
});

it("takes from the registry whether a session without a kept terminal is a job", async () => {
    const external = (id: string, phase: string, job: boolean) => ({
        id,source:"external",title:id,state:"exited",refs:{runtime:"claude"},agent:{phase,job,peers:[]},
    });
    // A terminal can fail and a job can be completed, so the phase tells nothing about the kind.
    const list = [external("finished job","completed",true),external("lost job","unknown",true),external("terminal","failed",false)];
    const {call} = feature({},{projects:{list:() => [{id:randomUUID(),name:"P",checkouts:[]}]},sessions:{list:async () => ({sessions:list})}});
    const {rows} = await call("dashboardQuery",{query:"recentSessions"});
    expect(rows.map((r: {id: string; job: boolean}) => [r.id,r.job])).toEqual([["finished job",true],["lost job",true],["terminal",false]]);
    expect((await call("dashboardQuery",{query:"graph"})).sessions.map((s: {job: boolean}) => s.job)).toEqual([true,true,false]);
});

it("recent sessions put whoever waits first, but not what the user has archived", async () => {
    const session = (id: string, createdAt: number, more = {}) => ({
        id,source:"ccc",title:id,state:"running",mode:"pty",completed:false,createdAt,refs:{runtime:"claude",checkouts:[]},...more,
    });
    const waiting = {activity:{state:"waiting",since:1}};
    const list = [session("archived",1,{...waiting,completed:true}),session("waits",2,waiting),session("new",3)];
    const projects = {list:() => [{id:randomUUID(),name:"P",checkouts:[]}]};
    const {call} = feature({},{projects,sessions:{list:async () => ({sessions:list})}});
    const {rows} = await call("dashboardQuery",{query:"recentSessions"});
    expect(rows.map((r: {id: string}) => r.id)).toEqual(["waits","new","archived"]);
});

it("the button and the run list work with the real automation feature", async () => {
    const projects = nativeProjects(), events = createEvents(Date.now,() => {}), services: Services = {};
    const context = {events,projects,services,sessions:{list:async () => ({sessions:[]})},owner:{},operations:{},origin:() => "",report() {}} as unknown as FeatureContext;
    const automation = createAutomationFeature(context), {call} = feature(services);
    await automation.start!();
    try {
        const ask = async (name: string, input: object) => { const a = automation.actions![name]; return await a.run(a.input.parse(input) as never) as any; };
        const draft = {trigger:{type:"manual",settings:{}},steps:[{id:"note",type:"transform",input:{a:1}}],limit:1};
        const rule = await ask("automationCreate",{requestId:randomUUID(),name:"검토 시작",draft});
        expect((await call("dashboardCatalog")).automations).toEqual([]); // nothing can start before a version exists
        await ask("automationActivate",{rule:rule.id,revision:rule.revision});
        const {automations,widgets} = await call("dashboardCatalog");
        expect(automations).toEqual([{id:rule.id,title:"검토 시작",enabled:true}]);
        expect(widgets.filter((w: any) => ["ccc.action","ccc.automationRuns"].includes(w.id)).map((w: any) => w.available)).toEqual([true,true]);
        const requestId = randomUUID(), {run} = await call("dashboardStart",{automation:rule.id,requestId});
        expect((await call("dashboardStart",{automation:rule.id,requestId})).run).toBe(run);
        await vi.waitFor(async () => expect((await call("dashboardQuery",{query:"automationRuns"})).rows).toMatchObject([{id:run,rule:rule.id,title:"검토 시작",state:"done"}]));
    } finally { await automation.stop!(); }
    // An automation feature without these answers offers nothing that cannot work.
    const {widgets} = await feature({automations:{receive:vi.fn(),start:vi.fn()} as never}).call("dashboardCatalog");
    expect(widgets.filter((w: any) => !w.available).map((w: any) => w.id)).toEqual(["ccc.automationRuns","ccc.issues","ccc.action","ccc.app"]);
});

it("a connected folder without Git is neither a failure nor a repository without changes", async () => {
    const box = gitSandbox();
    try {
        const f = box.feature(), plain = join(box.home,"plain");
        mkdirSync(plain); f.projects.connect(f.base.project,plain);
        const {call} = feature(f.services,{projects:f.projects}), changed = () => call("dashboardQuery",{query:"changedRepositories"});
        expect(await changed()).toEqual({rows:[],total:0,checked:1,failed:0});
    } finally { box.close(); }
});

it("one project that cannot be read hides no other, and is named", async () => {
    const list = ["P","Q"].map(name => ({id:randomUUID(),name,checkouts:[]})), session = {id:"s",source:"ccc",title:"T",state:"running",refs:{runtime:"claude",checkouts:[]}};
    let broken: string[] = [list[1].id];
    const {call} = feature({},{projects:{list:() => list},sessions:{list:async (id: string) => {
        if (broken.includes(id)) throw new Error("damaged");
        return {sessions:[session]};
    }}});
    for (const query of ["recentSessions","running"]) {
        const answer = await call("dashboardQuery",{query});
        expect([answer.rows.length,answer.unread]).toEqual([1,[{id:list[1].id,name:"Q"}]]);
    }
    expect(await call("dashboardQuery",{query:"graph"})).toMatchObject({sessions:[{id:"s"}],unread:[{id:list[1].id,name:"Q"}]});
    broken = list.map(p => p.id);
    await expect(call("dashboardQuery",{query:"running"})).rejects.toThrow("damaged");
    broken = [];
    expect(await call("dashboardQuery",{query:"running"})).not.toHaveProperty("unread");
});

it("changed working copies come in the order of the project, with their number, and again after a change", async () => {
    const project = {id:randomUUID(),name:"P",checkouts:["a","b","c"].map(id => ({id,path:"/p/" + id,state:"ready"}))};
    const dirty = new Set(["a","b","c"]), wait: Record<string,number> = {a:20,b:10,c:0};
    const summary = vi.fn(async (_project: string, id: string) => { const now = dirty.has(id); await new Promise(done => setTimeout(done,wait[id])); return {dirty:now}; });
    const {call,events} = feature({git:{summary}} as never,{projects:{list:() => [project]}}), changed = () => call("dashboardQuery",{query:"changedRepositories",limit:2});
    const first = await changed();
    expect([first.rows.map((r: {checkout: string}) => r.checkout),first.total]).toEqual([["a","b"],3]);
    dirty.delete("a");
    expect((await changed()).total).toBe(3);
    expect(summary).toHaveBeenCalledTimes(3);
    events.publish({type:"git.changed",project:project.id});
    expect((await changed()).rows.map((r: {checkout: string}) => r.checkout)).toEqual(["b","c"]);
});

it("counts every repository with changes, and lists them in the order of the project whichever answers first", async () => {
    const checkouts = [1,2,3,4].map(n => ({id:"c" + n,path:"/w/r" + n,state:"ready"}));
    const summary = async (_project: string, checkout: string) => { await new Promise(done => setTimeout(done,20 - 5 * Number(checkout[1]))); return {dirty:checkout !== "c2",branch:"main",head:"1"}; };
    const {call} = feature({git:{summary}} as unknown as Services,{projects:{list:() => [{id:"p",name:"p",checkouts}]}});
    const {rows,...rest} = await call("dashboardQuery",{query:"changedRepositories",limit:2});
    expect([rows.map((r: {checkout: string}) => r.checkout),rest]).toEqual([["c1","c3"],{total:3,checked:4,failed:0}]);
});

it("settings of an unreadable file come with the problem", async () => {
    const {call} = feature(), damaged = '{"defaultTool":"cod';
    expect(await call("settingsRead")).not.toHaveProperty("problem");
    mkdirSync(join(home,".ccc"),{recursive:true});
    writeFileSync(join(home,".ccc/config.json"),damaged);
    const {problem,...expected} = await call("settingsRead");
    expect(problem).toContain("~/.ccc/config.json");
    await expect(call("settingsApply",{general:{change:{defaultTool:"codex"},expected},documents:[]})).rejects.toThrow();
    expect(readFileSync(join(home,".ccc/config.json"),"utf8")).toBe(damaged);
});

it("exports no defaults in the place of settings that cannot be read", async () => {
    const {call} = feature();
    await call("dashboardSave",save(JSON.parse(written)));
    mkdirSync(join(home,".ccc"),{recursive:true});
    for (const text of ['{"defaultTool":"cod','{"defaultTool":"codex","inbox":{"refreshSeconds":1}}']) {
        writeFileSync(join(home,".ccc/config.json"),text);
        expect((await call("settingsRead")).problem).toContain("~/.ccc/config.json");
        await expect(call("settingsExport")).rejects.toMatchObject({code:"not-readable",message:expect.stringContaining("~/.ccc/config.json")});
        // One dashboard travels without the settings.
        const {file} = await call("settingsExport",{only:{kind:"dashboard",id:"work"}});
        expect(file.dashboards).toHaveLength(1);
    }
});

it("marks disabled plugin widgets unavailable without omitting them and excludes disabled plugin panels", async () => {
    const views = [
        {plugin:"acme",id:"board",title:"판",place:["panel"],enabled:true},
        {plugin:"acme",id:"tile",title:"타일",place:["widget"],enabled:true},
        {plugin:"off",id:"p",title:"꺼진 판",place:["panel"],enabled:false},
        {plugin:"off",id:"w",title:"꺼진 타일",place:["widget"],enabled:false},
    ];
    const {call} = feature({plugins:{views:() => views} as never});
    const {widgets,panels} = await call("dashboardCatalog");
    expect(Object.fromEntries(widgets.map((w: any) => [w.id,w.available]))).toMatchObject({"acme/tile":true,"off/w":false});
    expect(panels).toEqual([{id:"plugin:acme/board",title:"판"}]);
    const checked = await call("dashboardCheck",{kind:"dashboard",doc:{schemaVersion:1,id:"d",columns:12,widgets:[{id:"w1",type:"off/w",rect:[0,0,4,3]}]}});
    expect(checked.problems).toEqual([]);
});

it("refuses settingsApply with non-object general or incomplete expected instead of silently skipping", async () => {
    const {call} = feature();
    await expect(call("settingsApply",{general:{change:"bad",expected:{}},documents:[]})).rejects.toMatchObject({code:"invalid"});
    await expect(call("settingsApply",{general:{change:{defaultTool:"codex"},expected:{defaultTool:"claude"}},documents:[]})).rejects.toMatchObject({code:"invalid"});
});
