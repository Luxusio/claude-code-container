import { blockedBy } from "../../src/account/domain/index.js";
import { accountProblem } from "../accounts/parts/blocked";
import { RequestError, type App, type Scope } from "../app/contract";
import { ownText, register } from "../app/errors";
import type { Session } from "../app/store";
import { startSession, type StartChoice } from "./start";

const reasons = register("resume",{
    "conversation-unknown":"이 세션의 CLI가 대화 ID를 알려 주지 않아 이어갈 대화를 알 수 없습니다. 새 세션을 열고 CLI의 목록에서 직접 고르세요.",
    "conversation-gone":"컨테이너가 교체되어 이 대화가 함께 삭제되었습니다. 이어갈 수 없습니다. 새 세션을 여세요.",
    "conversation-open":"이 대화는 다른 세션에서 이미 열려 있습니다. 그 세션을 사용하거나 먼저 종료하세요.",
    "unknown-account":"이 대화를 시작한 계정이 프로필에 연결되어 있지 않습니다. 설정의 프로필과 계정에서 다시 연결하세요. 다른 계정으로 이어갈 수 있는지는 확인되지 않아 열지 않았습니다.",
    "conversation-account":"이 대화를 어느 계정으로 시작했는지 확인하지 못해 열지 않았습니다. 새 세션을 열고 CLI의 목록에서 직접 고르세요.",
    "other-account":"이 프로필은 지금 이 대화를 시작한 계정과 다른 로그인을 쓰거나, 어느 계정인지 알 수 없습니다. 그 계정으로 다시 로그인하세요.",
    unconfirmed:"새 세션이 열렸는지 확인하지 못했습니다. 세션 목록을 확인하세요.",
});
register("resumeLocal",{...reasons,
    "other-account":"이 컴퓨터에 지금 로그인된 계정이 이 대화를 시작한 계정과 다르거나, 어느 계정인지 알 수 없습니다. 이 컴퓨터에서 그 계정으로 다시 로그인하세요.",
});
register("resumeAntigravity",{...reasons,
    "conversation-open":"실행 중인 다른 Antigravity 세션이 마지막 대화를 열고 있을 수 있습니다. 그 세션을 사용하거나 먼저 종료하세요.",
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
    const action = runtime === "antigravity" ? "resumeAntigravity" : environment === "local" ? "resumeLocal" : "resume";
    return ownText(error,action);
}
/** The container of a session, for the next step after a refusal. */
export const placeOf = ({project,refs:{cwdRef,environment,profile}}: Session): Scope =>
    ({project,checkout:cwdRef,...(environment === "docker" && profile ? {profile} : {})});

const notVerified = {title:"대화가 남아 있는지 알 수 없습니다",action:"그래도 열기",
    text:"이 대화는 Docker 컨테이너 안에만 있습니다. 그 뒤 컨테이너가 교체되었는지 확인할 기록이 없습니다. "
        + "교체되었다면 대화는 이미 삭제되었고, CLI는 빈 대화를 새로 시작합니다."};
/** The server says it if it does not know whether the conversation still exists. Then the user decides. Undefined: they declined. */
async function openAgain(app: App, session: Session) {
    const choice: StartChoice = {...samePlace(session),resumeOf:session.id};
    try { return await startSession(choice)(); }
    catch (error) {
        if ((error as {code?: string}).code !== "conversation-unverified") throw error;
        return await app.confirm({...notVerified,text:"‘" + session.title + "’: " + notVerified.text}) ? startSession({...choice,evenIfGone:true})() : undefined;
    }
}

let busy = false;
/** Opens the conversation of an ended session in a new one: same CLI, folder, environment, profile and account. */
export async function resumeSession(app: App, session: Session) {
    if (busy) return;
    busy = true;
    try {
        const {value:opened,told} = await app.change({about:"‘" + session.title + "’ 세션의 대화 이어가기",
            of:{...placeOf(session),session:session.id},done:value => value && "새 세션에서 열었습니다. 왼쪽 목록에서 고르세요.",
            why:error => whyNot(session,error),run:() => openAgain(app,session)});
        // Who went on to something else stays there.
        if (opened && !told) app.select({project:opened.project,session:opened.id});
    } catch (error) {
        app.failed(error,{scope:placeOf(session),why:whyNot(session,error)});
    } finally { busy = false; }
}
