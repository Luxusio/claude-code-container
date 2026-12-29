import { blockedBy } from "../../src/account/domain/index.js";
import { accountProblem } from "../accounts/parts/blocked";
import { RequestError, type App } from "../app/contract";
import { continued } from "../app/drafts";
import { explain, ownText, register } from "../app/errors";
import { page } from "../app/page";
import type { Session } from "../app/store";
import { scopeOf } from "../app/where";
import { openPrepared } from "./prepared";
import { startSession, type StartChoice } from "./start";

const reasons = register("resume",{
    "conversation-unknown":"이 세션의 AI 도구가 대화 ID를 알려 주지 않아 이어갈 대화를 알 수 없습니다. 새 세션을 열고 AI 도구의 목록에서 직접 고르세요.",
    "conversation-open":"이 대화는 다른 세션에서 이미 열려 있습니다. 그 세션을 사용하거나 먼저 종료하세요.",
    "unknown-account":"이 대화를 시작한 계정이 프로필에 연결되어 있지 않습니다. 설정의 계정에서 다시 연결하세요. 다른 계정으로 이어갈 수 있는지는 확인되지 않아 열지 않았습니다.",
    "conversation-account":"이 대화를 어느 계정으로 시작했는지 확인하지 못해 열지 않았습니다. 새 세션을 열고 AI 도구의 목록에서 직접 고르세요.",
    "other-account":"이 프로필은 지금 이 대화를 시작한 계정과 다른 로그인을 쓰거나, 어느 계정인지 알 수 없습니다. 그 계정으로 다시 로그인하세요.",
    unconfirmed:"새 세션이 열렸는지 확인하지 못했습니다. 세션 목록을 확인하세요.",
});
const localOtherAccount = "이 컴퓨터에 지금 로그인된 계정이 이 대화를 시작한 계정과 다르거나, 어느 계정인지 알 수 없습니다. 이 컴퓨터에서 그 계정으로 다시 로그인하세요.";
register("resumeLocal",{...reasons,
    "other-account":localOtherAccount,
});
const agyOpen = "실행 중인 다른 Antigravity 세션이 마지막 대화를 열고 있을 수 있습니다. 그 세션을 사용하거나 먼저 종료하세요.";
register("resumeAntigravity",{...reasons,
    "conversation-open":agyOpen,
});
register("resumeAntigravityLocal",{...reasons,
    "other-account":localOtherAccount,
    "conversation-open":agyOpen,
});
/** Antigravity names no conversation, so the page must not promise the one of this session. */
export const resumeLabel = (session: Session) => session.refs.runtime === "antigravity" ? "마지막 대화 이어가기" : "대화 이어가기";

export function resumeTitle({refs:{runtime,environment}}: Session) {
    if (runtime === "antigravity") return "새 세션에서 마지막 대화를 엽니다. 이 세션의 대화가 아닐 수 있습니다.";
    if (environment === "docker") return "새 세션에서 같은 프로필과 폴더, 그 대화를 시작한 계정으로 이어갑니다.";
    return "새 세션에서 같은 폴더와 이 컴퓨터에 지금 로그인된 계정으로 이어갑니다. 대화를 시작한 계정과 다른 것이 확인되면 열지 않습니다.";
}

/** What has to be equal so that the CLI finds the conversation: tool, folders, environment and profile. */
export function samePlace({project,refs}: Session): StartChoice {
    const {runtime,environment = "local",profile,cwdRef,folder,checkouts = []} = refs, others = checkouts.filter(c => c !== cwdRef);
    return {project,checkout:cwdRef,...(others.length ? {checkouts:others} : {}),...(folder ? {folder} : {}),environment,runtime,profile};
}
/** Why the conversation of this session could not be opened. The same refusal of a start means something else there.
 *  Undefined for one that is not about the conversation. */
export function whyNot({refs:{runtime,environment = "local"}}: Session, error: unknown) {
    if (!(error instanceof RequestError) || error.kind === "defect") return undefined;
    const blocked = blockedBy(error.code,error.details);
    if (blocked) return accountProblem(blocked,"이 대화를 시작한 계정").text;
    const action = runtime === "antigravity" ? (environment === "local" ? "resumeAntigravityLocal" : "resumeAntigravity") : environment === "local" ? "resumeLocal" : "resume";
    return ownText(error,action);
}

/** Adds `goesOnIn` session details when the server omitted them so the user can still jump to the running session. */
function withOpenSession(session: Session, error: unknown): unknown {
    if (!(error instanceof RequestError) || error.code !== "conversation-open" || !explain(error)) return error;
    const details = (error.details ?? {}) as Record<string,unknown>;
    if (typeof details.session === "string") return error;
    const goesOnIn = page().store.session(session.project,session.id)?.goesOnIn ?? session.goesOnIn;
    if (!goesOnIn || page().store.session(session.project,goesOnIn)?.state !== "running") return error;
    return new RequestError(error.code,error.original,{...details,project:session.project,session:goesOnIn},{kind:error.kind,action:error.action,about:error.about,incident:error.incident,uncertain:error.uncertain});
}

const busy = new Set<string>();
/** Opens the conversation of an ended session in a new one: same CLI, folder, environment, profile and account. */
export async function resumeSession(app: App, session: Session) {
    if (busy.has(session.id)) return;
    busy.add(session.id);
    try {
        const place = samePlace(session);
        const {value:opened,told} = await openPrepared(app,place,{title:"대화 이어가기",action:"이어가기"},startSession({...place,resumeOf:session.id},"resume:" + session.id),{about:"‘" + session.title + "’ 세션의 대화 이어가기",
            of:{...scopeOf(session),session:session.id},done:() => "새 세션에서 열었습니다. 프로젝트의 스레드 목록에서 고르세요.",
            why:error => whyNot(session,error)});
        if (opened) continued(session.id,opened.id);
        // Who went on to something else stays there.
        if (opened && !told) app.select({project:opened.project,session:opened.id});
    } catch (error) {
        if (error instanceof RequestError && error.code === "conversation-open") void page().store.loadSessions(session.project);
        app.failed(withOpenSession(session,error),{scope:scopeOf(session),why:whyNot(session,error)});
    } finally { busy.delete(session.id); }
}
