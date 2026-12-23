import type { Status, Wait } from "../../../src/automation/domain/run.js";
import { accountProblem } from "../../accounts/parts/blocked";
import { badge, type Tone } from "../../ui/atoms/badge";
import { timeText } from "../../ui/atoms/time";
import { row } from "../../ui/molecules/layout";

/** `off` for what goes on by itself, `wait` only where the user has to do something. */
const states: Record<Status,[text: string, tone: Tone]> = {
    queued:["동시 실행 한도로 대기","off"],running:["실행 중","good"],resumed:["실패 후 다시 실행 중","good"],paused:["일시정지","wait"],
    failed:["실패","bad"],done:["완료","good"],stopped:["조건에 따라 종료","off"],cancelled:["취소됨","off"],
    answer:["답변 대기","wait"],approval:["승인 대기","wait"],limit:["한도 대기","off"],time:["시간 대기","off"],event:["이벤트 대기","off"],
    unconfirmed:["실행 여부 확인 필요","wait"],
};
const causes: Record<NonNullable<Wait["cause"]>,[text: string, tone: Tone]> = {
    account:["계정 한도 대기","off"],login:["로그인 대기","wait"],places:["동시 개발 한도 대기","off"],setup:["설정 대기","wait"],
    trust:["프로젝트 허용 대기","wait"],container:["실행 환경 대기","wait"],plugin:["플러그인 대기","wait"],job:["맡긴 작업 대기","off"],
};
export interface RunState {
    /** A text, because a newer server may know more. */
    status: string;
    /** Says more exactly what is missing. */
    wait?: Pick<Wait,"reason" | "cause" | "account">;
}
function look({status,wait}: RunState): [text: string, tone: Tone] {
    if (wait?.account && status === wait.reason) return [accountProblem({reason:wait.account}).badge,wait.account === "limit" ? "off" : "wait"];
    if (wait?.cause && status === wait.reason) return causes[wait.cause];
    return Object.hasOwn(states,status) ? states[status as Status] : [status,"off"];
}
export const runText = (state: RunState) => look(state)[0];
export const runTone = (state: RunState) => look(state)[1];
/** State of a run or of one of its steps that waits. */
export function runBadge(state: RunState) {
    const made = badge(...look(state));
    made.dataset.state = state.status;
    return made;
}
/** One run in a list, wherever one is shown. */
export const runRow = ({title,at,open,...state}: RunState & {title: string; at: number; open?(): unknown}) =>
    row({title,detail:runText(state) + " · " + timeText(at),tone:runTone(state),...(open ? {open} : {})});
