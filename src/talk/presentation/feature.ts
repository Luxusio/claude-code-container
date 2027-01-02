import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { z } from "zod";
import { commandWords } from "../../slash/domain/index.js";
import { AgentError } from "../../agent/domain/session.js";
import { ServerError } from "../../server/adapters/errors.js";
import { action, reading, typed, type FeatureFactory } from "../../server/presentation/feature.js";
import { finder, type KeptPlace } from "../domain/entry.js";
import { matching } from "../domain/find.js";
import { projectFiles } from "../adapters/find.js";
import { seenFrom } from "../adapters/seen-from.js";
import { family, homeId } from "../../project/domain/index.js";
import { isPicture, nameOf, spoken } from "../domain/files.js";
import { shownLimits } from "../domain/shown.js";
import { createShown } from "../application/shown.js";
import { runningContainer } from "../../server/adapters/containers.js";
import { attached, dropFile, keepFile, keptFile } from "../adapters/attachments.js";
import { NotShown, readShown, shownStore, type Ground } from "../adapters/shown.js";
import { createHandover } from "./attach.js";
import { registerFileTools } from "./tools.js";
import { followed } from "../adapters/followed.js";
import { keptTalks } from "../adapters/kept.js";
import { claudeFile, folderOf, talkFiles } from "../adapters/files.js";

const session = {project:z.uuid(),session:z.uuid()};
const text = typed(z.string().transform(spoken).pipe(z.string().min(1).max(32_000)),"1자부터 32,000자까지 보낼 수 있습니다.");
const lookMs = 300;
const explained: Partial<Record<AgentError["code"],string>> = {
    "no-channel":"이 세션에는 대화로 보낼 수 없습니다. 터미널에서 입력하세요.",
    "inbox-full":"기다리는 메시지가 너무 많습니다. 답이 온 뒤 다시 보내세요.",
    "is-command":commandWords,
    answered:"이미 답했거나 더 기다리지 않는 물음입니다.",
    conflict:"같은 요청 번호가 다른 내용에 이미 쓰였습니다.",
};
const plain = <T>(run: () => T) => {
    try { return run(); }
    catch (error) { throw error instanceof AgentError ? new ServerError(error.code,explained[error.code] ?? error.message) : error; }
};

