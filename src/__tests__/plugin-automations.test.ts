import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decodePackage } from "../plugin/adapters/copies.js";
import { beside, blanked, candidates, filled, findings, packaged, parsePlugin, type Offers, type Prepared } from "../plugin/domain/index.js";
import { manifest, serverWith, writePlugin } from "./helpers/plugins.js";

const folderId = "00000000-0000-4000-8000-000000000002", token = "xoxb-" + "1234567890-abcdefghijkl";
/** What a person has made with the blocks. */
const own = {
    trigger:{type:"slack/message",settings:{channel:"C0ALERTS1",from:"A00000001",contains:"ERROR"}},limit:1,profile:"work",
    steps:[{id:"look",type:"session.delegate",input:{checkout:folderId,prompt:"원인을 찾아 주세요: {{text}}"}},
        {id:"reply",type:"slack/reply",input:{channel:"{{channel}}",thread:"{{ts}}",text:"{{steps.look.answer}}"}},
        {id:"copy",type:"slack/send",input:{channel:"C0ALERTS1",text:"끝"}}],
};
const list = (from: string, title: string) => ({type:"string",title,"x-ccc-choices":from});
const offers: Offers = {
    triggers:[{id:"slack/message",settings:[{key:"channel",title:"채널",type:"text",choicesFrom:"slack/channel"},{key:"from",title:"글쓴이",type:"text",choicesFrom:"slack/author"},{key:"contains",title:"이 말이 있을 때",type:"text"}]}],
    operations:[{id:"session.delegate",input:{properties:{checkout:list("checkouts","작업 폴더"),prompt:{type:"string",title:"할 일"}}}},
        {id:"slack/send",input:{properties:{channel:list("slack/channel","채널"),text:{type:"string",title:"글"}}}},{id:"slack/reply",input:{properties:{channel:list("slack/channel","채널")}}}],
};
const shared = () => blanked(own,candidates(own,offers).filter(c => c.always));
const bytes = (files: Record<string,unknown>) => Object.entries(files).map(([path,value]) => ({path,bytes:Buffer.from(typeof value === "string" ? value : JSON.stringify(value))}));
const carried = (change: object = {}): Prepared => ({id:"alert",title:"알림 원인 찾기",...shared(),...change});
const parse = (automation: unknown, fields: object = {}, more: Record<string,unknown> = {}) =>
    parsePlugin(bytes({"plugin.json":manifest({main:undefined,provides:undefined,automations:["automations/alert.json"],needs:[{plugin:"slack"}],...fields}),"automations/alert.json":automation,...more}),"darwin");

