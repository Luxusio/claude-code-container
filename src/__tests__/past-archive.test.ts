import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { coordinator } from "../agent/adapters/server.js";
import { nativeProjects } from "../project/composition/native.js";
import { archiveInTool, type ToolArchive } from "../server/adapters/tool-archive.js";
import { laterArchives } from "../server/adapters/closed.js";
import { pastTalks } from "../server/composition/past-talks.js";
import { createSessions, type Sessions, type StartSession } from "../server/composition/sessions.js";
import type { OwnerClient } from "../terminal/adapters/owner-client.js";
import { forgetSharedTools, noteSharedTools } from "../credentials/adapters/tool-folders.js";
import { ownToolFolder } from "../home-layout.js";
import { createProfile } from "../profile.js";
import { getProjectId } from "../utils.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

// Made-up conversations in the places of the CLIs. The terminal owner, the accounts and the CLIs themselves are stand-ins.
let home: string, root: string, project: string, checkout: string, sessions: Sessions, agents: ReturnType<typeof coordinator>;
let open: {id: string; state: string; completed: boolean; refs: Record<string,unknown>; args: string[]; title: string}[], talks: Map<string,string>;
let asked: ToolArchive[], refuses: boolean, container: boolean, told: string[], reported: unknown[], unanswered: boolean, engine: {project: string; profile: string}[] | undefined, profiles: string[];
const owner = {leftovers:() => [],call:async (method: string, params: any) => {
    if (method === "settled") return new Promise(() => {});
    if (method === "list") return {sessions:open.map(s => ({mode:"pty",...s}))};
    if (method === "opened") return {owner:"owner",opened:open.some(s => s.id === params.id),session:open.find(s => s.id === params.id)};
    if (method === "complete" && unanswered) throw new Error("no answer");
    if (method === "complete") return Object.assign(open.find(s => s.id === params.id)!,{completed:params.completed});
    const session = {id:params.id,project:params.project,pid:900000 + open.length,state:"running",completed:false,requestId:params.requestId,refs:params.refs,title:params.label + " 1",args:params.command.args};
    open.push(session);
    return session;
}} as unknown as OwnerClient;
const rollout = (id: string, archived: boolean) => join(home,".codex",archived ? "archived_sessions" : "sessions/2026/12/21","rollout-2026-12-21T00-00-00-" + id + ".jsonl");
/** As the real command does it. */
function moveRollout(id: string, archived: boolean) {
    mkdirSync(join(rollout(id,archived),".."),{recursive:true});
    renameSync(rollout(id,!archived),rollout(id,archived));
}

