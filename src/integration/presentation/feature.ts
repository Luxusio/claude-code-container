import type { ZodType } from "zod";
import { action, reading, type Feature, type FeatureContext } from "../../server/presentation/feature.js";
import { createIntegration, type IntegrationOptions } from "../composition/integration.js";
import { checkMapping, decide, issueId, issueKey, issueUrl, type Connection, type Issue, type IssueRecord } from "../domain/index.js";
import type { IssueWork } from "../../server/presentation/services.js";
import { translated } from "../adapters/errors.js";
import { localRegistry, register } from "./contributions.js";
import * as input from "./schemas.js";

export interface IntegrationFeatureOptions extends IntegrationOptions {
    /** A page request must not hang while a repository is cloned. Progress arrives as an event. */
    answerMs?: number;
}

export function createIntegrationFeature(context: FeatureContext, {answerMs = 10000,...options}: IntegrationFeatureOptions = {}): Feature {
    const integration = createIntegration(context,options);
    const {starter} = integration;
    const unregister = register(context.services.contributions ?? localRegistry(),integration);
    const guarded = <T>(schema: ZodType<T>, run: (value: T) => unknown) => action(schema,(value: T) => translated(() => run(value)));
    /** For what changes nothing, neither here nor at a service. */
    const asked = <T>(schema: ZodType<T>, run: (value: T) => unknown) => reading(schema,(value: T) => translated(() => run(value)));
    async function find(connection: string, query: string, mapping = integration.config().mapping) {
        const c = integration.connection(connection);
        const page = await integration.open(c).search(query,integration.wanted(c.id,mapping),200);
        // One look at the records for all issues. `record`: the ID of what CCC knows of it.
        const known = await starter.known(c.id,page.issues.map(i => i.key));
        // Without an answer the list is shown all the same. A start asks again, and is refused then.
        const others = await Promise.resolve(context.services.board?.working?.(page.issues.map(i => issueId(c,i.key)))).catch(() => undefined);
        const issues = page.issues.map((issue: Issue, i) => ({...issue,record:known[i]?.id,decision:decide(mapping,issue,c.id),...elsewhere(others?.get(issueId(c,issue.key)))}));
        return {complete:page.complete,issues};
    }
    const linkOf = (r: IssueRecord) => r.url ?? issueUrl(integration.connection(r.connection),r.key);
    /** Work that was started from a list of 홈. */
    const elsewhere = (work: IssueWork | undefined) => work ? {elsewhere:{...(work.session ? {session:work.session} : {})}} : {};
    const tracked = (c: Connection, {key,title,status,url}: Issue) => ({item:issueId(c,key),key,title,status,url});
    context.services.issues = {
        search:(name,query) => translated(async () => {
            const c = integration.choose(name,integration.tracks), {issues,complete} = await integration.open(c).search(query,integration.wanted(c.id),200);
            return {connection:c.id,complete,issues:issues.map(i => tracked(c,i))};
        }),
        item:(name,key) => translated(() => { const c = integration.choose(name,integration.tracks); return issueId(c,issueKey(c.kind,key)); }),
        connections:() => integration.config().connections.map(c => ({id:c.id,name:c.name,kind:c.kind,issues:integration.tracks(c),mergeRequests:integration.hosts(c)})),
        reviews:() => translated(() => integration.reviews()),
        working:async items => new Map([...await starter.working(items)].map(([item,r]) => [item,{
            ...(r.session && r.plan ? {session:{project:r.plan.project,session:r.session}} : {}),...(r.origin === "auto" ? {auto:true} : {}),
            ...(linkOf(r) ? {link:{key:r.key,url:linkOf(r)}} : {})}])),
        get:(name,key) => translated(async () => {
            const c = integration.choose(name,integration.tracks), issue = await integration.open(c).get(issueKey(c.kind,key),integration.wanted(c.id));
            return {...tracked(c,issue),data:{issue,connection:c.id}};
        }),
    };
    return {
        actions:{
            integrationState:asked(input.none,() => integration.state()),
            integrationConnectionSave:guarded(input.connectionSave,value => integration.saveConnection(value)),
            integrationConnectionRemove:guarded(input.byId,({id}) => integration.removeConnection(id)),
            integrationConnectionTest:asked(input.byId,async ({id}) => ({account:await integration.test(id)})),
            integrationTokenSet:guarded(input.tokenSet,({id,token,secrets,baseUrl,place}) => integration.setToken(id,secrets ?? token,baseUrl,place)),
            integrationWatchSave:guarded(input.watchSave,value => integration.saveWatch(value)),
            integrationWatchRemove:guarded(input.byId,({id}) => integration.removeWatch(id)),
            integrationMappingSave:guarded(input.mappingSave,({mapping,revision}) => integration.saveMapping(mapping,revision)),
            integrationLimitSave:guarded(input.limitSave,({limit}) => integration.saveLimit(limit)),
            integrationRepositories:asked(input.repositories,({project}) => integration.repositories(project)),
            /** Starts nothing. Uses the same decision as every start. */
            integrationPreview:asked(input.preview,async ({mapping,samples = [],issues}) => {
                checkMapping(mapping);
                const rows = samples.map(({solution,cycle}) => ({solution,cycle,decision:decide(mapping,{key:"SAMPLE-1",url:"",fields:{[mapping.cycleField]:cycle,[mapping.solutionField]:solution}})}));
                return {samples:rows,...(issues ? await find(issues.connection,issues.query,mapping) : {issues:[],complete:true})};
            }),
            integrationIssues:asked(input.search,({connection,query}) => find(connection,query)),
            /** The issue record makes a repetition return the same session, so no request ID is needed. */
            integrationIssueStart:guarded(input.start,async ({connection,key,copy}) => {
                const c = integration.connection(connection), item = issueId(c,issueKey(c.kind,key));
                const other = (await context.services.board?.working?.([item]))?.get(item);
                if (other && !await starter.holds(connection,key)) return elsewhere(other);
                const task = starter.start(connection,key,"manual",copy);
                let timer: NodeJS.Timeout | undefined;
                const record = await Promise.race([task,new Promise<undefined>(done => { timer = setTimeout(() => done(undefined),answerMs); })]).finally(() => clearTimeout(timer));
                if (!record) task.catch(context.report);
                return record ? integration.view(record) : {state:"starting"};
            }),
            integrationIssueCancel:guarded(input.byRecord,({id}) => integration.dismiss(id)),
            integrationMergeRequests:asked(input.byRecord,async ({id}) => ({repositories:await integration.links(id)})),
            integrationMergeCreate:guarded(input.mergeCreate,value => integration.createMerge(value)),
        },
        start:() => integration.start(),
        stop() { unregister(); integration.stop(); },
    };
}
