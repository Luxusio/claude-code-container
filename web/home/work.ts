import type { Wait } from "../../src/automation/domain/run.js";
import type { PanelModule } from "../app/contract";
import { sessionState, workTexts, type Helper, type ShownSession, type Work } from "../app/labels";
import { createReading } from "../app/reading";
import { archived, treeRows, waits, type TreeSession } from "../app/tree";
import { runRow } from "../automation/parts/run";
import { h } from "../ui/element";
import { row } from "../ui/molecules/layout";

export type RunningSession = ShownSession & TreeSession & {project: string; projectName?: string; subagents?: Helper[]};
interface OpenRun { id: string; name: string; status: string; wait?: Wait; createdAt: number }

const works = (s: RunningSession) => (s.state === "running" || s.state === "unknown") && !archived(s);
/** The rows of the list on the left in which something runs, whoever waits for the user first, then the newest. What agents started is
 *  only counted, also below a session that has ended. */
export function shownSessions(sessions: RunningSession[]) {
    const asks = (s: RunningSession, below: Work) => Number(waits(s) || below.waiting > 0);
    return treeRows(sessions).active.flatMap(({session,work}) => session && (works(session) || work.running) ? [{session,below:work}] : [])
        .sort((a,b) => asks(b.session,b.below) - asks(a.session,a.below) || (b.session.createdAt ?? 0) - (a.session.createdAt ?? 0));
}

export const mount: PanelModule["mount"] = (root, app) => {
    const problem = h("div"), list = h("div"), reading = createReading(app);
    root.replaceChildren(h("header",{},h("h2",{},"지금 하는 일")),problem,list);
    reading.reader({of:() => "all",place:problem,events:["session.*","project.*","agent.*","automation.run"],every:15000,
        async read(_all,signal) {
            const [{rows},{runs}] = await Promise.all([app.request<{rows: RunningSession[]}>("dashboardQuery",{query:"running"},signal),
                app.request<{runs: OpenRun[]}>("automationRuns",{open:true,limit:50},signal)]);
            return {sessions:shownSessions(rows),runs};
        },
        draw(now) {
            if (!now) return list.replaceChildren();
            const sessions = now.sessions.map(({session:s,below}) => {
                const {label,tone} = sessionState(s);
                return row({title:s.title,tone:below.waiting ? "wait" : tone,detail:[label,s.projectName,...(below.running ? Object.values(workTexts(below)) : [])].filter(Boolean).join(" · "),
                    data:{session:s.id},open:() => app.select({project:s.project,session:s.id})});
            });
            const runs = now.runs.map(({id,name,status,wait,createdAt}) => runRow({title:name,status,wait,at:createdAt,open:() => app.open("automation",{run:id})}));
            const rows = [...sessions,...runs];
            list.replaceChildren(...(rows.length ? rows : [h("p",{class:"ui-quiet"},"실행 중인 세션이나 자동화가 없습니다.")]));
        }});
    return reading.panel({dispose() { root.replaceChildren(); }});
};
