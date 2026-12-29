import { z } from "zod";
import { ServerError } from "../../server/adapters/errors.js";
import { action, reading, typed, type FeatureFactory } from "../../server/presentation/feature.js";
import { createPermission } from "../adapters/server.js";
import { commandWords } from "../../slash/domain/index.js";
import { resultForUser } from "../domain/job-words.js";
import { AgentError, hasChannel, isProvider, working, type Provider } from "../domain/session.js";
import type { Registry } from "../application/registry.js";

const project = {project:z.uuid()};
const session = {...project,session:z.uuid()};
const text = typed(z.string().min(1).max(8192),"1자부터 8,192자까지 보낼 수 있습니다.");
const kept = 200;

const explained: Record<AgentError["code"],string> = {
    "unknown-session":"세션을 찾을 수 없습니다. 목록을 새로 읽으세요.",
    "is-command":commandWords,
    "no-channel":"이 도구에는 메시지를 받을 통로가 없습니다. Claude와 Codex 세션만 메시지를 받을 수 있습니다.",
    "not-linked":"두 세션의 메시지가 허용되지 않았습니다.",
    ended:"이미 끝난 세션입니다. 메시지를 받을 수 없습니다.",
    conflict:"같은 요청 번호가 다른 내용에 이미 쓰였습니다.",
    "inbox-full":"읽지 않은 메시지가 너무 많습니다. 세션이 메시지를 읽은 뒤 다시 보내세요.",
    invalid:"내용을 확인하세요. 글은 8,192자까지 보낼 수 있습니다.",
    "not-permitted":"이 세션에는 허용되지 않은 일입니다.",
    limit:"동시에 실행할 수 있는 자식 세션이 가득 찼습니다. 하나가 끝난 뒤 다시 시도하세요.",
    "not-owner":"실행 중인 작업이 아닙니다.",
    unsupported:"Antigravity는 대화형 자식으로 작업을 받을 수 없습니다. ‘한 번 실행’을 선택하세요.",
    unavailable:"저장하지 못해 실행하지 않았습니다. 디스크 공간을 확인하세요.",
    "not-saved":"해제한 연결과 줄인 권한은 지금부터 적용되지만 아직 저장하지 못했습니다. 늘린 권한은 적용하지 않았습니다. "
        + "CCC가 계속 다시 저장합니다. 그 전에 CCC가 강제로 종료되면 이전 설정이 돌아올 수 있습니다. 디스크 공간을 확인하세요.",
    uncertain:"지난 요청으로 자식 세션이 열렸는지 확인할 수 없습니다. 목록과 바뀐 파일을 확인하세요. 다시 만들면 새 자식이 시작됩니다.",
    answered:"이미 답했거나 더 기다리지 않는 물음입니다.",
    "place-unknown":"이 세션이 일한 폴더를 알 수 없어 자식을 만들지 않았습니다. 다른 세션에서 만드세요.",
};
async function plain<T>(run: () => T | Promise<T>): Promise<T> {
    try { return await run(); }
    catch (error) { throw error instanceof AgentError ? new ServerError(error.code,explained[error.code]) : error; }
}

