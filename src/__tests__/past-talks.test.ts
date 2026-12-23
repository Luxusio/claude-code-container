import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { coordinator } from "../agent/adapters/server.js";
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
let open: {id: string; pid: number; state: string; refs: object; project: string; args: string[]; title: string}[], talks: Map<string,string>;
const owner = {leftovers:() => [],call:async (method: string, params: any) => {
    if (method === "settled") return new Promise(() => {});
    if (method === "list") return {sessions:open.map(s => ({mode:"pty",...s}))};
    if (method === "opened") return {owner:"owner",opened:open.some(s => s.id === params.id),session:open.find(s => s.id === params.id)};
    const session = {id:params.id,project:params.project,pid:900000 + open.length,state:"running",requestId:params.requestId,refs:params.refs,title:params.label + " 1",args:params.command.args};
    open.push(session);
    return session;
}} as unknown as OwnerClient;

beforeEach(() => {
    home = temporaryHome(); open = []; talks = new Map();
    for (const name of ["CCC_PROFILE","CLAUDE_CONFIG_DIR","CODEX_HOME"]) vi.stubEnv(name,"");
    vi.stubEnv("HOME",home);
    root = join(home,"my.app"); mkdirSync(root); createProfile("work");
    for (const name of ["claude","codex"]) writeFileSync(join(home,name),"#!/bin/sh\n",{mode:0o755});
    vi.stubEnv("PATH",home);
    const projects = nativeProjects(), found = projects.open(root);
    project = found.project.id; checkout = found.checkout.id;
    agents = coordinator(() => () => {},20000);
    const hosted = {coordinator:agents,port:1,watch:vi.fn()}, report = (error: unknown) => { throw error; };
    const accounts = {conversationsOf:(ids: string[]) => new Map(ids.flatMap(id => talks.has(id) ? [[id,talks.get(id)!] as const] : [])),
        conversation:(session: string, id: string) => talks.set(session,id),assign:async () => undefined};
    sessions = createSessions({projects,owner,entry:"/ccc.js",hosted:() => hosted,host:async () => hosted,accounts:() => accounts as never,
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

it("prefers the name that the CLI gives, and shows none that could hold a secret", async () => {
    const named = claude(1,"첫 줄",{more:[{type:"ai-title",aiTitle:"자동 이름"},{type:"custom-title",customTitle:"내 이름"},{type:"ai-title",aiTitle:"더 새로운 자동 이름"}]});
    const secret = claude(2,"password: hunter2!"), thread = codex(3,"첫 줄");
    writeFileSync(join(home,".codex/session_index.jsonl"),[["예전",thread],["새 이름",thread]].map(([thread_name,id]) => JSON.stringify({id,thread_name})).join("\n") + "\n{cut");
    expect((await list()).map(t => [t.id,t.title])).toEqual([[thread,"새 이름"],[secret,undefined],[named,"내 이름"]]);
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
