import { z } from "zod";
import { jsonStore } from "../../server/adapters/json-store.js";
import type { ServerEvent } from "../../server/application/events.js";
import type { FeatureContext } from "../../server/presentation/feature.js";
import type { Inbox } from "../application/index.js";
import { endKey } from "./agents.js";

type Listed = Awaited<ReturnType<FeatureContext["sessions"]["list"]>>["sessions"][number];
type Hosted = Extract<Listed,{source: "ccc"}>;
/** Ctrl+C is the user's own way to end a CLI. */
const interrupted = 130;

/** Tells about sessions that broke down or got lost, also while no server ran. Sessions the user ended are no news.
 *  `active` is false once this server ends: its successor compares again. */
export function sessionNotices(inbox: Inbox, context: FeatureContext, active: () => boolean) {
    const {sessions,projects,report} = context;
    /** Sessions that ran when this was last written. */
    const running = jsonStore<{project: string; id: string}[]>({file:"inbox/sessions.json",version:1,schema:z.array(z.object({project:z.string(),id:z.string()})),initial:() => []});
    const hosted = async (project: string) => (await sessions.list(project)).sessions.filter((s): s is Hosted => s.source === "ccc");

    function tell(project: string | undefined, id: string, title: string) {
        const key = endKey(id);
        if (!inbox.list().some(n => n.key === key)) inbox.raise({key,kind:"failed",...(project ? {project} : {}),session:id,title,source:{feature:"session",id}});
    }
    const lost = (project: string | undefined, id: string) => tell(project,id,"세션의 종료 상태를 확인하지 못했습니다");
    /** A shell passes on the result of its last command, and a job has its own notice. */
    function broken(project: string, s: Hosted) {
        const {exitCode,refs,mode,completed,title} = s;
        if (exitCode && exitCode !== interrupted && refs.runtime !== "shell" && mode !== "pipe" && !completed) tell(project,s.id,title + " 세션이 오류로 끝났습니다 (종료 코드 " + exitCode + ")");
    }
    async function ended(project: string | undefined, id: string, known: boolean, failed: boolean) {
        if (known && !failed) return;
        // A session the user ended is no longer listed.
        const list = project ? await hosted(project).catch(() => undefined) : undefined, s = list?.find(item => item.id === id);
        if (!active()) return;
        if (known) { if (s && project) broken(project,s); }
        else if (!list || s && s.mode !== "pipe") lost(project,id);
    }
    return {
        event({type,project,session,data}: ServerEvent) {
            if (!session || type !== "session.started" && type !== "session.ended") return;
            running.update(list => {
                const at = list.findIndex(s => s.id === session);
                if (type === "session.started") { if (project && at < 0) list.push({project,id:session}); } else if (at >= 0) list.splice(at,1);
            });
            if (type === "session.ended") void ended(project,session,data?.known !== false,Boolean(data?.exitCode)).catch(report);
        },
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
                        else if (s && s.state !== "running" && s.mode !== "pipe") lost(project,id);
                    }
                    now.push(...list.filter(s => s.state === "running").map(s => ({project,id:s.id})));
                } catch (error) { now.push(...own); report(error); } // compared by the next server
            }
            if (active()) running.update(list => { const added = list.filter(s => !before.some(b => b.id === s.id) && !now.some(n => n.id === s.id)); list.splice(0,list.length,...now,...added); });
        },
    };
}