beforeEach(() => {
    home = temporaryHome(); [open,asked,told,reported] = [[],[],[],[]]; unanswered = false; talks = new Map(); refuses = false; container = false; engine = []; profiles = ["default"];
    for (const name of ["CCC_PROFILE","CLAUDE_CONFIG_DIR","CODEX_HOME","GEMINI_CLI_HOME","XDG_DATA_HOME","OPENCODE_DB"]) vi.stubEnv(name,"");
    vi.stubEnv("HOME",home);
    root = join(home,"app"); mkdirSync(root);
    for (const name of ["claude","codex","gemini","agy","opencode"]) writeFileSync(join(home,name + (process.platform === "win32" ? ".exe" : "")),"#!/bin/sh\n",{mode:0o755});
    vi.stubEnv("PATH",home);
    const projects = nativeProjects(), found = projects.open(root);
    project = found.project.id; checkout = found.checkout.id;
    agents = coordinator(() => () => {},20000);
    const hosted = {coordinator:agents,port:1,watch:vi.fn()}, report = (error: unknown) => { if (!unanswered) throw error; reported.push(error); };
    const accounts = {conversationsOf:(ids: string[]) => new Map(ids.flatMap(id => talks.has(id) ? [[id,talks.get(id)!] as const] : [])),
        conversation:(session: string, id: string) => talks.set(session,id),assign:async () => undefined};
    const find = (_root: string, cwd: string) => { if (!container) throw new Error("none runs"); return {invocation:{} as never,containerId:"a".repeat(64),cwd}; };
    const archive = async (request: ToolArchive) => {
        asked.push(request);
        if (refuses) throw new Error("no");
        if (request.runtime === "codex" && !request.container) moveRollout(request.id,request.archived);
        return true;
    };
    sessions = createSessions({projects,owner,entry:"/ccc.js",hosted:() => hosted,host:async () => hosted,accounts:() => accounts as never,archived:(_project,session) => told.push(session),
        past:pastTalks({projects,profiles:() => profiles,report,container:find,archive,earlier:async () => engine}),report,container:find,later:laterArchives()});
});
afterEach(() => { agents.shutdown(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

const inContainer = () => "/project/" + getProjectId(root);
function write(path: string, text: string, at = 1) {
    mkdirSync(join(path,".."),{recursive:true});
    writeFileSync(path,text);
    utimesSync(path,at,at);
}
const jsonLines = (lines: object[]) => lines.map(l => JSON.stringify(l)).join("\n") + "\n";
function codex({cwd = root,folder = ""} = {}) {
    const id = randomUUID(), path = folder ? join(folder,"sessions/2026/12/21/rollout-2026-12-21T00-00-00-" + id + ".jsonl") : rollout(id,false);
    write(path,jsonLines([{type:"session_meta",payload:{id,cwd,source:"cli"}},{type:"response_item",payload:{type:"message",role:"user",content:[{type:"input_text",text:"일"}]}}]));
    return id;
}
const claudeFile = (id: string) => join(home,".claude/projects/app",id + ".jsonl");
const said = (at: string, content: unknown = "일", more = {}) => ({type:"user",timestamp:at,cwd:root,message:{role:"user",content},...more});
function claude(...lines: object[]) {
    const id = randomUUID();
    write(claudeFile(id),jsonLines([said("2026-12-01T00:00:00.000Z"),...lines]),Date.parse("2026-12-20T00:00:00Z") / 1000);
    return id;
}
const markClaude = (id: string, at: string) => write(join(home,".claude/projects/app",id,"archived.json"),JSON.stringify({archived:true,at}),Date.parse(at) / 1000);
const list = async () => (await sessions.past(project)).talks;
const states = async () => Object.fromEntries((await list()).map(t => [t.id,t.archived === true]));
const local = (runtime: "claude" | "codex" | "gemini" | "antigravity" | "opencode") => ({runtime,environment:"local" as const,profile:"default"});
const start = (extra: Partial<StartSession>) => sessions.start({project,checkout,environment:"local",runtime:"codex",origin:"user",client:randomUUID(),requestId:randomUUID(),cols:80,rows:24,...extra});

it("archives with the command of Codex, and brings back what the user archived in Codex itself", async () => {
    const id = codex(), other = codex();
    expect(await sessions.archiveTalk(local("codex"),id,true)).toEqual({inTool:true});
    expect(asked).toEqual([expect.objectContaining({runtime:"codex",id,archived:true,env:{CODEX_HOME:join(home,".codex")}})]);
    moveRollout(other,true);
    expect(await states()).toEqual({[id]:true,[other]:true});
    await sessions.archiveTalk(local("codex"),other,false);
    expect(existsSync(rollout(other,false))).toBe(true);
    // Restored in Codex itself.
    moveRollout(id,false);
    expect(await states()).toEqual({[id]:false,[other]:false});
});

it("does one wish after the other, and the last one counts", async () => {
    const id = codex(), done = [true,false,true].map(wanted => sessions.archiveTalk(local("codex"),id,wanted));
    expect(await Promise.all(done)).toEqual([{inTool:true},{inTool:true},{inTool:true}]);
    expect([asked.map(a => a.archived),await states()]).toEqual([[true,false,true],{[id]:true}]);
});

it("changes nothing if the CLI refuses, and says so", async () => {
    const id = codex();
    refuses = true;
    await expect(sessions.archiveTalk(local("codex"),id,true)).rejects.toMatchObject({code:"archive-refused"});
    expect(await states()).toEqual({[id]:false});
    await expect(sessions.archiveTalk(local("codex"),randomUUID(),true)).rejects.toMatchObject({code:"conversation-gone"});
});

it("hides a conversation of Claude only here, until the user goes on with it", async () => {
    const id = claude(), before = readFileSync(claudeFile(id),"utf8");
    expect(await sessions.archiveTalk(local("claude"),id,true)).toEqual({inTool:false});
    expect([asked,await states()]).toEqual([[],{[id]:true}]);
    expect([readFileSync(claudeFile(id),"utf8") === before,existsSync(join(claudeFile(id),"../" + id))]).toEqual([true,false]);
    await sessions.archiveTalk(local("claude"),id,false);
    expect(await states()).toEqual({[id]:false});
    await sessions.archiveTalk(local("claude"),id,true);
    utimesSync(claudeFile(id),Date.now() / 1000 + 60,Date.now() / 1000 + 60);
    expect(await states()).toEqual({[id]:false});
});

it("follows the mark of Claude, which does not count after a later prompt", async () => {
    const late = "2026-12-15T00:00:00.000Z", at = "2026-12-10T00:00:00.000Z";
    const quiet = claude(), answered = claude({type:"assistant",timestamp:late},said(late,[{type:"tool_result",content:"x"}],{toolUseResult:{}})), again = claude(said(late,"또"));
    for (const id of [quiet,answered,again]) markClaude(id,at);
    expect(await states()).toEqual({[quiet]:true,[answered]:true,[again]:false});
    // CCC cannot take the mark away, but the user wants to see it here.
    await sessions.archiveTalk(local("claude"),quiet,false);
    expect((await states())[quiet]).toBe(false);
    markClaude(quiet,new Date(Date.now() + 60000).toISOString());
    expect((await states())[quiet]).toBe(true);
});

it("asks Codex inside of the container that runs for the folder, and without one hides it only here", async () => {
    const id = codex({cwd:inContainer(),folder:join(home,".ccc/profiles/default/codex")}), place = {runtime:"codex" as const,environment:"docker" as const,profile:"default"};
    expect(await sessions.archiveTalk(place,id,true)).toEqual({inTool:false});
    expect([asked,await states()]).toEqual([[],{[id]:true}]);
    await sessions.archiveTalk(place,id,false);
    container = true;
    await sessions.archiveTalk(place,id,true);
    expect(asked).toEqual([expect.objectContaining({id,archived:true,container:expect.objectContaining({cwd:root})})]);
});

it("keeps an ended session and its conversation alike, whichever side the user changed", async () => {
    const id = codex(), session = await start({conversation:id}), shown = open[0];
    // It is still in use.
    expect(await sessions.archiveOf(project,session.id,true)).toBeUndefined();
    shown.state = "exited";
    shown.completed = true;
    expect(await sessions.archiveOf(project,session.id,true)).toEqual({inTool:true});
    expect(existsSync(rollout(id,true))).toBe(true);
    moveRollout(id,false);
    await list();
    expect([shown.completed,told]).toEqual([false,[session.id]]);
    moveRollout(id,true);
    await sessions.pastFolders();
    expect([shown.completed,told]).toEqual([true,[session.id,session.id]]);
    // Nothing is new any more.
    await list();
    expect(told).toHaveLength(2);
});

it("tells the sessions later if it could not tell them now", async () => {
    const id = codex();
    await start({conversation:id});
    open[0].state = "exited";
    moveRollout(id,true);
    unanswered = true;
    await list();
    expect([open[0].completed,reported.length]).toEqual([false,1]);
    unanswered = false;
    await list();
    expect(open[0].completed).toBe(true);
});

it("does not archive a session again that the user took back although its CLI refused", async () => {
    const id = codex(), session = await start({conversation:id});
    Object.assign(open[0],{state:"exited",completed:true});
    await sessions.archiveOf(project,session.id,true);
    refuses = true;
    open[0].completed = false;
    await expect(sessions.archiveOf(project,session.id,false)).rejects.toMatchObject({code:"archive-refused"});
    await list();
    expect(open[0].completed).toBe(false);
});

it("lets an old look change nothing that the user has decided meanwhile", async () => {
    const id = codex(), session = await start({conversation:id});
    open[0].state = "exited";
    moveRollout(id,true);
    const looking = list(), decided = sessions.decide(session.id);
    await looking;
    expect(open[0].completed).toBe(false);
    decided();
    await list();
    expect(open[0].completed).toBe(true);
});

it("archives in its CLI what the user archived while it ran, also after a restart of the server", async () => {
    const id = codex(), session = await start({conversation:id});
    open[0].completed = true;
    expect(await sessions.archiveOf(project,session.id,true)).toBeUndefined();
    await sessions.archiveLeft();
    expect(asked).toEqual([]);
    open[0].state = "exited";
    await sessions.archiveLeft();
    expect([existsSync(rollout(id,true)),laterArchives().all()]).toEqual([true,{}]);
});

it("leaves sessions alone that were archived before CCC told the CLIs", async () => {
    const id = codex();
    await start({conversation:id});
    Object.assign(open[0],{state:"exited",completed:true});
    await list();
    expect([open[0].completed,asked]).toEqual([true,[]]);
});

it("brings an archived conversation back before a session goes on with it", async () => {
    const id = codex();
    await sessions.archiveTalk(local("codex"),id,true);
    await start({conversation:id});
    expect([existsSync(rollout(id,false)),open[0].args.slice(-2)]).toEqual([true,["resume",id]]);
});

const gemini = (id: string, folder: string, lines: object[], ending = "jsonl") =>
    write(join(folder,"chats/session-2026-12-21T00-00-" + id.slice(0,8) + "." + ending),ending === "json" ? JSON.stringify(lines[0],null,2) : jsonLines(lines));
it("finds what Gemini kept, of both forms and also from a container, and opens exactly that one", async () => {
    const [a,b,c,sub] = [randomUUID(),randomUUID(),randomUUID(),randomUUID()], tmp = join(home,".gemini/tmp");
    const prompt = (text: string) => ({id:"1",type:"user",content:[{text}]});
    gemini(a,join(tmp,"app"),[{sessionId:a,kind:"main"},prompt("<session_context>x"),prompt("첫 일\n더")]);
    gemini(b,join(tmp,"app"),[{sessionId:b,messages:[{type:"user",content:"옛 일"}]}],"json");
    gemini(sub,join(tmp,"app"),[{sessionId:sub,kind:"subagent"},prompt("도우미")]);
    write(join(tmp,"app/.project_root"),root);
    gemini(c,join(tmp,"in"),[{sessionId:c},prompt("컨테이너 일")]);
    write(join(tmp,"in/.project_root"),inContainer());
    const found = await list();
    expect(new Map(found.map(t => [t.id,[t.title,t.environment]]))).toEqual(new Map([[a,["첫 일","local"]],[b,["옛 일","local"]],[c,["컨테이너 일","docker"]]]));
    await start({runtime:"gemini",conversation:a});
    expect([open[0].args,open[0].title,open[0].refs.runtime]).toEqual([["--resume",a],"첫 일 · Gemini 1","gemini"]);
    expect((await list()).map(t => t.id)).not.toContain(a);
    await expect(start({runtime:"gemini",conversation:a})).rejects.toMatchObject({code:"conversation-open"});
    await expect(start({runtime:"gemini"})).rejects.toMatchObject({code:"unsupported"});
    container = true;
    await start({runtime:"gemini",environment:"docker",conversation:c});
    expect(open[1].args.slice(-4)).toEqual(["/ccc.js","gemini","--resume",c]);
});

function summaries(folder: string, rows: [id: string, title: string, uri: string, parent?: string][]) {
    mkdirSync(folder,{recursive:true});
    const db = new DatabaseSync(join(folder,"conversation_summaries.db"));
    db.exec("create table conversation_summaries (conversation_id text, title text, preview text, step_count integer, last_modified_time datetime, workspace_uris text, parent_conversation_id text)");
    for (const [id,title,uri,parent = ""] of rows) db.prepare("insert into conversation_summaries values (?,?,?,3,'2026-12-13 13:49:10.6794981+00:00',?,?)").run(id,title,"미리 보기",uri && JSON.stringify([uri]),parent);
    db.close();
}
it("finds what Antigravity kept in the containers of a profile, each conversation once", async () => {
    const [here,both,inside,wrong] = Array.from({length:4},() => randomUUID()), local = pathToFileURL(root).href, docker = "file://" + inContainer();
    summaries(join(home,".gemini/antigravity-cli"),[[here,"이 PC의 일",local],[both,"옛 이름",docker]]);
    summaries(join(home,".ccc/tools/default/home/.gemini/antigravity-cli"),[[here,"옛 이름",local],[both,"새 이름",docker],[inside,"컨테이너 일",docker],[wrong,"이 PC의 일인 척",local]]);
    expect(new Map((await list()).map(t => [t.id,[t.title,t.environment]]))).toEqual(new Map([[here,["이 PC의 일","local"]],[both,["새 이름","docker"]],[inside,["컨테이너 일","docker"]]]));
});
it("finds what Gemini and OpenCode kept in the containers of a profile, and of a copy the one that went on", async () => {
    const own = join(home,".ccc/tools/default/home"), [both,inside] = [randomUUID(),randomUUID()], prompt = (text: string) => ({id:"1",type:"user",content:[{text}]});
    for (const [folder,id,title,day] of [[join(home,".gemini"),both,"옛 일",1],[join(own,".gemini"),both,"이어 간 일",2],[join(own,".gemini"),inside,"컨테이너 일",1]] as const) {
        const at = join(folder,"tmp",id);
        gemini(id,at,[{sessionId:id},prompt(title)]);
        utimesSync(join(at,"chats/session-2026-12-21T00-00-" + id.slice(0,8) + ".jsonl"),day * 86400,day * 86400);
        write(join(at,".project_root"),inContainer());
    }
    mkdirSync(join(own,".local/share/opencode"),{recursive:true});
    const db = new DatabaseSync(join(own,".local/share/opencode/opencode.db"));
    db.exec("create table session (id text, parent_id text, directory text, title text, time_updated integer, time_archived integer)");
    db.prepare("insert into session values ('ses_in',null,?,'안에서 한 일',1,null)").run(inContainer());
    db.close();
    expect(new Map((await list()).map(t => [t.id,[t.title,t.environment]]))).toEqual(new Map([[both,["이어 간 일","docker"]],[inside,["컨테이너 일","docker"]],["ses_in",["안에서 한 일","docker"]]]));
});
it("finds what Antigravity kept, and leaves those of its app to the app", async () => {
    const [cli,app,put,helper,nowhere] = Array.from({length:5},() => randomUUID()), here = pathToFileURL(root).href, folder = join(home,".gemini/antigravity");
    summaries(join(home,".gemini/antigravity-cli"),[[cli,"명령줄 일",here]]);
    summaries(folder,[[app,"앱 일",here],[put,"",here],[helper,"도우미",here,app],[nowhere,"폴더 없음",""]]);
    write(join(folder,"annotations",app + ".pbtxt"),'title:"archived:true" pinned:true');
    write(join(folder,"annotations",put + ".pbtxt"),'title:"x"  archived:true  archival_status_timestamp:{seconds:1790000000 nanos:1}');
    expect(new Map((await list()).map(t => [t.id,[t.title,t.app === true,t.archived === true,t.at]]))).toEqual(new Map([
        [cli,["명령줄 일",false,false,Date.parse("2026-12-13T13:49:10.679Z")]],[app,["앱 일",true,false,expect.any(Number)]],[put,["미리 보기",true,true,expect.any(Number)]]]));
    await expect(start({runtime:"antigravity",conversation:app})).rejects.toMatchObject({code:"unsupported"});
    await start({runtime:"antigravity",conversation:cli});
    expect(open[0].args.slice(-2)).toEqual(["--conversation",cli]);
});

it("finds what OpenCode kept, and archives only with a version that has a way", async () => {
    const folder = join(home,".local/share/opencode"), columns = "id text, parent_id text, directory text, title text, time_updated integer, time_archived integer";
    mkdirSync(folder,{recursive:true});
    const db = new DatabaseSync(join(folder,"opencode.db"));
    for (const [table,rows] of Object.entries({session:[["ses_old",null,root,"옛 일",1,null],["ses_moved",null,root,"옮기기 전",1,null]],
        session_v2:[["ses_moved",null,root,"옮긴 일",5,null],["ses_put",null,root,"보관한 일",4,9],["ses_new",null,root,"New session - 2026-12-21",3,null],["ses_child","ses_new",root,"도우미",2,null]]})) {
        db.exec(`create table ${table} (${columns})`);
        for (const row of rows) db.prepare(`insert into ${table} values (?,?,?,?,?,?)`).run(...row);
    }
    db.close();
    expect((await list()).map(t => [t.id,t.title,t.archived])).toEqual([["ses_moved","옮긴 일",undefined],["ses_new",undefined,undefined],["ses_old","옛 일",undefined],["ses_put","보관한 일",true]]);
    expect(await sessions.archiveTalk(local("opencode"),"ses_old",true)).toEqual({inTool:false});
    expect(await sessions.archiveTalk(local("opencode"),"ses_put",false)).toEqual({inTool:true});
    expect(asked).toEqual([expect.objectContaining({runtime:"opencode",id:"ses_put",archived:false})]);
    await start({runtime:"opencode",conversation:"ses_moved"});
    expect(open[0].args).toEqual(["--session","ses_moved"]);
});

it("lists what OpenCode in a container kept on this computer before, but neither opens it nor asks the CLI about it", async () => {
    const cwd = "/project/" + getProjectId(root), put = (folder: string, id: string) => {
        mkdirSync(folder,{recursive:true});
        const db = new DatabaseSync(join(folder,"opencode.db"));
        db.exec("create table session_v2 (id text,parent_id text,directory text,title text,time_updated integer,time_archived integer)");
        db.prepare("insert into session_v2 values (?,null,?,'일',1,null)").run(id,cwd);
        db.close();
    };
    put(join(home,".local/share/opencode"),"ses_before"); put(ownToolFolder(".local/share/opencode"),"ses_now");
    container = true;
    expect((await list()).map(t => [t.id,t.unopenable]).sort()).toEqual([["ses_before",true],["ses_now",undefined]]);
    await expect(start({runtime:"opencode",environment:"docker",profile:"default",conversation:"ses_before"})).rejects.toMatchObject({code:"unsupported"});
    expect(await sessions.archiveTalk({runtime:"opencode",environment:"docker",profile:"default"},"ses_before",true)).toEqual({inTool:false});
    expect([open,asked]).toEqual([[],[]]);
    // The container of an earlier version is still in use.
    noteSharedTools(getProjectId(root));
    expect((await list()).map(t => [t.id,t.unopenable]).sort()).toEqual([["ses_before",undefined],["ses_now",undefined]]);
    await start({runtime:"opencode",environment:"docker",profile:"default",conversation:"ses_before"});
    expect(open[0].args.slice(-2)).toEqual(["--session","ses_before"]);
});

it("calls no conversation of OpenCode lost until the engine has said which containers are left", async () => {
    const folder = join(home,".local/share/opencode");
    mkdirSync(folder,{recursive:true});
    const db = new DatabaseSync(join(folder,"opencode.db"));
    db.exec("create table session (id text,parent_id text,directory text,title text,time_updated integer,time_archived integer)");
    db.prepare("insert into session values ('ses_a',null,?,'일',1,null)").run(inContainer()); db.close();
    const past = (found: typeof engine) => pastTalks({projects:nativeProjects(),profiles:() => profiles,earlier:async () => found});
    const lost = async (found: typeof engine) => { const talks = past(found); await new Promise(setImmediate); return (await talks.everywhere()).kept.map(k => k.talk.unopenable); };
    expect(await lost(undefined)).toEqual([undefined]);
    expect(await lost([{project:getProjectId(root),profile:"default"}])).toEqual([undefined]);
    expect(await lost([])).toEqual([true]);
});
it("keeps a conversation that was copied to several profiles with the one whose container held it", async () => {
    createProfile("work"); profiles = ["default","work"];
    const id = randomUUID(), profileOf = async () => (await list()).map(t => t.profile);
    for (const folder of [join(home,".gemini"),...profiles.map(p => ownToolFolder(".gemini",p))]) {
        const at = join(folder,"tmp",id);
        gemini(id,at,[{sessionId:id},{id:"1",type:"user",content:[{text:"일"}]}]);
        utimesSync(join(at,"chats/session-2026-12-21T00-00-" + id.slice(0,8) + ".jsonl"),5,5);
        write(join(at,".project_root"),inContainer());
    }
    expect(await profileOf()).toEqual(["default"]);
    noteSharedTools(getProjectId(root),"work");
    expect(await profileOf()).toEqual(["work"]);
    forgetSharedTools(getProjectId(root),"work");
    expect(await profileOf()).toEqual(["work"]);
});

it("runs the command of the CLI itself", async () => {
    const bin = join(home,"bin"), out = join(home,"out.json"), script = "require('fs').writeFileSync(process.env.OUT,JSON.stringify(process.argv.slice(2)));process.exit(process.argv.includes('bad') ? 1 : 0)";
    mkdirSync(bin);
    for (const name of ["codex","opencode"]) {
        write(join(bin,name + ".js"),script);
        if (process.platform === "win32") write(join(bin,name + ".cmd"),`@"node" "%~dp0\\${name}.js" %*\r\n`);
        else { write(join(bin,name),`#!${process.execPath}\n${script}`); (await import("node:fs")).chmodSync(join(bin,name),0o755); }
    }
    vi.stubEnv("PATH",bin + delimiter + "/usr/bin");
    vi.stubEnv("OUT",out);
    const request = {runtime:"codex",id:"abc",archived:true,cwd:home}, words = () => JSON.parse(readFileSync(out,"utf8")) as string[];
    expect([await archiveInTool(request),words()]).toEqual([true,["archive","abc"]]);
    await archiveInTool({...request,archived:false});
    expect(words()).toEqual(["unarchive","abc"]);
    await archiveInTool({...request,runtime:"opencode",id:"ses_1"});
    expect(words()).toEqual(["api","PATCH","/api/session/ses_1","-d",'{"archived":true}']);
    await expect(archiveInTool({...request,id:"bad"})).rejects.toThrow();
    expect(await archiveInTool({...request,runtime:"claude"})).toBe(false);
    rmSync(bin,{recursive:true});
    expect(await archiveInTool(request)).toBe(false);
    expect(statSync(out).isFile()).toBe(true);
});

it("syncs archive state per (runtime, environment, profile, id) when the same conversation id exists locally and in a container", async () => {
    const id = codex();
    // Place an unarchived copy with the same conversation ID in docker/default.
    const dockerRollout = join(home,".ccc/profiles/default/codex/sessions/2026/12/21/rollout-2026-12-21T00-00-00-" + id + ".jsonl");
    write(dockerRollout,jsonLines([{type:"session_meta",payload:{id,cwd:inContainer(),source:"cli"}},{type:"response_item",payload:{type:"message",role:"user",content:[{type:"input_text",text:"도커"}]}}]));
    await start({conversation:id});
    open[0].state = "exited";
    moveRollout(id,true);
    await list();
    expect(open[0].completed).toBe(true);
});