/** The conversation of a session as its CLI keeps it, and what the user adds to it. The session goes on in its terminal all the while. */
export const createTalkFeature: FeatureFactory = ({projects,sessions,services,events}) => {
    const related = (project: string) => { const all = projects.shown(); return family(homeId(project,all),all); };
    const handover = createHandover(projects,related);
    const conversationOf = (id: string) => services.accounts?.conversationsOf?.([id]).get(id);
    async function groundOf(project: string, id: string): Promise<Ground> {
        const refs = (await sessions.list(project)).sessions.find(s => s.id === id)?.refs, own = projects.list(true).find(p => p.id === project)?.checkouts ?? [];
        if (!refs || !("cwdRef" in refs)) throw new NotShown("This session is not in the list of CCC");
        const at = (id: string, below?: string) => own.filter(c => c.id === id).map(c => ({root:c.path,below}));
        const folders = [...at(refs.cwdRef,"folder" in refs ? refs.folder : undefined),...(refs.checkouts ?? []).flatMap(id => at(id))], root = folders[0]?.root;
        return {folders,...(refs.environment === "docker" && root ? {container:await runningContainer(root,root,refs.profile === "default" ? undefined : refs.profile)} : {})};
    }
    const keptOne = (project: string, path: string) => { const found = keptFile(project,path); return found && {id:found.own,name:found.name,size:found.size}; };
    const shown = createShown({store:shownStore,now:Date.now,id:randomUUID,family:related,conversation:conversationOf,kept:keptOne,
        async take(project,id,path) {
            const {name,bytes} = await readShown(await groundOf(project,id),path), {own,path:copy} = keepFile(project,name,bytes);
            return {id:own,name:nameOf(copy),size:bytes.length};
        },
        drop:(project,file) => { dropFile(project,file.id); },
        changed:(project,session) => { events.publish({type:"talk.shown",project,session}); }});
    services.talk = {
        tools:(server,project,session) => registerFileTools(server,shown,project,session),
        shown:(project,of) => shown.of(project,of),
        since:(project,session,at) => shown.since(project,session,at).flatMap(f => keptFile(project,f.id + "/" + f.name)?.path ?? []),
        isKept:async conversation => await claudeFile(folderOf({runtime:"claude",environment:"local",profile:"default"}),conversation) !== undefined,
    };
    const names = projectFiles();
    const files = talkFiles(), kept = keptTalks(), others = followed(kept);
    /** Claude and Codex only add to a file, so CCC reads what is new there. */
    const readTalk = ({runtime,...place}: KeptPlace, id: string) => runtime === "claude" || runtime === "codex" ? files.read({runtime,...place},id) : others.read({runtime,...place},id);
    async function placeOf(project: string, id: string) {
        const found = (await sessions.list(project)).sessions.find(s => s.id === id);
        if (!found || found.source !== "ccc") throw new ServerError("not-found","세션을 찾을 수 없습니다. 목록을 새로 읽으세요.");
        const {runtime,environment,profile} = found.refs;
        if (runtime !== "claude" && runtime !== "codex" && runtime !== "antigravity" && runtime !== "opencode") throw new ServerError("unsupported","이 도구의 대화는 터미널에서만 볼 수 있습니다.");
        return {runtime,environment,profile} satisfies KeptPlace;
    }
    const saidIn = (project: string) => {
        const found = services.delegation?.said(project);
        if (!found) throw new ServerError("older-server","이 프로젝트의 세션을 맡은 서버가 없습니다. 이전 버전의 CCC 서버를 종료하세요.");
        return found;
    };
    const asksOf = (project: string, id: string) => services.delegation?.asks(project)?.read(id) ?? [];
    return {actions:{
        /** `known`: the state that the page has. The answer comes when there is another one, or after `wait`. */
        talkRead:reading(z.strictObject({...session,known:z.string().max(4000).optional(),wait:z.int().min(0).max(20_000)}),async ({project,session:id,known,wait}) => {
            const place = await placeOf(project,id), until = Date.now() + wait;
            for (;;) {
                const conversation = services.accounts?.conversationsOf?.([id]).get(id);
                const talk = conversation === undefined ? undefined : await readTalk(place,conversation), outbox = services.delegation?.said(project);
                if (talk && outbox?.read(id).said.some(s => s.reach !== "waiting")) outbox.settle(id,finder(talk.entries));
                const said = outbox?.read(id);
                services.delegation?.asks(project)?.settle(id,ask => !!ask.use && talk?.entries.some(e => e.id === ask.use && e.kind === "step" && e.state !== "running") === true);
                const given = shown.of(project,{session:id,conversation});
                const state = [conversation ?? "",talk?.version ?? 0,said?.listens ?? false,said?.busy ?? false,said?.drafts ?? false,given.length,given.reduce((n,s) => n + s.files.reduce((m,f) => m + (f.pins?.length ?? 0),0),0),...asksOf(project,id).map(a => a.id.slice(0,8)),...said?.said.map(s => s.id.slice(0,8) + s.reach[0]) ?? []].join(" ").slice(0,4000);
                // A waiting page must not keep an ended server alive.
                if (state === known && Date.now() < until) { await pause(lookMs,undefined,{ref:false}); continue; }
                return {state,...(conversation === undefined ? {} : {conversation}),...(state === known ? {} : {entries:talk?.entries ?? [],more:talk?.more ?? false,missed:talk?.missed ?? 0,shown:given,asks:asksOf(project,id)}),
                    readable:talk !== undefined,listens:said?.listens ?? false,busy:said?.busy ?? false,...(said?.drafts ? {drafts:true as const} : {}),said:said?.said ?? [],entered:said?.entered ?? [],taken:said?.taken ?? []};
            }
        }),
        /** A conversation as its tool keeps it, wherever it was held. Needs no session, no project and no sign-in. */
        talkKept:reading(z.strictObject({runtime:z.string().max(40),environment:z.enum(["local","docker"]),profile:z.string().regex(/^[\w.-]{1,64}$/),conversation:z.string().regex(/^[\w-]{1,100}$/)}),
            async ({conversation,...place}) => { const found = await kept.read(place,conversation); return {entries:found?.entries ?? [],more:found?.more ?? false,readable:found !== undefined}; }),
        talkSay:action(z.strictObject({...session,requestId:z.uuid(),text}),async ({project,session:id,requestId,text:words}) => {
            // Its program ends in a moment, and the work on this message with it. The user can take the closing back first.
            const found = (await sessions.list(project)).sessions.find(s => s.id === id);
            if (found && "closed" in found && found.closed !== undefined) throw new ServerError("exited","닫는 중인 세션입니다. 되살린 뒤 보내세요.");
            const {environment = "",profile,checkout} = found?.source === "ccc" ? {...found.refs,checkout:found.refs.cwdRef} : {};
            const handed = await handover(project,{environment,profile,checkout},words);
            plain(() => { saidIn(project).say(id,requestId,handed); });
        }),
        /** Decides what the CLI asks. The terminal shows the same question, and the first answer counts. */
        talkAnswer:action(z.strictObject({...session,id:z.uuid(),allow:z.boolean(),answers:z.record(z.string().max(4000),z.string().max(8000)).optional()}),({project,session:own,id,allow,answers}) => plain(() => {
            const asks = services.delegation?.asks(project);
            if (!asks) throw new AgentError("answered","This was answered already.");
            return asks.answer(own,id,{allow,...(answers ? {answers} : {})});
        })),
        talkUnsay:action(z.strictObject({...session,requestId:z.uuid()}),({project,session:id,requestId}) => ({taken:saidIn(project).unsay(id,requestId)})),
        /** Files of the folder in which the session works, by a part of their names. */
        talkFind:reading(z.strictObject({...session,query:z.string().max(200)}),async ({project,session:id,query}) => {
            const found = (await sessions.list(project)).sessions.find(s => s.id === id);
            if (found?.source !== "ccc") return {files:[]};
            const {cwdRef,folder} = found.refs, {checkout,cwd} = projects.resolve(project,cwdRef,folder);
            return {files:matching(seenFrom(checkout.path,cwd,await names(checkout.path)),query)};
        }),
        /** A picture that the user attached, for a small preview. */
        talkPicture:reading(z.strictObject({project:z.uuid(),path:z.string().max(4096)}),({project,path}) => {
            const bytes = isPicture(path) ? attached(project,path) : undefined;
            return bytes ? {data:bytes.toString("base64")} : {};
        }),
        /** Any file that CCC keeps for this project, to look at it or to save it. */
        talkFile:reading(z.strictObject({project:z.uuid(),path:z.string().max(4096)}),({project,path}) => {
            const bytes = attached(project,path);
            return bytes ? {data:bytes.toString("base64")} : {};
        }),
        /** Keeps what the user said about places in a picture. The words themselves go to a session as any others. */
        talkMark:action(z.strictObject({project:z.uuid(),file:z.uuid(),pins:z.array(z.strictObject({x:z.number().min(0).max(100),y:z.number().min(0).max(100),text:z.string().trim().min(1).max(shownLimits.words)})).min(1).max(shownLimits.pins)}),
            ({project,file,pins}) => { shown.mark(project,file,pins); }),
        talkStop:action(z.strictObject(session),({project,session:id}) => plain(() => { saidIn(project).stop(id); })),
    }};
};
