import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { zstdCompressSync } from "node:zlib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { firstName, quoted } from "../agent/adapters/past-files.js";
import { isStartOf, windowsTicks } from "../agent/adapters/past-open.js";
import { coordinator } from "../agent/adapters/server.js";
import { _setRuntimeInfoForTest } from "../container-runtime.js";
import { locksDir } from "../home-layout.js";
import { createProfile } from "../profile.js";
import { nativeProjects } from "../project/composition/native.js";
import { runningCommands } from "../server/adapters/other-terminals.js";
import { pastTalks } from "../server/composition/past-talks.js";
import { createSessions, type Sessions, type StartSession } from "../server/composition/sessions.js";
import { encodeSessionClaim, sessionClaimName, sessionClaimPrefix } from "../session/domain/session-claims.js";
import type { OwnerClient } from "../terminal/adapters/owner-client.js";
import { getProjectId } from "../utils.js";
import { readStableProcessStart } from "@ccc/device-lab/device-lab-process-identity.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

// Real files in the places of both CLIs, real claims and real processes. The terminal owner and the accounts are stand-ins.
let home: string, root: string, project: string, checkout: string, sessions: Sessions, agents: ReturnType<typeof coordinator>;
let open: {id: string; pid: number; state: string; refs: object; project: string; args: string[]; title: string}[], talks: Map<string,string>, name: string | undefined;
const owner = {leftovers:() => [],call:async (method: string, params: any) => {
    if (method === "settled") return new Promise(() => {});
    if (method === "list") return {sessions:open.map(s => ({mode:"pty",...s}))};
    if (method === "opened") return {owner:"owner",opened:open.some(s => s.id === params.id),session:open.find(s => s.id === params.id)};
    const session = {id:params.id,project:params.project,pid:900000 + open.length,state:"running",requestId:params.requestId,refs:params.refs,title:params.label + " 1",args:params.command.args};
    open.push(session);
    return session;
}} as unknown as OwnerClient;