describe("automations inside a plugin",() => {
    it("leaves out what belongs to one person, by what the fields are for, and puts the values of another one in",() => {
        const found = candidates(own,offers), {blanks,definition} = shared();
        expect(found.map(c => [c.title,c.value,c.type,c.always])).toEqual([["채널","C0ALERTS1","slack/channel",true],["글쓴이","A00000001","slack/author",true],["이 말이 있을 때","ERROR","text",false],
            ["작업 폴더",folderId,"checkouts",true],["계정","work","profiles",true]]);
        expect(blanks.map(b => [b.id,b.type,b.optional])).toEqual([["channel","slack/channel",undefined],["from","slack/author",undefined],["checkout","checkouts",undefined],["profile","profiles",true]]);
        const text = JSON.stringify(definition);
        for (const value of ["C0ALERTS1","A00000001",folderId,"work"]) expect(text).not.toContain(value);
        // Every place of the same channel, and the values that a run fills in stay.
        const mine = filled({blanks,definition},{channel:"C2",from:"U2",checkout:"f2"}) as unknown as typeof own;
        expect(mine).toEqual({...own,profile:undefined,trigger:{type:"slack/message",settings:{channel:"C2",from:"U2",contains:"ERROR"}},
            steps:[{...own.steps[0],input:{...own.steps[0].input,checkout:"f2"}},own.steps[1],{...own.steps[2],input:{channel:"C2",text:"끝"}}]});
        expect(() => filled({blanks,definition},{channel:"C2",from:" "})).toThrow("글쓴이");
        expect(beside({blanks,definition},"from",{channel:"C2"}),"what the list of authors depends on").toEqual({channel:"C2",contains:"ERROR"});
        expect(own.trigger.settings.channel,"the rule itself is as it was").toBe("C0ALERTS1");
    });
    it("fills a value in only once, whatever it says",() => {
        const definition = {trigger:{type:"manual",settings:{}},steps:[{id:"a",type:"x",input:{text:"{{blank.a}} und {{blank.b}}"}}]}, blanks = ["a","b"].map(id => ({id,title:id,type:"text"}));
        expect(JSON.stringify(filled({blanks,definition},{a:"{{blank.b}} $&",b:"B"}))).toContain("{{blank.b}} $& und B");
    });
    it("leaves out the values of settings and inputs whose names contain dots",() => {
        const dotted: Offers = {triggers:[{id:"a/t",settings:[{key:"slack.channel",title:"채널",type:"text",choicesFrom:"slack/channel"}]}],operations:[]};
        const rule = {trigger:{type:"a/t",settings:{"slack.channel":"C0ALERTS1"}},steps:[{id:"x",type:"a/s",input:{}}]};
        const {blanks,definition} = blanked(rule,candidates(rule,dotted));
        expect(definition.trigger).toEqual({type:"a/t",settings:{"slack.channel":"{{blank." + blanks[0].id + "}}"}});
    });
    it("can be described in several lines",() => {
        const description = "첫 줄\n\n둘째 줄", files = packaged({name:"alert-cause",title:"알림",description,automation:{title:"알림",description,...shared()},needs:[{plugin:"slack"}]});
        expect(parsePlugin(files,"darwin").description).toBe("첫 줄 둘째 줄");
        expect(Buffer.from(files.find(f => f.path === "README.md")!.bytes).toString()).toContain(description);
    });
    it("stops secrets, skills of the author and leftover IDs, and points to personal words",() => {
        const told = (input: object) => findings({title:"t",blanks:[],definition:{trigger:{type:"manual",settings:{}},steps:[{id:"a",type:"session.delegate",title:"일",input}]}});
        expect(told({prompt:"use " + token})).toEqual([{text:expect.stringContaining("블록 ‘일’에 토큰"),stops:true}]);
        expect(told({url:"https://hooks.slack.com/services/T0/B0/abc"})[0].stops).toBe(true);
        expect(told({skill:{skill:"mine"},prompt:""})).toEqual([{text:expect.stringContaining("/mine"),stops:true}]);
        expect(told({prompt:"in " + folderId})[0].stops).toBe(true);
        expect(told({prompt:"cd /Users/someone/shop"})).toEqual([{text:expect.stringContaining("폴더 이름"),stops:false}]);
        expect(told({prompt:"토큰이 만료되면 알려 줘. Bearer 인증을 확인해"})).toEqual([]);
    });
    it("says what is wrong with a package to its author",() => {
        expect(parse(carried())).toMatchObject({automations:[{id:"alert"}],needs:[{plugin:"slack"}]});
        const {definition,blanks} = shared();
        const wrong: [unknown,object,string][] = [
            [carried(),{needs:undefined},"needs에 적으세요: slack"],[carried({blanks:blanks.slice(1)}),{},"빈칸을 씁니다: channel"],
            [carried({blanks:[...blanks,{id:"more",title:"x",type:"text"}]}),{},"쓰지 않는 빈칸"],[carried({blanks:[{...blanks[0],type:"tokens"},...blanks.slice(1)]}),{},"모르는 type"],
            [carried({definition:{...definition,steps:[]}}),{},"자동화 문서가 아닙니다"],[carried({enabled:true}),{},"모르는 항목"],["{",{},"automations/alert.json"],
            [carried(),{automations:["automations/none.json"]},"파일이 없습니다"],[carried(),{needs:[{plugin:"slack",from:"https://me:secret@example.com/x.git"}]},"로그인 정보"],
            [carried({definition:{...definition,steps:[...definition.steps as object[],{id:"s",type:"session.delegate",input:{skill:{plugin:"test.one",skill:"none"}}}]}}),{},"스킬이 이 플러그인에 없습니다"],
        ];
        for (const [automation,fields,text] of wrong) expect(() => parse(automation,fields),text).toThrow(text);
    });
    it("is a whole plugin that CCC reads again",() => {
        const files = packaged({name:"alert-cause",title:"알림 원인",automation:{title:"알림 원인",...shared()},needs:[{plugin:"slack",from:"https://git.example.com/slack.git"}]}), read = parsePlugin(files,"darwin");
        expect(read).toMatchObject({name:"alert-cause",title:"알림 원인",main:undefined,needs:[{plugin:"slack",from:"https://git.example.com/slack.git"}],automations:[{id:"alert-cause",blanks:shared().blanks,definition:shared().definition}]});
    });
});

