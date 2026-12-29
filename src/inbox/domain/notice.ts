/** `unknown`: something ended and nobody can tell how. It is not a failure, because its changes may be there. */
export type NoticeKind = "question" | "approval" | "conflict" | "limit" | "completed" | "failed" | "unknown";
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
    /** Only of the automations: what it is about, so that the page opens exactly this. */
    about?: {automation?: string; run?: string};
    /** The session that caused it on behalf of `session`, or the plugin that sent it. One origin cannot push the notices of others out. */
    origin?: string;
    at: number;
    /** Grows with every change of the question, so an answer to an earlier wording is refused. */
    revision: number;
    read: boolean;
    state: NoticeState;
    /** The text is removed after delivery. */
    answer?: {request: string; choice?: string; text?: string};
}
export type Incoming = Pick<Notice, "key" | "kind" | "project" | "session" | "title" | "text" | "choices" | "reply" | "source" | "about" | "origin">;
export interface Answer { notice: string; id: string; choice?: string; text?: string }

export const maximumOpen = 1000;
/** The longest answer that a session takes. */
export const maximumAnswer = 8192;
const keptFinished = 300, keptUnread = 700, keptOfOrigin = 20, finishedOfOrigin = 100;
const approval: Choice[] = [{id:"approve",label:"승인"},{id:"reject",label:"거절"}];

const cut = (text: string, length: number) => text.length > length ? text.slice(0,length - 1) + "…" : text;
/** Notices come from many places. Oversized text is shortened, never refused. */
export function normalized(notice: Incoming): Incoming {
    const {key,kind,project,session,title,text,choices,reply,source,about,origin} = notice;
    const offered = choices?.length ? choices.slice(0,20).map(c => ({id:c.id,label:cut(c.label,200)})) : kind === "approval" && !reply ? approval : undefined;
    return {key:cut(key,400),kind,...(project ? {project} : {}),...(session ? {session} : {}),title:cut(title.trim() || "알림",200),
        ...(text?.trim() ? {text:cut(text.trim(),8000)} : {}),...(offered ? {choices:offered} : {}),...(reply ? {reply} : {}),source:{feature:source.feature,id:source.id},...(about ? {about} : {}),...(origin ? {origin} : {})};
}
export const needsAnswer = (n: Notice) => n.state === "open" && Boolean(n.choices?.length || n.reply);
/** Waits for the user: an open question, a problem or the result of an automation nobody has looked at, or an answer that got stuck. */
export const needsAttention = (n: Notice) => needsAnswer(n) || n.state === "unconfirmed"
    || !n.read && (n.state === "undelivered" || n.state === "open" && (n.kind !== "completed" || n.source.feature === "automation"));

/** Ends a notice and removes what only its receiver needed. */
export function finish(n: Notice, state: "delivered" | "undelivered" | "closed") {
    n.state = state;
    delete n.text;
    delete n.choices;
    if (n.answer) delete n.answer.text;
}
/** Drops the oldest notices that need no answer, read or not. Open questions and answers on their way stay. */
export function prune(notices: Notice[]) {
    const oldest = (list: Notice[], kept: number) => list.slice(0,Math.max(0,list.length - kept));
    const settled = (n: Notice) => ["delivered","undelivered","closed"].includes(n.state) || n.state === "open" && !needsAnswer(n) && (n.read || n.kind === "completed");
    const surplus = new Set<Notice>();
    /** First the surplus of each origin, so that what is left of the space belongs to all. */
    const limit = (list: Notice[], ofOrigin: number, ofAll: number) => {
        const origins = new Map<string,Notice[]>();
        for (const n of list) if (n.origin) origins.set(n.origin,[...origins.get(n.origin) ?? [],n]);
        for (const own of origins.values()) for (const n of oldest(own,ofOrigin)) surplus.add(n);
        for (const n of oldest(list.filter(n => !surplus.has(n)),ofAll)) surplus.add(n);
    };
    limit(notices.filter(settled),finishedOfOrigin,keptFinished);
    limit(notices.filter(n => n.state === "open" && !needsAnswer(n) && !settled(n)),keptOfOrigin,keptUnread);
    for (let i = notices.length - 1; surplus.size && i >= 0; i--) if (surplus.delete(notices[i])) notices.splice(i,1);
}
