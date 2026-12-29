import { RequestError, type App } from "../app/contract";
import { ownText, register } from "../app/errors";
import { page } from "../app/page";
import { withParticle } from "../app/particle";
import type { Project, Session } from "../app/store";
import { isStarting, starts, wish } from "./opening";
import { toolName } from "./parts/state";
import { openPrepared } from "./prepared";
import { startSession } from "./start";
import { showWhyNot, whyNotHere } from "./talk-archive";

/** A conversation that a CLI keeps. `open`: its CLI has it open now, in CCC or not. `app`: only its desktop app opens it. `unopenable`: nothing opens it any more. */
export interface FoundTalk { id: string; at: number; title?: string; runtime: string; environment: string; profile: string; open?: true; archived?: true; app?: true; unopenable?: true }
/** One of a folder of the project. */
interface Talk extends FoundTalk { checkout: string }

register("past",{
    "conversation-gone":"이 대화의 기록이 더 이상 없습니다. 목록을 다시 읽었으니 다른 대화를 고르세요.",
    "conversation-open":"이 대화는 다른 곳에서 이미 열려 있습니다. 거기서 계속하거나 먼저 종료하세요.",
});

/** Another terminal may have it open. Where its CLI does not tell, only the user knows. */
async function isWanted(app: App, project: Project, talk: Talk) {
    const other = !talk.open && page().store.sessions(project.id).find(s => s.source === "external" && s.state === "running" && s.refs.runtime === talk.runtime
        && s.refs.environment === talk.environment && s.refs.profile === talk.profile && s.refs.cwdRef === talk.checkout);
    return !other || await app.confirm({title:"다른 터미널에서 이 대화를 쓰고 있지 않나요?",
        text:"다른 터미널에서 " + withParticle(toolName(talk.runtime),"이","가") + " 실행 중입니다. 같은 대화를 두 곳에서 이어가면 기록이 섞일 수 있습니다.",action:"이어가기"});
}
/** Opens it in a new session. False if that failed, which the user has been told. `given`: whether the user wants something else by now. */
export async function continueTalk(app: App, project: Project, talk: Talk, given?: (() => boolean) & {renew?: () => void}, onOpened?: (session: Session) => void) {
    if (whyNotHere(talk)) return showWhyNot(app,talk);
    if (isStarting(app,talk)) return true;
    const current = given ?? wish();
    if (!await isWanted(app,project,talk) || current() || isStarting(app,talk)) return true;
    const {runtime,environment,profile,checkout} = talk, scope = {project:project.id,checkout,...(environment === "docker" ? {profile} : {})};
    const place = {project:project.id,checkout,environment,runtime,profile}, about = "‘" + (talk.title ?? toolName(runtime)) + "’ 대화 이어가기";
    const why = (error: unknown) => error instanceof RequestError && error.kind !== "defect" ? ownText(error,"past") : undefined;
    try {
        const {value:opened,told} = await starts(talk,() => openPrepared(app,place,{title:"대화 이어가기",action:"이어가기"},startSession({...place,conversation:talk.id},"past:" + project.id + ":" + talk.id),{about,of:scope,why,
            shown:() => !current(),done:() => "새 세션에서 열었습니다. 프로젝트의 스레드 목록에서 고르세요."}),current.renew);
        if (opened) {
            onOpened?.(opened);
            if (!told) app.select({project:opened.project,session:opened.id});
        }
        return true;
    } catch (error) {
        app.failed(error,{scope,about:about + ":",why:why(error)});
        return false;
    }
}
