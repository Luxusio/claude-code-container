import { basename } from "node:path";
import { ServerError } from "../../server/adapters/errors.js";
import type { FeatureContext } from "../../server/presentation/feature.js";
import type { UsageRow } from "../../server/presentation/services.js";
import { buildGraph, type GraphCheckout, type GraphSession, type Query } from "../domain/index.js";

export interface QueryRequest { query: Query; project?: string; limit: number }
const usageAge = 60000, summaryAge = 3000, together = 6;
const missing = (what: string) => new ServerError("unavailable",what);

/** Reads for widgets and the graph. Nothing here writes, starts or calls a model. */
export function dashboardQueries(context: FeatureContext) {
    const {projects,sessions,services} = context;
    let usage: {until: number; rows: Promise<UsageRow[]>; at: number} | undefined;
    const summaries = new Map<string,{until: number; value: Promise<unknown>}>();
    const chosen = (project?: string) => projects.list().filter(p => !project || p.id === project);

    async function all(project?: string) {
        const list = await Promise.all(chosen(project).map(async p => (await sessions.list(p.id)).sessions.map(s => ({project:p,session:s}))));
        return list.flat();
    }
    async function rows(project?: string) {
        const reported = new Map((context.agents?.() ?? []).flatMap(a => a.registry.list().map(s => [s.id,s.subagents] as const)));
        return (await all(project)).map(({project:p,session:s}) => {
            const refs = s.refs, phase = s.agent?.phase;
            // A CLI that ended or broke down reports no end of its helpers. They were part of its process.
            const helpers = s.state === "unknown" ? undefined : s.state === "running" ? reported.get(s.id) : reported.get(s.id)?.map(helper => ({...helper,state:"ended" as const}));
            const job = "mode" in s ? s.mode === "pipe" : s.agent?.job ?? false;
            return {id:s.id,project:p.id,projectName:p.name,title:s.title,runtime:refs.runtime,state:s.state,phase,job,exitCode:"exitCode" in s ? s.exitCode : undefined,external:s.source === "external",
                completed:"completed" in s ? s.completed : false,createdAt:"createdAt" in s ? s.createdAt : undefined,parent:s.parent,forkOf:s.forkOf,peers:s.agent?.peers ?? [],
                checkouts:"checkouts" in refs ? refs.checkouts : [],...(helpers ? {subagents:helpers} : {}),...(s.activity ? {activity:s.activity} : {})};
        });
    }
    /** Every session that may still run, with those it came from: who started a session decides whether it is shown by itself. */
    async function running(project?: string) {
        const found = await all(project), known = new Map(found.map(f => [f.session.id,f])), wanted = new Set<string>();
        for (const {session} of found) if (session.state === "running" || session.state === "unknown")
            for (let id: string | undefined = session.id; id !== undefined && known.has(id) && !wanted.has(id); id = known.get(id)!.session.parent) wanted.add(id);
        return found.filter(f => wanted.has(f.session.id)).map(({project:p,session:s}) => ({...s,project:p.id,...(p.loose ? {} : {projectName:p.name})}));
    }
    async function graph(project?: string) {
        const checkouts: GraphCheckout[] = chosen(project).flatMap(p => {
            const repositories = services.repositories?.list(p.id) ?? [];
            return p.checkouts.map(c => ({id:c.id,project:p.id,name:basename(c.path),path:c.path,repository:repositories.find(r => r.checkouts.includes(c.id))?.name}));
        });
        const found: GraphSession[] = (await rows(project)).map(({projectName:_name,createdAt:_at,forkOf,...s}) => ({...s,parent:s.parent ?? forkOf}));
        return buildGraph(found,checkouts,(context.agents?.() ?? []).flatMap(a => a.registry.exchanges()));
    }
    /** Several widgets may ask at once. Git is started once per checkout. */
    function summary(project: string, checkout: string) {
        const key = project + "/" + checkout, now = Date.now(), known = summaries.get(key);
        if (known && known.until > now) return known.value as ReturnType<NonNullable<typeof services.git>["summary"]>;
        const value = services.git!.summary(project,checkout);
        summaries.set(key,{until:now + summaryAge,value});
        value.catch(() => summaries.delete(key));
        return value;
    }
    async function changed(project: string | undefined, limit: number) {
        if (!services.git) throw missing("Git 기능을 사용할 수 없습니다.");
        const targets = chosen(project).flatMap(p => {
            const repositories = services.repositories?.list(p.id) ?? [];
            return p.checkouts.map(c => ({project:p.id,projectName:p.name,checkout:c.id,state:c.state,name:repositories.find(r => r.checkouts.includes(c.id))?.name ?? basename(c.path),folder:basename(c.path)}));
        });
        const found = new Map<number,object>();
        let failed = 0, checked = 0;
        const queue = targets.entries();
        await Promise.all(Array.from({length:together},async () => {
            for (const [i,{state,...t}] of queue) {
                if (state !== "ready") { failed++; continue; }
                try { const s = await summary(t.project,t.checkout); checked++; if (s.dirty || s.operation) found.set(i,{...t,branch:s.branch,head:s.head,operation:s.operation}); }
                catch (error) { if ((error as {code?: string}).code !== "not-a-repository") failed++; }
            }
        }));
        // In the order of the projects, not in that of the answers of Git.
        const rows = [...found].sort(([a],[b]) => a - b).map(([,row]) => row);
        return {rows:rows.slice(0,limit),total:rows.length,checked,failed};
    }
    return async ({query,project,limit}: QueryRequest): Promise<object> => {
        switch (query) {
            case "recentSessions": {
                // The user has put an archived session away, so it does not push itself to the front.
                const waits = (s: {activity?: {state: string}; completed?: boolean}) => Number(s.activity?.state === "waiting" && !s.completed);
                const sorted = (await rows(project)).sort((a,b) => waits(b) - waits(a) || (b.createdAt ?? 0) - (a.createdAt ?? 0));
                return {rows:sorted.slice(0,limit).map(({id,project,projectName,title,runtime,state,phase,job,exitCode,completed,createdAt,activity}) =>
                    ({id,project,projectName,title,runtime,state,phase,job,exitCode,completed,createdAt,...(activity ? {activity} : {})}))};
            }
            case "running": return {rows:await running(project)};
            case "graph": return graph(project);
            case "usage": {
                if (!usage || usage.until <= Date.now()) {
                    const at = Date.now(), read = services.accounts?.usage?.() ?? Promise.resolve([]);
                    const next = usage = {until:at + usageAge,at,rows:read};
                    read.catch(() => { if (usage === next) usage = undefined; });
                }
                return {rows:(await usage.rows).map(({provider,profile,state,blocked,windows}) => ({provider,profile,state,...(blocked ? {blocked} : {}),
                    windows:windows.map(({label,remaining,reset}) => ({label,remaining,reset}))})),at:usage?.at};
            }
            case "changedRepositories": return changed(project,limit);
            case "automationRuns":
                if (!services.automations?.runs) throw missing("자동화 기능을 사용할 수 없습니다.");
                return {rows:services.automations.runs(limit,project)};
        }
    };
}
