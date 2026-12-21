import { basename } from "node:path";
import { collectQuota } from "../../credentials/adapters/quota.js";
import { ServerError } from "../../server/adapters/errors.js";
import type { FeatureContext } from "../../server/presentation/feature.js";
import type { UsageRow } from "../../server/presentation/services.js";
import { buildGraph, type GraphCheckout, type GraphSession, type Query } from "../domain/index.js";

export interface QueryRequest { query: Query; project?: string; limit: number }
const usageAge = 60000, summaryAge = 3000, together = 6;
const missing = (what: string) => new ServerError("unavailable",what);

/** Reads for widgets and the graph. Nothing here writes, starts or calls a model. */
export function dashboardQueries(context: FeatureContext, loadUsage: () => Promise<UsageRow[]> = () => collectQuota()) {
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
            const refs = s.refs, helpers = reported.get(s.id);
            return {id:s.id,project:p.id,projectName:p.name,title:s.title,runtime:refs.runtime,state:s.state,phase:s.agent?.phase,external:s.source === "external",
                completed:"completed" in s ? s.completed : false,createdAt:"createdAt" in s ? s.createdAt : undefined,parent:s.parent,peers:s.agent?.peers ?? [],
                checkouts:"checkouts" in refs ? refs.checkouts : [],...(helpers ? {subagents:helpers} : {})};
        });
    }
    async function graph(project?: string) {
        const checkouts: GraphCheckout[] = chosen(project).flatMap(p => {
            const repositories = services.repositories?.list(p.id) ?? [];
            return p.checkouts.map(c => ({id:c.id,project:p.id,name:basename(c.path),path:c.path,repository:repositories.find(r => r.checkouts.includes(c.id))?.name}));
        });
        const found: GraphSession[] = (await rows(project)).map(({projectName:_name,createdAt:_at,...s}) => s);
        return buildGraph(found,checkouts);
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
        const found: object[] = [];
        let failed = 0;
        const queue = targets.values();
        await Promise.all(Array.from({length:together},async () => {
            for (const {state,...t} of queue) {
                if (state !== "ready") { failed++; continue; }
                try { const s = await summary(t.project,t.checkout); if (s.dirty || s.operation) found.push({...t,branch:s.branch,head:s.head,operation:s.operation}); }
                catch (error) { if ((error as {code?: string}).code !== "not-repository") failed++; }
            }
        }));
        return {rows:found.slice(0,limit),checked:targets.length,failed};
    }
    return async ({query,project,limit}: QueryRequest): Promise<object> => {
        switch (query) {
            case "recentSessions": return {rows:(await rows(project)).sort((a,b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)).slice(0,limit)
                .map(({id,project,projectName,title,runtime,state,completed,createdAt}) => ({id,project,projectName,title,runtime,state,completed,createdAt}))};
            case "graph": return graph(project);
            case "usage": {
                if (!usage || usage.until <= Date.now()) {
                    const at = Date.now(), read = (services.accounts?.usage?.() ?? loadUsage());
                    const next = usage = {until:at + usageAge,at,rows:read};
                    read.catch(() => { if (usage === next) usage = undefined; });
                }
                return {rows:(await usage.rows).map(({provider,profile,state,windows}) => ({provider,profile,state,windows:windows.map(({label,remaining,reset}) => ({label,remaining,reset}))})),at:usage?.at};
            }
            case "changedRepositories": return changed(project,limit);
            case "automationRuns":
                if (!services.automations?.runs) throw missing("자동화 기능을 사용할 수 없습니다.");
                return {rows:services.automations.runs(limit,project)};
            case "issues":
                if (!services.issues?.connected()) throw missing("연결된 이슈 서비스가 없습니다.");
                return {rows:await services.issues.recent(limit,project)};
            case "attention": throw missing("Inbox에서 읽는 항목입니다."); // the page asks the inbox itself
        }
    };
}