/** Messages, links, permissions and children of the sessions of one project. A link can also lead to another project. The user acts here, so links and limits of a session do not bind these requests. */
export const createMessageFeature: FeatureFactory = ({services,sessions,agents:hosted}) => {
    function registry(id: string): Registry {
        const found = services.delegation?.registry(id);
        if (!found) throw new ServerError("older-server","이 프로젝트의 메시지를 맡은 서버가 없습니다. 이전 버전의 CCC 서버를 종료하거나 폴더 연결을 확인하세요.");
        return found;
    }
    /** The main agent of the user hears only the user, so nothing would ever read a message to it. */
    const isMain = async (id: string) => await services.assistant?.is(id) ?? false;
    /** Sessions of other projects that a session can be linked with, and those that it is linked with. The page knows their names. */
    async function elsewhere(project: string, self: ReturnType<Registry["list"]>[number]) {
        if (!self.receives || !working(self) || await isMain(self.id)) return [];
        const agents = registry(project), own = new Set(agents.list().map(s => s.id));
        const found = (hosted?.() ?? []).filter(other => other.project !== project).flatMap(other => other.registry.list()
            .filter(s => s.receives && working(s) && !s.removed).map(s => ({project:other.project,id:s.id,receives:true,linked:agents.connected(self.id,s.id)})));
        const main = await Promise.all(found.map(s => isMain(s.id)));
        // Without a project: it cannot be reached now, for example because its folder is gone. The user can still remove the link.
        const away = (self.peers ?? []).filter(peer => !own.has(peer) && !found.some(s => s.id === peer)).map(id => ({id,receives:false,linked:true}));
        return [...found.filter((_,i) => !main[i]),...away];
    }
    return {actions:{
        messageList:reading(z.strictObject(session),async ({project,session:id}) => {
            const agents = registry(project), {sessions:all} = await sessions.list(project);
            const own = all.find(s => s.id === id);
            if (!own) throw new ServerError("not-found","세션을 찾을 수 없습니다. 목록을 새로 읽으세요.");
            const agent = new Map(agents.list().map(a => [a.id,a])), self = agent.get(id);
            // Names and states come from the list of sessions, so that the page has one source for them.
            const describe = (s: typeof all[number]) => {
                const known = agent.get(s.id);
                return {id:s.id,receives:!!known && known.receives && working(known)};
            };
            const others = all.filter(s => s.id !== id).map(s => ({...describe(s),linked:agents.connected(id,s.id),
                ...(own.parent === s.id ? {relation:"parent"} : s.parent === id ? {relation:"child"} : {})}));
            return {session:{...describe(own),queued:self?.queued ?? 0,delegates:hasChannel(own.refs.runtime) && !!self,...(self ? {create:self.create,environment:self.environment} : {}),
                ...(self?.subagents ? {subagents:self.subagents} : {}),parentMissing:!!own.parent && !all.some(s => s.id === own.parent)},
            others,elsewhere:self ? await elsewhere(project,self) : [],
            messages:agents.messages(id).slice(-kept).reverse().map(({id:message,from,to,state,reason,at,changed,text:body}) =>
                ({id:message,from,to,state,at,changed,...(reason ? {reason} : {}),...(body === undefined ? {} : {text:body})}))};
        }),
        /** The message ID is the request ID: the list of messages itself recognises a repetition, also after a server change. */
        messageSend:action(z.strictObject({...session,requestId:z.uuid(),text}),({project,session:id,requestId,text:body}) => plain(async () => {
            const agents = registry(project);
            const target = (await sessions.list(project)).sessions.find(s => s.id === id);
            if (target && !isProvider(target.refs.runtime)) throw new AgentError("no-channel","");
            return agents.send(undefined,id,body,requestId);
        })),
        messageLink:action(z.strictObject({...session,other:z.uuid(),enabled:z.boolean()}),({project,session:id,other,enabled}) => plain(async () => {
            if (enabled && (await isMain(id) || await isMain(other))) throw new AgentError("no-channel","");
            registry(project).link(id,other,enabled);
        })),
        /** `reduced`: the parent has less, so not everything was granted. */
        delegatePermit:action(z.strictObject({...session,create:createPermission}),({project,session:id,create}) =>
            plain(() => ({reduced:registry(project).permit(id,create)}))),
        /** The registry recognises a repeated request, also after a server change. A refusal is not recorded: nothing was started, and the reason may be gone. */
        delegateStart:action(z.strictObject({...session,requestId:z.uuid(),runtime:z.enum(["claude","codex","antigravity"]),mode:z.enum(["job","terminal"]),environment:z.enum(["local","docker"]).optional(),task:text}),
            ({project,session:parent,requestId,runtime,mode,environment,task}) => plain(async () => {
                const agents = registry(project);
                if (!(await sessions.list(project)).sessions.some(s => s.id === parent)) throw new ServerError("not-found","세션을 찾을 수 없습니다. 목록을 새로 읽으세요.");
                return {id:await agents.adopt(parent,{provider:runtime as Provider,task,mode,environment,request:requestId})};
            })),
        delegateResult:reading(z.strictObject(session),({project,session:id}) => plain(() => {
            const {phase,result,reading} = registry(project).result(undefined,id);
            return {phase,...(result === undefined ? {} : {result:resultForUser(result)}),...(reading ? {reading} : {})};
        })),
        delegateCancel:action(z.strictObject(session),({project,session:id}) => plain(() => { registry(project).cancel(undefined,id); })),
    }};
};
