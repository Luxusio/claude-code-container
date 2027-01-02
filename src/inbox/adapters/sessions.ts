import { z } from "zod";
import { isMainAgent, sessionWords } from "../../agent/domain/index.js";
import { jsonStore } from "../../server/adapters/json-store.js";
import type { ServerEvent } from "../../server/application/events.js";
import type { FeatureContext } from "../../server/presentation/feature.js";
import type { Inbox } from "../application/index.js";
import { endKey } from "../../server/presentation/services.js";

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
    const agreed = new Map<string,{project?: string}>();
    /** Looks for the sessions that an agreement no longer covers, by project. Until then nobody can judge their end. */
    const looks = new Map<string,Promise<void>>();
    /** The container was not ended after all, or nobody knows. From now on the end of its sessions that still run is news again. */
    async function goesOn(project: string, {checkout,profile}: Record<string,unknown>) {
        const since = Date.now();
        const before = new Map([...agreed].filter(([,by]) => by.project === project));
        if (!before.size) return;
        for (const s of await hosted(project)) {
            const isThere = (s.state === "running" || (s.endedAt ?? Infinity) >= since) && (checkout === undefined || s.refs.cwdRef === checkout) && (s.refs.profile ?? "default") === (profile ?? "default");
            // The user may have agreed again meanwhile.
            if (isThere && before.has(s.id) && agreed.get(s.id) === before.get(s.id)) agreed.delete(s.id);
        }
    }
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
            if (type === "environment.ending" && Array.isArray(data?.sessions)) for (const id of data.sessions) agreed.set(String(id),{project});
            if (type === "environment.changed" && project && (data?.state === "failed" || data?.state === "unconfirmed")) {
                const look: Promise<void> = goesOn(project,data).catch(report).finally(() => { if (looks.get(project) === look) looks.delete(project); });
                looks.set(project,look);
            }
            if (!session || type !== "session.started" && type !== "session.ended") return;
            // The user goes on with the conversation, so nothing is left to do about the end of the earlier session.
            if (type === "session.started" && typeof data?.resumeOf === "string") inbox.close(endKey(data.resumeOf));
            if (type === "session.started") { if (project) running.update(list => { if (!list.some(s => s.id === session)) list.push({project,id:session}); }); return; }
            const look = project === undefined ? undefined : looks.get(project);
            if (!look && agreed.delete(session)) return forget(session);
            const judge = () => void (async () => {
                await look;
                return agreed.delete(session) ? forget(session) : ended(project,session,data?.known !== false,Boolean(data?.exitCode));
            })().then(() => { undecided.delete(session); },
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
