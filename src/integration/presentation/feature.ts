import type { ZodType } from "zod";
import { ServerError } from "../../server/adapters/errors.js";
import { action, type Feature, type FeatureContext } from "../../server/presentation/feature.js";
import { createIntegration, type IntegrationOptions } from "../composition/integration.js";
import { checkMapping, decide, IntegrationError, issueId, type Issue } from "../domain/index.js";
import { localRegistry, register } from "./contributions.js";
import * as input from "./schemas.js";

/** A page request must not hang while a repository is cloned. Progress arrives as an event. */
const answerMs = 10000;

export function createIntegrationFeature(context: FeatureContext, options?: IntegrationOptions): Feature {
    const integration = createIntegration(context,options);
    const {starter} = integration;
    const unregister = register(context.services.extensions ?? localRegistry(),integration);
    const guarded = <T>(schema: ZodType<T>, run: (value: T) => unknown) => action(schema,async (value: T) => {
        try { return await run(value); }
        catch (error) {
            if (error instanceof IntegrationError) throw new ServerError(error.code,error.message,error.retryAt === undefined ? undefined : {retryAt:error.retryAt});
            throw error;
        }
    });
    async function find(connection: string, query: string, mapping = integration.config().mapping) {
        const c = integration.connection(connection);
        const page = await integration.open(c).search(query,integration.wanted(mapping),200);
        return {complete:page.complete,issues:page.issues.map((issue: Issue) => ({...issue,id:issueId(c,issue.key),decision:decide(mapping,issue)}))};
    }
    return {
        actions:{
            integrationState:guarded(input.none,() => integration.state()),
            integrationConnectionSave:guarded(input.connectionSave,value => integration.saveConnection(value)),
            integrationConnectionRemove:guarded(input.byId,({id}) => integration.removeConnection(id)),
            integrationConnectionTest:guarded(input.byId,async ({id}) => ({account:(await integration.open(integration.connection(id)).me()).name})),
            integrationTokenSet:guarded(input.tokenSet,({id,token}) => integration.setToken(id,token)),
            integrationWatchSave:guarded(input.watchSave,value => integration.saveWatch(value)),
            integrationWatchRemove:guarded(input.byId,({id}) => integration.removeWatch(id)),
            integrationMappingSave:guarded(input.mappingSave,({mapping,revision}) => integration.saveMapping(mapping,revision)),
            integrationLimitSave:guarded(input.limitSave,({limit}) => integration.saveLimit(limit)),
            integrationRepositories:guarded(input.repositories,({project}) => integration.repositories(project)),
            /** Starts nothing. Uses the same decision as every start. */
            integrationPreview:guarded(input.preview,async ({mapping,samples = [],issues}) => {
                checkMapping(mapping);
                const rows = samples.map(({solution,cycle}) => ({solution,cycle,decision:decide(mapping,{key:"SAMPLE-1",url:"",fields:{[mapping.cycleField]:cycle,[mapping.solutionField]:solution}})}));
                return {samples:rows,...(issues ? await find(issues.connection,issues.query,mapping) : {issues:[],complete:true})};
            }),
            integrationIssues:guarded(input.search,({connection,query}) => find(connection,query)),
            /** The issue record makes a repetition return the same session, so no request ID is needed. */
            integrationIssueStart:guarded(input.start,async ({connection,key}) => {
                const task = starter.start(connection,key);
                let timer: NodeJS.Timeout | undefined;
                const record = await Promise.race([task,new Promise<undefined>(done => { timer = setTimeout(() => done(undefined),answerMs); })]).finally(() => clearTimeout(timer));
                if (!record) task.catch(context.report);
                return record ? integration.view(record) : {state:"starting"};
            }),
            integrationIssueCancel:guarded(input.byRecord,async ({id}) => integration.view(await starter.dismiss(id))),
            integrationIssueRetry:guarded(input.none,() => starter.pump(true)),
            integrationMergeRequests:guarded(input.byRecord,async ({id}) => ({repositories:await integration.links(id)})),
            integrationMergeCreate:guarded(input.mergeCreate,value => integration.createMerge(value)),
        },
        start:() => integration.start(),
        stop() { unregister(); integration.stop(); },
    };
}
