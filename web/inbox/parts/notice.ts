import "./notice.css";
import { dot, type Tone } from "../../ui/atoms/badge";
import { time } from "../../ui/atoms/time";
import { h } from "../../ui/element";

export type NoticeKind = "question" | "approval" | "conflict" | "limit" | "completed" | "failed" | "unknown";
/** How far the answer to a question got. */
export type NoticeState = "open" | "answered" | "delivering" | "delivered" | "unconfirmed" | "undelivered" | "closed";

export const noticeKinds: Record<NoticeKind,string> = {question:"질문",approval:"승인",conflict:"충돌",limit:"한도",completed:"완료",failed:"실패",unknown:"알 수 없음"};
const kindTones: Record<NoticeKind,Tone> = {question:"wait",approval:"wait",conflict:"bad",limit:"wait",completed:"good",failed:"bad",unknown:"wait"};
const progress: Record<Exclude<NoticeState,"open">,[text: string, tone: Tone]> = {
    answered:["답변을 저장했습니다. 받을 기능을 기다립니다.","off"],delivering:["답변을 전달하는 중입니다. 에이전트가 다음에 확인할 때 받습니다.","off"],delivered:["답변을 전달했습니다.","good"],
    unconfirmed:["답변이 전달됐는지 확인하지 못했습니다. 상태를 확인한 뒤 다시 보내세요.","wait"],undelivered:["답변을 받을 세션이 먼저 끝났습니다.","wait"],closed:["닫은 알림입니다.","off"]};

/** The color of a notice: what it is about while it is open, afterwards how it went. */
export const noticeTone = (kind: NoticeKind, state: NoticeState) => state === "open" ? kindTones[kind] : progress[state][1];
/** An automation that waits goes on by itself. That is no limit that something ran into. */
export const kindText = ({kind,feature}: {kind: NoticeKind; feature?: string}) => feature === "automation" && kind === "limit" ? "기다리는 중" : noticeKinds[kind];
/** First line of a notice, wherever one is shown. */
export const noticeHead = ({kind,state,title,at,feature}: {kind: NoticeKind; state: NoticeState; title: string; at: number; feature?: string}) => h("header",{class:"notice-head"},
    dot(noticeTone(kind,state)),h("h3",{},title),h("span",{class:"ui-quiet"},kindText({kind,feature})),time(at));
/** What became of the answer. Nothing while the notice waits for one. */
export const noticeProgress = (state: NoticeState) => state === "open" ? undefined : h("p",{class:"notice-progress " + progress[state][1]},progress[state][0]);