describe("the plugin feature",() => {
    let home: string, before: string | undefined, s: ReturnType<typeof serverWith>;
    beforeEach(() => { home = mkdtempSync(join(tmpdir(),"ccc-carried-")); before = process.env.HOME; process.env.HOME = home; s = serverWith(); });
    afterEach(async () => { await s.feature.stop?.(); process.env.HOME = before; rmSync(home,{recursive:true,force:true}); });
    const offered = async () => ((await s.call("pluginAutomations")) as unknown as {automations: (Prepared & {plugin: string; version: string; missing: object[]})[]}).automations;
    /** Not turned on yet. */
    const received = async (path: string) => { const {plugins} = await s.call("pluginConnect",{path}); return plugins.find(p => p.waiting)!; };
    const add = async (name: string, main: string, change: object, files = {}) => {
        const folder = writePlugin(join(home,name),main,{name,...change},files), plugin = await received(folder);
        return {folder,plugin};
    };
    it("offers them only while the plugin is on, says which plugin is missing, and starts nothing",async () => {
        const {plugin} = await add("alerts","",{main:undefined,provides:undefined,automations:["automations/alert.json"],needs:[{plugin:"slack",from:"https://git.example.com/slack.git"}]},{"automations/alert.json":JSON.stringify(carried())});
        expect(plugin.waiting,"what the user reads before").toMatchObject({automations:["알림 원인 찾기"],needs:[{plugin:"slack"}]});
        expect(await offered()).toEqual([]);
        await s.call("pluginApprove",{plugin:"alerts",revision:plugin.waiting!.revision,permissions:[],projects:"all"});
        expect(await offered()).toMatchObject([{plugin:"alerts",version:"1.0.0",id:"alert",missing:[{plugin:"slack",from:"https://git.example.com/slack.git",installed:false}]}]);
        expect(s.sessions.start).not.toHaveBeenCalled();
        await s.call("pluginEnable",{plugin:"alerts",enabled:false});
        expect(await offered()).toEqual([]);
    });
    it("resolves human-readable titles for installed-disabled and shipped missing plugins, and omits title for unknown plugins",async () => {
        await add("helper","",{title:"도움 플러그인",main:undefined,provides:undefined});
        const alertsFolder = writePlugin(join(home,"alerts"),"",{name:"alerts",main:undefined,provides:undefined,automations:["automations/alert.json"],
            needs:[{plugin:"helper"},{plugin:"slack"},{plugin:"unknown-missing"}]},{"automations/alert.json":JSON.stringify(carried())});
        const {plugins} = await s.call("pluginConnect",{path:alertsFolder});
        const plugin = plugins.find(p => p.id === "alerts")!;
        await s.call("pluginApprove",{plugin:"alerts",revision:plugin.waiting!.revision,permissions:[],projects:"all"});
        const [{missing}] = await offered() as unknown as {missing: {plugin: string; title?: string; installed: boolean}[]}[];
        expect(missing.find(m => m.plugin === "helper")).toMatchObject({plugin:"helper",installed:true,title:"도움 플러그인"});
        expect(missing.find(m => m.plugin === "unknown-missing")).toEqual({plugin:"unknown-missing",installed:false});
        const slack = missing.find(m => m.plugin === "slack");
        expect(slack).toMatchObject({plugin:"slack",installed:false});
        // If the shipped slack plugin exists in this repo, its manifest title is resolved.
        if (existsSync(join(process.cwd(),"plugins/slack/plugin.json"))) expect(slack?.title).toBeTruthy();
    });
    it("shows every file before it leaves, and writes it only into a new folder",async () => {
        const input = {name:"alert-cause",title:"알림 원인",automation:{title:"알림 원인",...shared()}};
        const made = await s.call("pluginShare",input) as unknown as {files: {path: string; text: string}[]; content: string; warnings: string[]};
        expect(made.files.map(f => f.path)).toEqual(["plugin.json","automations/alert-cause.json","README.md"]);
        expect(decodePackage(made.content).files.map(f => new TextDecoder().decode(f.bytes))).toEqual(made.files.map(f => f.text));
        const path = join(home,"shared");
        expect((await s.call("pluginShareFolder",{...input,path})).status).toBe(200);
        for (const f of made.files) expect(readFileSync(join(path,f.path),"utf8")).toBe(f.text);
        writeFileSync(join(path,"README.md"),"mine");
        expect(await s.call("pluginShareFolder",{...input,path})).toMatchObject({code:"folder-invalid"});
        expect(readFileSync(join(path,"README.md"),"utf8")).toBe("mine");
        const secret = {...input,path:join(home,"other"),automation:{...input.automation,description:token}}, refused = await s.call("pluginShareFolder",secret);
        expect([refused.status === 200,refused.message?.includes(token),existsSync(secret.path)]).toEqual([false,false,false]);
        expect((await received(path)).waiting).toMatchObject({automations:["알림 원인"]});
    });
});
