export type NoticeKind = "question" | "approval" | "conflict" | "limit" | "completed" | "failed";
/** `delivering`: the feature was called and its outcome is not stored yet. `unconfirmed`: nobody can tell what
 *  happened to the answer. `undelivered`: the receiver is gone. */
export type NoticeState = "open" | "answered" | "delivering" | "delivered" | "unconfirmed" | "undelivered" | "closed";
export interface Choice { id: string; label: string }
export interface Notice {
    id: string;
    key: string;
    kind: NoticeKind;
    project?: string;
    session?: string;
    title: string;
    /** Private. Removed as soon as the notice is answered or closed. */
    text?: string;
    choices?: Choice[];
    reply?: boolean;
    source: {feature: string; id: string};
    at: number;
    /** Grows with every change of the question, so an answer to an earlier wording is refused. */
    revision: number;
    read: boolean;
    state: NoticeState;
    /** The text is removed after delivery. */
    answer?: {request: string; choice?: string; text?: string};
}
export type Incoming = Pick<Notice, "key" | "kind" | "project" | "session" | "title" | "text" | "choices" | "reply" | "source">;
export interface Answer { notice: string; id: string; choice?: string; text?: string }

export const maximumOpen = 1000;
const keptFinished = 300;
const approval: Choice[] = [{id:"approve",label:"승인"},{id:"reject",label:"거절"}];

const cut = (text: string, length: number) => text.length > length ? text.slice(0,length - 1) + "…" : text;
/** Notices come from many places. Oversized text is shortened, never refused. */
export function normalized(notice: Incoming): Incoming {
    const {key,kind,project,session,title,text,choices,reply,source} = notice;
    const offered = choices?.length ? choices.slice(0,20).map(c => ({id:c.id,label:cut(c.label,200)})) : kind === "approval" && !reply ? approval : undefined;
    return {key:cut(key,400),kind,...(project ? {project} : {}),...(session ? {session} : {}),title:cut(title.trim() || "알림",200),
        ...(text?.trim() ? {text:cut(text.trim(),8000)} : {}),...(offered ? {choices:offered} : {}),...(reply ? {reply} : {}),source:{feature:source.feature,id:source.id}};
}
export const needsAnswer = (n: Notice) => n.state === "open" && Boolean(n.choices?.length || n.reply);
/** Waits for the user: an open question, a problem nobody has looked at, or an answer that got stuck. */
export const needsAttention = (n: Notice) => needsAnswer(n) || n.state === "unconfirmed"
    || !n.read && (n.state === "undelivered" || n.state === "open" && n.kind !== "completed");

/** Ends a notice and removes what only its receiver needed. */
export function finish(n: Notice, state: "delivered" | "undelivered" | "closed") {
    n.state = state;
    delete n.text;
    delete n.choices;
    if (n.answer) delete n.answer.text;
}
/** Drops the oldest finished notices. Open questions and undelivered answers stay. */
export function prune(notices: Notice[]) {
    const finished = notices.filter(n => ["delivered","undelivered","closed"].includes(n.state) || n.state === "open" && n.read && !needsAnswer(n));
    const surplus = new Set(finished.slice(0,Math.max(0,finished.length - keptFinished)));
    for (let i = notices.length - 1; surplus.size && i >= 0; i--) if (surplus.delete(notices[i])) notices.splice(i,1);
}