beforeEach(() => {
    home = temporaryHome(); open = []; talks = new Map(); name = undefined;
    for (const name of ["CCC_PROFILE","CLAUDE_CONFIG_DIR","CODEX_HOME"]) vi.stubEnv(name,"");
    vi.stubEnv("HOME",home);
    root = join(home,"my.app"); mkdirSync(root); createProfile("work");
    for (const name of ["claude","codex"]) writeFileSync(join(home,name),"#!/bin/sh\n",{mode:0o755});
    vi.stubEnv("PATH",home);
    // No container program is in that folder, and this computer may have none.
    _setRuntimeInfoForTest({runtime:"docker"});
    const projects = nativeProjects(), found = projects.open(root);
    project = found.project.id; checkout = found.checkout.id;
    agents = coordinator(() => () => {},20000);
    const hosted = {coordinator:agents,port:1,watch:vi.fn()}, report = (error: unknown) => { throw error; };
    const accounts = {conversationsOf:(ids: string[]) => new Map(ids.flatMap(id => talks.has(id) ? [[id,talks.get(id)!] as const] : [])),
        conversation:(session: string, id: string) => talks.set(session,id),assign:async () => undefined};
    sessions = createSessions({projects,owner,entry:"/ccc.js",hosted:() => hosted,host:async () => hosted,accounts:() => accounts as never,nameOf:() => name,
        past:pastTalks({projects,profiles:() => ["default","work"],report}),elsewhere:runningCommands(),report,
        container:(_root,cwd) => ({invocation:{} as never,containerId:"a".repeat(64),cwd})});
});
afterEach(() => { agents.shutdown(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

const inContainer = () => "/project/" + getProjectId(root);
function write(path: string, lines: object[], at: number) {
    mkdirSync(join(path,".."),{recursive:true});
    writeFileSync(path,lines.map(l => JSON.stringify(l)).join("\n") + "\n");
    utimesSync(path,at,at);
}
/** As Claude writes it: what it adds itself comes before the prompt. */
function claude(at: number, prompt: string, {folder = join(home,".claude"),cwd = root,entrypoint = "cli",more = [] as object[]} = {}) {
    const id = randomUUID(), rest = {sessionId:id,cwd,entrypoint,isSidechain:false};
    write(join(folder,"projects",cwd.replace(/[^A-Za-z0-9]/g,"-"),id + ".jsonl"),[{type:"last-prompt",sessionId:id},
        {type:"user",isMeta:true,message:{role:"user",content:"meta words"},...rest},
        {type:"user",message:{role:"user",content:"<command-name>/clear</command-name>"},...rest},
        {type:"user",message:{role:"user",content:[{type:"text",text:prompt}]},...rest},...more],at);
    return id;
}
function codex(at: number, prompt: string, {folder = join(home,".codex"),cwd = root,meta = {}} = {}) {
    const id = randomUUID();
    write(join(folder,"sessions/2026/12/2" + at % 10,"rollout-2026-12-21T00-00-00-" + id + ".jsonl"),[
        // Its instructions stand in the first line.
        {type:"session_meta",payload:{id,cwd,source:"cli",originator:"codex_cli_rs",base_instructions:{text:"가".repeat(90000)},...meta}},
        {type:"response_item",payload:{type:"message",role:"user",content:[{type:"input_text",text:"<environment_context>x"}]}},
        {type:"response_item",payload:{type:"message",role:"user",content:[{type:"input_text",text:prompt}]}}],at);
    return id;
}
const folders = () => sessions.pastFolders();
const list = async () => (await sessions.past(project)).talks;
const start = (extra: Partial<StartSession>) => sessions.start({project,checkout,environment:"local",runtime:"claude",origin:"user",client:randomUUID(),requestId:randomUUID(),cols:80,rows:24,...extra});

it("finds what Claude and Codex kept for a folder, on this computer and in every profile, the newest first", async () => {
    const profile = (name: string, tool: string) => join(home,".ccc/profiles",name,tool);
    const a = claude(1,"결제 오류 고쳐 줘\n자세한 내용"), b = codex(2,"테스트 추가"), c = claude(3,"문서 정리",{folder:profile("work","claude"),cwd:inContainer()});
    const d = codex(4,"배포 확인",{folder:profile("default","codex"),cwd:inContainer()});
    // Of another folder whose name Claude writes the same way, of a program, and of agents inside of Codex.
    claude(5,"다른 폴더",{cwd:join(home,"my-app")}); claude(6,"job",{entrypoint:"sdk-cli"}); codex(7,"sub",{meta:{parent_thread_id:randomUUID()}});
    codex(8,"job",{meta:{originator:"codex_exec"}}); codex(9,"other",{cwd:home});
    const at = {checkout};
    expect(await list()).toEqual([
        {id:d,at:4000,title:"배포 확인",runtime:"codex",environment:"docker",profile:"default",...at},
        {id:c,at:3000,title:"문서 정리",runtime:"claude",environment:"docker",profile:"work",...at},
        {id:b,at:2000,title:"테스트 추가",runtime:"codex",environment:"local",profile:"default",...at},
        {id:a,at:1000,title:"결제 오류 고쳐 줘",runtime:"claude",environment:"local",profile:"default",...at},
    ]);
});

it("does not list the conversation of a run of Antigravity before the run has named it", async () => {
    const folder = join(home,".gemini/antigravity-cli"); mkdirSync(folder,{recursive:true});
    const db = new DatabaseSync(join(folder,"conversation_summaries.db"));
    db.exec("create table conversation_summaries (conversation_id text, title text, preview text, last_modified_time text, workspace_uris text, parent_conversation_id text, step_count integer)");
    const add = (id: string, preview = "") => { db.prepare("insert into conversation_summaries values (?,?,?,'2026-12-29 01:02:03',?,'',2)").run(id,id,preview,JSON.stringify([pathToFileURL(root).href])); };
    const shown = async () => (await folders()).folders.flatMap(f => f.talks.map(t => t.id)).sort();
    add("earlier-one");
    expect(await shown()).toEqual(["earlier-one"]);
    const run = {id:"s1",pid:process.pid,project,mode:"pipe",state:"running",refs:{runtime:"antigravity",environment:"local",profile:"default",origin:"agent",checkouts:[checkout]},title:"질문",args:[]};
    open.push(run); add("of-the-run");
    expect(await shown()).toEqual(["earlier-one"]);
    // It has ended and told its own. What the user began meanwhile is there now.
    open = [{...run,state:"exited"}]; talks.set("s1","of-the-run"); add("of-the-user"); add("asked","Delegated task:\n무엇이 좋을까?");
    expect(await shown()).toEqual(["earlier-one","of-the-user"]);
    db.close();
});

it.each(["renamed","copied to another disk"])("keeps the conversations of a folder that was %s and connected again", async how => {
    const inside = inContainer(), a = claude(1,"안내 고치기"), b = codex(2,"컨테이너의 일",{folder:join(home,".ccc/profiles/work/codex"),cwd:inside}), c = claude(3,"안쪽 폴더의 일",{cwd:join(root,"docs")});
    mkdirSync(join(root,"docs"));
    const now = join(home,"moved"), projects = nativeProjects();
    if (how === "renamed") renameSync(root,now); else { cpSync(root,now,{recursive:true}); rmSync(root,{recursive:true}); }
    expect(await list()).toEqual([]);
    projects.relink(project,checkout,now);
    expect((await list()).map(t => t.id)).toEqual([b,a]);
    const shown = (await folders()).folders;
    expect(shown.map(f => [f.path,f.talks.map(t => t.id)]).toSorted()).toEqual([[now,[b,a]],[join(now,"docs"),[c]]].toSorted());
    // Another folder at the place from before has its own.
    mkdirSync(root); projects.open(root);
    expect((await list()).map(t => t.id)).toEqual([]);
});

it("leaves out what a container linked from elsewhere, and says that something is missing", async () => {
    const folder = join(home,".ccc/profiles/work/claude"), elsewhere = join(home,"elsewhere"), cwd = inContainer();
    const a = claude(1,"안에 있는 일",{folder,cwd});
    claude(2,"밖에 있는 일",{folder:elsewhere,cwd});
    expect(await sessions.past(project)).toMatchObject({incomplete:false,talks:[{id:a}]});
    symlinkSync(join(elsewhere,"projects",cwd.replace(/[^A-Za-z0-9]/g,"-")),join(folder,"projects/linked"),"junction");
    const {talks,incomplete} = await sessions.past(project);
    expect([talks.map(t => t.id),incomplete]).toEqual([[a],true]);
});

it("says that a folder has earlier conversations than those it lists", async () => {
    for (let n = 1; n <= 200; n++) claude(n,"일 " + n);
    const own = async () => (await sessions.pastFolders()).folders.find(f => f.path === root)!;
    expect(await own()).not.toHaveProperty("older"); claude(201,"하나 더");
    const {older,talks} = await own(); expect([older,talks.length]).toEqual([true,200]);
},30000);

it("prefers the name that the CLI gives, and shows none that could hold a secret", async () => {
    const named = claude(1,"첫 줄",{more:[{type:"ai-title",aiTitle:"자동 이름"},{type:"custom-title",customTitle:"내 이름"},{type:"ai-title",aiTitle:"더 새로운 자동 이름"}]});
    const secret = claude(2,"password: hunter2!"), thread = codex(3,"첫 줄");
    writeFileSync(join(home,".codex/session_index.jsonl"),[["예전",thread],["새 이름",thread]].map(([thread_name,id]) => JSON.stringify({id,thread_name})).join("\n") + "\n{cut");
    expect((await list()).map(t => [t.id,t.title])).toEqual([[thread,"새 이름"],[secret,undefined],[named,"내 이름"]]);
});

it("reads what Codex has compressed, and takes a conversation in several files as one", async () => {
    const packed = codex(1,"오래된 대화"), long = codex(2,"긴 대화"), day = (n: number) => join(home,".codex/sessions/2026/12/2" + n);
    const file = (n: number, id: string) => join(day(n),"rollout-2026-12-21T00-00-00-" + id + ".jsonl");
    writeFileSync(file(1,packed) + ".zst",zstdCompressSync(readFileSync(file(1,packed))));
    utimesSync(file(1,packed) + ".zst",1,1);
    rmSync(file(1,packed));
    // It names the conversation, but does not begin like one.
    write(join(day(5),"rollout-2026-12-25T00-00-00-" + long + "_" + randomUUID() + ".jsonl"),[{type:"response_item",payload:{type:"message"}}],9);
    expect((await list()).map(t => [t.id,t.title,t.at])).toEqual([[long,"긴 대화",9000],[packed,"오래된 대화",1000]]);
});

it("finds a conversation of the user behind thousands of files of agents, and none that nobody wrote to", async () => {
    const id = codex(1,"내 대화"), empty = randomUUID(), folder = join(home,".codex/sessions/2026/12/29");
    for (let n = 0; n < 2100; n++) codex(9,"sub",{meta:{parent_thread_id:randomUUID(),base_instructions:undefined}});
    const path = join(folder,"rollout-2026-12-29T00-00-00-" + empty + ".jsonl"), begun = {type:"session_meta",payload:{id:empty,cwd:root,source:"vscode"}};
    write(path,[begun],9);
    expect((await list()).map(t => t.id)).toEqual([id]);
    write(path,[begun,{type:"response_item",payload:{type:"message",role:"user",content:[{type:"input_text",text:"첫 글"}]}}],9);
    expect((await list()).map(t => t.title)).toEqual(["첫 글","내 대화"]);
},60_000);

it("lists all by folder, also from a container, and says which folders are projects", async () => {
    const other = join(home,"other"); mkdirSync(other);
    const inside = (path: string) => "/project/" + getProjectId(path), profile = join(home,".ccc/profiles/work/codex");
    claude(1,"여기 것"); claude(9,"없는 폴더",{cwd:join(home,"gone")});
    const a = claude(2,"다른 폴더 일",{cwd:other}), b = codex(3,"컨테이너 일",{folder:profile,cwd:inside(other)});
    codex(4,"모르는 폴더",{folder:profile,cwd:"/project/unknown-0123456789ab"}); codex(5,"등록한 폴더",{folder:profile,cwd:inside(root)});
    const found = await folders(), place = (f: (typeof found.folders)[number]) => [f.path,f.project,f.checkout,f.loose];
    expect(found.folders.map(place)).toEqual([[root,project,checkout,undefined],[other,undefined,undefined,undefined]]);
    expect(found.folders[1].talks.map(t => [t.id,t.environment,t.profile])).toEqual([[b,"docker","work"],[a,"local","default"]]);
    expect([found.unplaced,found.incomplete]).toEqual([1,false]);
    // Looking at a folder connects nothing.
    expect(nativeProjects().list(true)).toHaveLength(1);
    const opened = nativeProjects().open(other);
    expect((await folders()).folders.map(place)).toContainEqual([other,opened.project.id,opened.checkout.id,undefined]);
    expect((await sessions.past(opened.project.id)).talks.map(t => t.id)).toEqual([b,a]);
    nativeProjects().archive(opened.project.id,true);
    expect((await folders()).folders.map(f => f.path)).toEqual([root]);
    // A session shows its conversation itself.
    await start({conversation:b,runtime:"codex",environment:"docker",profile:"work"}).catch(() => undefined);
    await start({conversation:(await list()).at(-1)!.id});
    expect((await folders()).folders[0].talks.map(t => t.title)).toEqual(["등록한 폴더"]);
});

it("knows the folders that apps make for a conversation without a project", async () => {
    const codexMade = join(home,"Documents/Codex/2026-12-24/new-chat"), id = randomUUID();
    const claudeMade = join(home,"Claude-Data/x/scratch-workspaces",id,id,"scratch-2026-12-22-d5ccf3"), mine = join(home,"Documents/Codex/notes");
    for (const cwd of [codexMade,claudeMade,mine]) { mkdirSync(cwd,{recursive:true}); codex(1,"일",{cwd}); }
    const loose = async () => new Map((await folders()).folders.map(f => [f.path,f.loose]));
    expect(await loose()).toEqual(new Map([[codexMade,true],[claudeMade,true],[mine,undefined]]));
    // Going on with one makes no project of the user either.
    expect(nativeProjects().open(codexMade,undefined,true).project.loose).toBe(true);
    expect((await loose()).get(codexMade)).toBe(true);
    nativeProjects().open(codexMade);
    expect((await loose()).get(codexMade)).toBeUndefined();
    expect(nativeProjects().open(codexMade,undefined,true).project.loose).toBeUndefined();
});

it("offers no folder that the system throws away, until the user connects it", async () => {
    const temporary = join(home,"temp"), tried = join(temporary,"trial/shop"); mkdirSync(tried,{recursive:true});
    claude(1,"시험",{cwd:tried}); claude(2,"내 일");
    for (const name of ["TEMP","TMP","TMPDIR"]) vi.stubEnv(name,temporary);
    expect((await folders()).folders.map(f => f.path)).toEqual([root]);
    nativeProjects().open(tried);
    expect((await folders()).folders.map(f => f.path)).toEqual([root,tried]);
});

it("opens a copy of one that is open elsewhere, and leaves the original to others", async () => {
    const id = claude(1,"결제 오류");
    await start({conversation:id,copy:true});
    expect(open[0].args.slice(-3)).toEqual(["--resume",id,"--fork-session"]);
    // Until its CLI reports, nobody knows which conversation the copy has. The original stays in the list.
    expect(talks.size).toBe(0);
    expect((await list()).map(t => t.id)).toEqual([id]);
    await start({conversation:id});
    expect(open).toHaveLength(2);
    await start({conversation:id,copy:true});
    expect(open).toHaveLength(3);
    await expect(start({copy:true})).rejects.toMatchObject({code:"unsupported"});
});

it("leaves out what Codex copied from Claude, until somebody goes on with the copy", async () => {
    const original = claude(1,"원래 대화"), copied = codex(2,"원래 대화"), orphan = codex(3,"원본이 없는 사본"), path = join(home,".codex/sessions/2026/12/22","rollout-2026-12-21T00-00-00-" + copied + ".jsonl");
    const records = [[original,copied],[randomUUID(),orphan]].map(([from,to]) => ({source_path:"\\\\?\\C:\\x\\" + from + ".jsonl",imported_thread_id:to}));
    writeFileSync(join(home,".codex/external_agent_session_imports.json"),JSON.stringify({records}));
    const more = (turn_id: string) => writeFileSync(path,JSON.stringify({type:"event_msg",payload:{type:"task_complete",turn_id}}) + "\n",{flag:"a"});
    more("external-import-turn-1");
    expect((await list()).map(t => t.id).sort()).toEqual([original,orphan].sort());
    more(randomUUID());
    expect((await list()).map(t => t.id).sort()).toEqual([original,orphan,copied].sort());
});

it("finds the words of the user in what an app wraps around them, and no conversation where there are none", async () => {
    claude(1,'<wake reason="mention">\n <message trigger="true" from="human" id="x">지금 목록 &lt;- 이상해\n둘째 줄</message>\n</wake>');
    claude(2,'<relay from="coordinator">\n<cited id="a" author="coordinator">남의 말</cited>\n<cited id="b" author="user" name="x">사용자의 말</cited>\n</relay>');
    claude(3,"<system-reminder>\n앱의 말 <b>\n</system-reminder>\n그 아래의 말");
    codex(4,"# Files mentioned by the user:\n\n## a.png: C:/a.png\n\n## My request for Codex:\n이 그림 봐 줘\n");
    claude(5,"ㅇㅇ",{more:[{type:"user",cwd:root,message:{role:"user",content:"계속할 일"}}]});
    claude(7,"해",{more:[{type:"user",isMeta:true,cwd:root,message:{role:"user",content:'<relay><cited author="user">앞에서 말한 일</cited></relay>'}}]});
    write(join(home,".claude/projects/x",randomUUID() + ".jsonl"),[{type:"user",cwd:root,message:{role:"user",content:"<command-name>/login</command-name>"}},
        {type:"user",cwd:root,message:{role:"user",content:"<local-command-stdout>Login successful</local-command-stdout>"}}],6);
    expect((await list()).map(t => t.title)).toEqual(["앞에서 말한 일","계속할 일","이 그림 봐 줘","그 아래의 말","사용자의 말","지금 목록 <- 이상해"]);
});

it.runIf(process.platform === "win32")("knows a folder in other letter case", async () => {
    const id = claude(1,"소문자",{cwd:root.toLowerCase()});
    expect((await list()).map(t => t.id)).toEqual([id]);
});

it.runIf(process.platform === "win32" || process.platform === "linux")("says which one Claude has open now, and does not open it a second time", async () => {
    const running = claude(1,"열린 대화"), ended = claude(2,"닫힌 대화"), folder = join(home,".claude/sessions"), itsStart = readStableProcessStart(process.pid), began = windowsTicks(itsStart) ?? /^linux:(.+)$/.exec(itsStart!)?.[1];
    mkdirSync(folder,{recursive:true});
    for (const [name,sessionId,procStart] of [["1",running,began],["2",ended,"134427470835591385"]]) writeFileSync(join(folder,name + ".json"),JSON.stringify({pid:process.pid,sessionId,procStart}));
    expect((await list()).map(t => [t.id,t.open])).toEqual([[ended,undefined],[running,true]]);
    await expect(start({conversation:running})).rejects.toMatchObject({code:"conversation-open"});
    expect(open).toEqual([]);
});

it("counts the start of a process as Claude does", () => {
    expect(windowsTicks("windows:2026-12-26T08:24:43.5591385Z")).toBe("134427470835591385");
    expect(windowsTicks("utc:Thu Jan  1 00:00:00 1970")).toBeUndefined();
    expect(windowsTicks(null)).toBeUndefined();
    expect(isStartOf("61469","linux:61469")).toBe(true);
    expect(isStartOf("61469","linux:61468")).toBe(false);
    expect(isStartOf("134427470835591380","windows:2026-12-26T08:24:43.5591385Z")).toBe(true);
    expect(isStartOf("61469",null)).toBe(false);
});

it("continues exactly the chosen one, and only once", async () => {
    const id = claude(1,"결제 오류"), other = codex(2,"테스트 추가",{folder:join(home,".ccc/profiles/work/codex"),cwd:inContainer()});
    const [first,second] = await Promise.allSettled([start({conversation:id}),start({conversation:id})]);
    expect([first.status,second.status].sort()).toEqual(["fulfilled","rejected"]);
    expect(open).toHaveLength(1);
    expect(open[0].args.slice(-2)).toEqual(["--resume",id]);
    expect(open[0].title).toBe("결제 오류 · Claude 1");
    // It is that session now, and no conversation from before.
    expect((await list()).map(t => t.id)).toEqual([other]);
    await expect(start({conversation:id})).rejects.toMatchObject({code:"conversation-open"});
    await start({conversation:other,runtime:"codex",environment:"docker",profile:"work"});
    expect(open[1].args.slice(-2)).toEqual(["resume",other]);
});

it("opens nothing that the files of this folder and profile do not have", async () => {
    const id = codex(1,"테스트 추가",{folder:join(home,".ccc/profiles/work/codex"),cwd:inContainer()});
    for (const wrong of [{conversation:randomUUID()},{conversation:id,runtime:"codex" as const},{conversation:id,runtime:"codex" as const,environment:"docker" as const,profile:"default"}])
        await expect(start(wrong)).rejects.toMatchObject({code:"conversation-gone"});
    await expect(start({conversation:id,signIn:true})).rejects.toMatchObject({code:"unsupported"});
    await expect(start({conversation:id,runtime:"shell"})).rejects.toMatchObject({code:"unsupported"});
    expect(open).toEqual([]);
    expect(agents.registry.list()).toEqual([]);
});

function claim(pid: number, started: string | null, {session = randomUUID() as string,profile = undefined as string | undefined} = {}) {
    mkdirSync(locksDir(),{recursive:true,mode:0o700});
    writeFileSync(join(locksDir(),sessionClaimName(sessionClaimPrefix(getProjectId(root),profile),session)),encodeSessionClaim(pid,started),{mode:0o600});
    return session;
}
it("lists ccc commands of other terminals while they run, and none that is a session here", async () => {
    const mine = readStableProcessStart(process.pid), a = claim(process.pid,mine), b = claim(process.pid,mine,{profile:"work"});
    claim(process.pid,"utc:Thu Jan  1 00:00:00 1970"); // another process has this number now
    claim(999999,mine);
    const shown = async () => (await sessions.list(project)).sessions;
    expect((await shown()).map(s => [s.id,s.source,s.state,s.title,s.refs]).sort()).toEqual([
        [a,"external","running","ccc",{runtime:"shell",environment:"docker",profile:"default",cwdRef:checkout,checkouts:[checkout]}],
        [b,"external","running","ccc",{runtime:"shell",environment:"docker",profile:"work",cwdRef:checkout,checkouts:[checkout]}],
    ].sort());
    // Its terminal is one of CCC.
    open.push({id:randomUUID(),pid:process.pid,state:"running",project,args:[],title:"Claude 1",refs:{checkouts:[checkout],cwdRef:checkout,environment:"docker",profile:"default",runtime:"claude"}});
    expect((await shown()).map(s => s.source)).toEqual(["ccc"]);
});

it("finds a conversation that begins with a big picture", async () => {
    const picture = {type:"image",source:{type:"base64",media_type:"image/png",data:"A".repeat(3 * 1024 * 1024)}}, id = claude(1,"");
    const path = join(home,".claude/projects",root.replace(/[^A-Za-z0-9]/g,"-"),id + ".jsonl"), rest = {sessionId:id,cwd:root,entrypoint:"cli",isSidechain:false};
    write(path,[{type:"last-prompt",sessionId:id},{type:"user",message:{role:"user",content:[picture,{type:"text",text:"이 화면 고쳐 줘"}]},...rest}],1);
    expect(await list()).toMatchObject([{id,title:"이 화면 고쳐 줘"}]);
});
it("names a conversation of Codex that begins with a big picture, and finds one from before Codex noted where it began", async () => {
    const id = codex(2,"x"), old = codex(1,"예전 일",{meta:{source:undefined}}), path = join(home,".codex/sessions/2026/12/22","rollout-2026-12-21T00-00-00-" + id + ".jsonl");
    const said = (...content: object[]) => ({type:"response_item",payload:{type:"message",role:"user",content}}), text = (words: string) => ({type:"input_text",text:words});
    write(path,[{type:"session_meta",payload:{id,cwd:root,source:"cli"}},said(text("<environment_context>x")),said(text("<image name=[Image #1]>"),{type:"input_image",image_url:"data:image/png;base64," + "A".repeat(3 * 1024 * 1024)},text("</image>"),text("이 화면 고쳐 줘"))],2);
    expect((await list()).map(t => [t.id,t.title])).toEqual([[id,"이 화면 고쳐 줘"],[old,"예전 일"]]);
});
it("finds a conversation that begins with a command, if the model answered", async () => {
    const say = (content: string) => ({type:"user",cwd:root,message:{role:"user",content}}), answer = (model: string) => ({type:"assistant",cwd:root,message:{role:"assistant",model,content:[{type:"text",text:"x"}]}});
    const kept = (at: number, ...lines: object[]) => { const id = randomUUID(); write(join(home,".claude/projects/x",id + ".jsonl"),lines,at); return id; };
    const command = say("<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>12</command-args>");
    const review = kept(1,command,{...say("Review it."),isMeta:true},answer("claude-opus-5"));
    kept(2,command,answer("<synthetic>"));
    kept(3,say("<command-name>/login</command-name>"));
    expect((await list()).map(t => t.id)).toEqual([review]);
});
it("reads a long prompt in one go, whatever it repeats", () => {
    const many = (piece: string) => piece.repeat(Math.ceil(100_000 / piece.length)), began = performance.now();
    for (const text of ["# " + many("\n") + "x",many("<message "),many('<message from="human">'),"x " + many("pin "),"x " + many("password "),"-u " + many("a")]) { firstName([text]); quoted(text); }
    expect(performance.now() - began).toBeLessThan(5000);
    expect(firstName(["고쳐 줘 " + many("그리고 ")])).toMatch(/^고쳐 줘 그리고 .*…$/);
});

it("goes on in a conversation with the name that CCC keeps, and with what never arrived in a session that no list has any more", async () => {
    const id = claude(1,"고쳐 줘 (From the main conversation)"); name = "조회"; talks.set("gone",id); talks.set("other",randomUUID());
    for (const session of ["gone","other"]) { agents.said.asked(session,false); agents.said.say(session,"w","아직"); agents.said.end(session); }
    const next = await start({conversation:id});
    expect(next.title).toBe("조회 · Claude 1"); expect(agents.said.read(next.id).said).toMatchObject([{id:"w",reach:"kept"}]);
    expect(agents.said.left().map(l => l.session)).toEqual(["other",next.id]);
});
