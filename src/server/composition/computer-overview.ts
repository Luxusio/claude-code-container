import { createHash } from "node:crypto";
import { isMainAgent } from "../../agent/domain/index.js";
import type { Mark, Overview } from "../../computer/domain/index.js";
import { family, homeOf } from "../../project/domain/home.js";
import type { Projects } from "../../project/application/projects.js";
import type { Events } from "../application/events.js";
import type { Sessions } from "./sessions.js";

const settleMs = 250;
/** What another computer shows of this one in its side bar. */
export function computerOverview({projects,sessions,events,name}: {projects: Pick<Projects,"shown" | "look">; sessions: Pick<Sessions,"list">; events: Events; name(): string}) {
    type Listed = Awaited<ReturnType<Sessions["list"]>>["sessions"][number];
    const over = (s: Listed) => "completed" in s && s.completed || "closed" in s && s.closed !== undefined;
    const markOf = (list: Listed[]): Mark | undefined => {
        const live = list.filter(s => s.state === "running" && !over(s)).map(s => "activity" in s ? s.activity?.state : undefined);
        return live.includes("waiting") ? "waiting" : live.includes("working") ? "working" : undefined;
    };
    const marked = (mark: Mark | undefined) => mark ? {mark} : {};
    async function look(): Promise<{mark: string; overview: Overview}> {
        await projects.look();
        const all = projects.shown(), lists = new Map(await Promise.all(all.map(async p => [p.id,(await sessions.list(p.id).catch(() => ({sessions:[]}))).sessions as Listed[]] as const)));
        const overview: Overview = {name:name(),
            // Those that were made for another working tree of a repository stand with it, as in the side bar here.
            projects:all.filter(p => { const home = homeOf(p,all); return !p.loose && (!("project" in home) || home.project === p); }).map(p => ({id:p.id,name:p.name,
                ...marked(markOf(family(p.id,all).flatMap(id => lists.get(id) ?? []))),...(p.checkouts.some(c => c.state === "ready") ? {} : {missing:true as const})})),
            recent:all.filter(p => p.loose).flatMap(p => (lists.get(p.id) ?? []).filter(s => s.source === "ccc" && s.state === "running" && !over(s) && s.origin !== "agent" && !isMainAgent(s))
                .map(s => ({project:p.id,id:s.id,title:s.title,...marked(markOf([s]))}))).reverse()};
        return {mark:createHash("sha256").update(JSON.stringify(overview)).digest("base64url"),overview};
    }
    /** One look for all that ask meanwhile. */
    let looking: Promise<{mark: string; overview: Overview}> | undefined;
    const now = () => looking ??= look().finally(() => { looking = undefined; });
    return async (known: string, wait: number, signal: AbortSignal) => {
        const end = Date.now() + wait;
        for (;;) {
            let happened = false, wake: (() => void) | undefined;
            const off = events.subscribe(() => { happened = true; wake?.(); });
            try {
                const found = await now();
                if (found.mark !== known || Date.now() >= end || signal.aborted) return found;
                if (!happened) await new Promise<void>(done => {
                    const timer = setTimeout(done,end - Date.now());
                    timer.unref();
                    wake = () => { clearTimeout(timer); done(); };
                    signal.addEventListener("abort",wake,{once:true});
                });
            } finally { off(); }
            // Several things happen at once, such as a start and its first activity.
            if (!signal.aborted) await new Promise(done => { setTimeout(done,Math.max(0,Math.min(settleMs,end - Date.now()))).unref(); });
        }
    };
}
