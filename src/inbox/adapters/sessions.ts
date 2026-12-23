import { z } from "zod";
import { isMainAgent, sessionWords } from "../../agent/domain/index.js";
import { jsonStore } from "../../server/adapters/json-store.js";
import type { ServerEvent } from "../../server/application/events.js";
import type { FeatureContext } from "../../server/presentation/feature.js";
import type { Inbox } from "../application/index.js";
import { endKey } from "./agents.js";

type Listed = Awaited<ReturnType<FeatureContext["sessions"]["list"]>>["sessions"][number];
type Hosted = Extract<Listed,{source: "ccc"}>;
/** A session that still counts as running although its end was reported is one that CCC lost sight of. */
const wordsOf = ({state,exitCode,refs:{runtime},completed}: Hosted) => sessionWords({state:state === "running" ? "unknown" : state,exitCode,runtime,completed});

/** Tells about sessions that broke down or got lost, also while no server ran. Sessions the user ended are no news.
 *  `active` is false once this server ends: its successor compares again. */
export function sessionNotices(inbox: Inbox, context: FeatureContext, active: () => boolean) {
    const {sessions,projects,report} = context;
    /** Sessions that ran when this was last written. */
    const running = jsonStore<{project: string; id: string}[]>({file:"inbox/sessions.json",version:1,schema:z.array(z.object({project:z.string(),id:z.string()})),initial:() => []});
    const hosted = async (project: string) => (await sessions.list(project)).sessions.filter((s): s is Hosted => s.source === "ccc");

    /** The user agreed to end these together with their container. That is no failure. */
    const agreed = new Set<string>();
    /** Ends that could not be judged yet. */
    const undecided = new Map<string,() => void>();
    const forget = (id: string) => running.update(list => { const at = list.findIndex(s => s.id === id); if (at >= 0) list.splice(at,1); });

    function tell(kind: "failed" | "unknown", project: string | undefined, id: string, title: string) {
        const key = endKey(id);
        if (!inbox.list().some(n => n.key === key)) inbox.raise({key,kind,...(project ? {project} : {}),session:id,title,source:{feature:"session",id}});
    }
    const lost = (project: string | undefined, id: string, s?: Hosted) => s && isMainAgent(s) ? undefined
        : tell("unknown",project,id,(s?.title ?? "세션") + " · " + (s ? wordsOf(s) : sessionWords({state:"unknown"})).label);
    /** A job has its own notice. */
    function broken(project: string, s: Hosted) {
        const {mark,label} = wordsOf(s);
        if (mark === "failed" && s.mode !== "pipe" && !isMainAgent(s)) tell("failed",project,s.id,s.title + " · " + label);
    }
    /** The session stays in the saved list until its notice is stored or not needed. If this server ends before, the next one compares it. */
    async function ended(project: string | undefined, id: string, known: boolean, failed: boolean) {
        if (known && (!failed || !project)) return forget(id);
        let list: Hosted[] | undefined;
        try { list = project ? await hosted(project) : undefined; } catch (error) { if (known) throw error; }
        if (!active()) return;
        // A session the user ended is no longer listed.
        const s = list?.find(item => item.id === id);
        if (known) { if (s && project) broken(project,s); }
        else if (!list || s && s.mode !== "pipe") lost(project,id,s);
        forget(id);
    }
    return {
        event({type,project,session,data}: ServerEvent) {
            if (type === "environment.ending" && Array.isArray(data?.sessions)) for (const id of data.sessions) agreed.add(String(id));
            // The container and its sessions go on. From now on their end is news again.
            if (type === "environment.changed" && data?.state === "failed") agreed.clear();
            if (!session || type !== "session.started" && type !== "session.ended") return;
            if (type === "session.started") { if (project) running.update(list => { if (!list.some(s => s.id === session)) list.push({project,id:session}); }); return; }
            if (agreed.delete(session)) return forget(session);
            const judge = () => void ended(project,session,data?.known !== false,Boolean(data?.exitCode)).then(() => { undecided.delete(session); },
                error => { if (!undecided.has(session)) report(error); undecided.set(session,judge); });
            judge();
        },
        /** The list could not be read or the notice not be stored. */
        retry() { for (const judge of undecided.values()) judge(); },
        /** What became of the sessions of the last server. */
        async start() {
            const before = running.read(), now: {project: string; id: string}[] = [];
            for (const {id:project} of projects.list(true)) {
                const own = before.filter(s => s.project === project);
                try {
                    const list = await hosted(project);
                    if (!active()) return;
                    for (const {id} of own) {
                        const s = list.find(item => item.id === id);
                        if (s?.state === "exited") broken(project,s);
                        else if (s && s.state !== "running" && s.mode !== "pipe") lost(project,id,s);
                    }
                    now.push(...list.filter(s => s.state === "running").map(s => ({project,id:s.id})));
                } catch (error) { now.push(...own); report(error); } // compared by the next server
            }
            if (active()) running.update(list => { const added = list.filter(s => !before.some(b => b.id === s.id) && !now.some(n => n.id === s.id)); list.splice(0,list.length,...now,...added); });
        },
    };
}
