import type { AgentReports } from "../../server/presentation/feature.js";
import { sessionWords } from "../../agent/domain/index.js";
import { ServerError } from "../../server/adapters/errors.js";
import type { Inbox } from "../application/index.js";
import type { Incoming } from "../domain/index.js";

type Reported = ReturnType<AgentReports["registry"]["notifications"]>[number];
const labels = {claude:"Claude",codex:"Codex",antigravity:"Antigravity"};
const kinds = {input:"question",conflict:"conflict",limit:"limit",failed:"failed",completed:"completed",cancelled:"completed"} as const;
const titles = {input:"에서 답변을 기다립니다",conflict:"에서 충돌을 알렸습니다",limit:"에서 한도에 도달했습니다"};
type Question = keyof typeof titles;
const asks = (kind: Reported["kind"]): kind is Question => kind in titles;
const feature = "agent";
/** A session ends once, whoever reports it first. */
export const endKey = (session: string) => "ended:" + session;

/** Connects the questions of running agents, which their coordinator only keeps in memory, with the stored inbox.
 *  `runs` asks who holds the terminals. Undefined: nobody can tell now. */
export function agentNotices(inbox: Inbox, agents: () => AgentReports[], runs: (project: string, session: string) => Promise<boolean | undefined>) {
    /** Notices of the coordinators that were handled. They live as long as this server. */
    const seen = new Set<string>();
    /** What the coordinators said when it was last compared with the stored notices. */
    let compared = "";
    /** Projects whose open questions were given back, with the way to stop listening to them. */
    const restored = new Map<string,() => void>();
    const waiting = new Map<string,{project: string; session: string; id: string; fail(error: Error): void}>();
    /** Open questions of sessions that their coordinator does not know. */
    const orphans = new Map<string,{key: string; project: string; session: string}>();
    const at = (project?: string) => agents().find(a => a.project === project)?.registry;
    const working = (project: string, session?: string) => at(project)?.list().some(s => s.id === session && (s.phase === "open" || s.phase === "running"));
    const delivered = (state: string | undefined) => state === "received" || state === "processed" || state === "failed";
    const mine = () => inbox.list().filter(n => n.source.feature === feature);
    const kindOf = (kind: string) => kind === "question" ? "input" as const : kind as "conflict" | "limit";

    function restore({project,registry}: AgentReports) {
        const unfinished = mine().filter(n => n.project === project && n.session && (n.state === "open" && asks(kindOf(n.kind)) || ["answered","delivering","unconfirmed"].includes(n.state)));
        for (const n of unfinished) seen.add(n.source.id);
        registry.restore(unfinished.filter(n => n.state === "open").map(n => ({id:n.source.id,session:n.session!,kind:kindOf(n.kind),text:n.text ?? "",at:n.at})));
        restored.set(project,registry.watch(n => tell(project,n)));
    }
    function tell(project: string, n: Reported) {
        if (seen.has(n.id)) return;
        add(project,n);
        seen.add(n.id);
    }
    function add(project: string, n: Reported) {
        const ended = !asks(n.kind);
        if (n.status !== "new" || ended && inbox.list().some(old => old.key === endKey(n.session))) return;
        // Failures of the work one session delegates count together.
        const job = ended ? at(project)?.list().find(s => s.id === n.session) : undefined, origin = job?.parent;
        // The coordinator has no kind of its own for this. Told as a failure, the user might start the job again.
        const unknown = job?.phase === "unknown";
        // Whether its process is gone is another question than what came of it.
        const words = sessionWords({state:unknown && !job.over ? "unknown" : "exited",job:true,phase:unknown ? "unknown" : n.kind});
        const title = labels[n.provider] + (asks(n.kind) ? titles[n.kind] : " 작업 · " + words.label);
        const incoming: Incoming = {key:ended ? endKey(n.session) : "agent:" + n.id,kind:unknown ? "unknown" : kinds[n.kind],project,session:n.session,title,
            ...(n.text ? {text:n.text} : {}),...(asks(n.kind) && n.provider !== "antigravity" && !n.own ? {reply:true,...(n.choices ? {choices:n.choices} : {})} : {}),source:{feature,id:n.id},...(origin ? {origin} : {})};
        inbox.raise(incoming);
    }
    function poll() {
        const hosted = agents().map(host => ({...host,reported:host.registry.notifications()}));
        const news = JSON.stringify(hosted.map(({project,reported}) => [project,reported.map(n => [n.id,n.status])]));
        const fresh = hosted.filter(host => !restored.has(host.project));
        for (const host of fresh) restore(host);
        if (fresh.length || news !== compared) {
            compare(fresh.length ? hosted.map(host => ({...host,reported:host.registry.notifications()})) : hosted);
            // Only now: what could not be stored is tried again.
            compared = news;
        }
        passOn();
    }
    /** Brings the stored notices in line with what the coordinators say. */
    function compare(hosted: (AgentReports & {reported: Reported[]})[]) {
        const stored = new Map(mine().filter(n => n.state === "open").map(n => [n.source.id,n]));
        for (const host of hosted) {
            const {reported} = host;
            for (const n of reported.reverse()) {
                if (!seen.has(n.id)) tell(host.project,n);
                // Answered through another view of the same coordinator, or the session ended.
                else if (n.status !== "new" && asks(n.kind) && stored.has(n.id)) inbox.close(stored.get(n.id)!.key);
            }
            for (const n of stored.values()) {
                if (n.project !== host.project || !asks(kindOf(n.kind)) || reported.some(r => r.id === n.source.id)) continue;
                // The session ended while no server ran, so nobody closed its question. A coordinator that lost its records does not know that.
                if (host.registry.list().some(s => s.id === n.session)) inbox.close(n.key);
                else orphans.set(n.key,{key:n.key,project:host.project,session:n.session!});
            }
        }
    }
    /** Closes only what surely ended. The user can still read any other question and answer it in the terminal.
     *  Nobody else tells the end of such a session, so its question is looked at until it is no longer open. */
    async function settle() {
        const isOpen = (key: string) => inbox.list().some(n => n.key === key && n.state === "open");
        for (const [key,{project,session}] of [...orphans]) {
            const running = isOpen(key) ? await runs(project,session) : undefined;
            if (running === false && isOpen(key)) inbox.close(key);
            if (!isOpen(key)) orphans.delete(key);
        }
    }
    /** Answers that wait for their session. */
    function passOn() {
        for (const [notice,{project,session,id,fail}] of waiting) {
            const registry = at(project), ended = !working(project,session), state = registry?.delivery(id);
            if (!registry || !ended && state !== "undeliverable" && state !== "unconfirmed") continue;
            waiting.delete(notice);
            // Its CLI fetched the answer, but nobody knows whether it was read. Without that, and with the session open, it is sent again.
            fail(state === "unconfirmed" ? new ServerError("unconfirmed","It is not known whether the session read the answer.")
                : ended ? new ServerError("gone","The session ended before it read the answer.") : new Error("An answer waited too long and is sent again."));
        }
    }
    inbox.onAnswer(feature,(answer,confirm) => new Promise<void>((done,fail) => {
        const notice = inbox.list().find(n => n.id === answer.notice);
        const project = notice?.project, session = notice?.session;
        if (!notice || !project || !session) return fail(new ServerError("gone","The question no longer exists."));
        const registry = at(project);
        if (!registry) return fail(new Error("The coordinator of this project is not available yet."));
        if (delivered(registry.delivery(answer.id))) { confirm(); return done(); }
        if (!working(project,session)) return fail(new ServerError("gone","The session ended before it read the answer."));
        let settled = false;
        try {
            // Known again after a restart. An open question is left as it is.
            registry.restore([{id:answer.id,session,kind:kindOf(notice.kind),text:"",at:notice.at}]);
            registry.respond(answer.id,[answer.choice,answer.text].filter(Boolean).join("\n"),() => { confirm(); settled = true; waiting.delete(answer.notice); done(); });
            if (!settled) waiting.set(answer.notice,{project,session,id:answer.id,fail});
        } catch (error) { fail((error as {code?: string}).code === "ended" ? new ServerError("gone",(error as Error).message) : error as Error); }
    // A pickup is stored before it counts. The coordinator recognises an answer that it still holds.
    }),answer => {
        const project = inbox.list().find(n => n.id === answer.notice)?.project;
        if (!project) return "not-done";
        const registry = at(project);
        if (!registry) throw new Error("The coordinator of this project is not available yet.");
        const state = registry.delivery(answer.id);
        return state === "unconfirmed" ? undefined : delivered(state) ? "done" : "not-done";
    });
    return {
        /** Questions and ends of jobs are stored at once. This finds what was missed: other views, ended sessions, new projects. */
        poll,
        /** Repeats for questions whose session still runs or could not be looked up. */
        settle,
        stop() { for (const unwatch of restored.values()) unwatch(); restored.clear(); },
        /** Keeps the coordinator from waiting for a question the user has put aside. */
        acknowledge(project: string | undefined, id: string) {
            try { at(project)?.respond(id); } catch { /* Already handled there. */ }
        },
        result: (project: string | undefined, session: string | undefined) => {
            const registry = at(project);
            if (!registry || !session || !registry.list().some(s => s.id === session)) return undefined;
            return registry.result(undefined,session).result;
        },
    };
}
