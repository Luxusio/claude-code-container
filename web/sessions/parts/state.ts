import { sessionWords, type SessionFacts } from "../../../src/agent/domain/index.js";
import type { Origin } from "../../../src/terminal/domain/index.js";

/** What the parts have to know about a session. The list of the page gives it. */
export interface ShownSession {
    id: string;
    source: "ccc" | "external";
    title: string;
    label?: string;
    activity?: {state: NonNullable<SessionFacts["activity"]>; since: number};
    closed?: number;
    mode?: "pty" | "pipe";
    state: SessionFacts["state"];
    exitCode?: number;
    completed?: boolean;
    createdAt?: number;
    origin?: Origin;
    pinned?: boolean;
    refs: {runtime: string};
    agent?: {phase: string; job?: boolean; queued: number};
}
/** A folder that is not the main one of its project. */
export interface Place { icon: "git" | "folder"; text: string; branch?: string; tip: string }
export interface Helper { id: string; type: string; state: "running" | "ended" }
/** Sessions and helpers below a session, at any depth, that still run, and how many of them wait for the user. */
export interface Work { running: number; waiting: number }

export const runtimes: Record<string,string> = {shell:"Shell",claude:"Claude",codex:"Codex",antigravity:"Antigravity",gemini:"Gemini",opencode:"OpenCode"};
/** A finished job is still listed after the terminal owner dropped it, but then without a mode. */
export const isJob = (s: ShownSession) => s.agent?.job ?? s.mode === "pipe";
/** Its words, wherever it is shown. */
export const sessionState = (s: ShownSession) => sessionWords({state:s.state,phase:s.agent?.phase,job:isJob(s),exitCode:s.exitCode,
    runtime:s.refs.runtime,completed:s.completed,activity:s.activity?.state,outside:s.source === "external"});
/** Of a conversation that is open in a program outside of CCC. */
export const openElsewhere = (runtime: string) => sessionWords({state:"running",job:false,runtime,outside:true}).label;
/** The name first. Tool and number are the second part, unless they are all that is known. */
export function nameOf(s: Pick<ShownSession,"title" | "label">): {name: string; tool?: string} {
    const tool = s.label ?? s.title, ending = " · " + tool;
    if (s.title === tool) return {name:tool};
    return {name:s.title.endsWith(ending) ? s.title.slice(0,-ending.length) : s.title,tool};
}
/** How long ago, as short as the end of a row allows. */
export function shortAgo(since: number, now = Date.now()): string {
    const minutes = Math.max(0,Math.floor((now - since) / 60_000)), hours = Math.floor(minutes / 60), days = Math.floor(hours / 24);
    return days ? days + "일" : hours ? hours + "시간" : minutes ? minutes + "분" : "방금";
}
/** A plugin names its own runtimes. */
export const toolName = (runtime: string) => Object.hasOwn(runtimes,runtime) ? runtimes[runtime] : runtime;
/** A conversation without a name of its own is told from the others by its tool and day. */
export function talkName({title,runtime,at}: {title?: string; runtime: string; at: number}) {
    const day = new Date(at);
    return title ?? toolName(runtime) + " 대화 " + (day.getMonth() + 1) + "월 " + day.getDate() + "일";
}
/** `query` in small letters. A session is known by its name, by what the tree shows beside it, and by its id. */
export const found = (s: ShownSession, query: string) =>
    [s.title,s.label,runtimes[s.refs.runtime] ?? "플러그인",s.id].filter(Boolean).join(" ").toLowerCase().includes(query);

/** What goes on below a session, and how much of it waits for the user. */
export const workTexts = ({running,waiting}: Work) => ({running:running ? "하위 작업 " + running : "하위 작업",
    waiting:waiting ? sessionWords({state:"running",activity:"waiting"}).label + " " + waiting : ""});
