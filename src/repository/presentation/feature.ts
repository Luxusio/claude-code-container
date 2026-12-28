import { randomUUID } from "node:crypto";
import { z } from "zod";
import { nativeGit } from "../adapters/git.js";
import { nativePlaces } from "../adapters/places.js";
import { exclusive, guard, nativeStore } from "../adapters/store.js";
import { outsideUsers } from "../adapters/users.js";
import { busySessions, nativeWorkingCopies, watchCopies } from "../composition/working-copies.js";
import { createRepositories } from "../application/repositories.js";
import { parseRemote, RepositoryError } from "../domain/index.js";
import { ServerError } from "../../server/adapters/errors.js";
import { action, reading, typed, type FeatureContext, type FeatureFactory } from "../../server/presentation/feature.js";

/** Codes and details of this feature reach the page like every other refusal. */
async function answer<T>(work: () => Promise<T> | T): Promise<T> {
    try { return await work(); }
    catch (error) {
        if (!(error instanceof RepositoryError)) throw error;
        // Only Git itself knows what went wrong, and the page has no words of its own for it.
        const reason = error.code === "git-failed" ? {reason:error.message.replace("Git could not do this. ","")} : undefined;
        throw new ServerError(error.code,error.message,reason ? {...error.details as object | undefined,...reason} : error.details);
    }
}
type NeededContext = "projects" | "sessions" | "events" | "operations" | "beforeRemove" | "holdFolder";
type MoreContext = Partial<Pick<FeatureContext,"services">>;
export function nativeRepositories({projects,sessions,events,operations,beforeRemove,holdFolder,services}: Pick<FeatureContext,NeededContext> & MoreContext,
    users = outsideUsers) {
    return createRepositories({git:nativeGit,places:nativePlaces,store:nativeStore(),projects,exclusive,guard,outsideUsers:users,
        clock:{id:randomUUID,now:Date.now},
        // The outcome is stored inside, so a repeated request needs the known kind of error there.
        operations:{run:(id,meaning,write,reconcile) => operations.run(id,meaning,() => answer(write),reconcile)},
        busy:busySessions({projects,sessions}),
        changed(project) { events.publish({type:"repository.changed",project}); events.publish({type:"project.changed",project}); }},
        nativeWorkingCopies({projects,sessions,holdFolder,beforeRemove,services},users));
}

const project = {project:z.uuid()}, checkout = {...project,checkout:z.uuid()}, requestId = {requestId:z.uuid()}, copy = {...project,copy:z.uuid()};
const name = typed(z.string().trim().min(1).max(255),"브랜치 이름은 1자부터 255자까지 쓸 수 있습니다.");
const base = typed(z.string().trim().min(1).max(255),"기준 브랜치나 커밋은 1자부터 255자까지 쓸 수 있습니다.");
const remote = z.object({id:z.string().max(500),name:z.string().max(500),cloneUrl:z.string().max(2048),defaultBranch:z.string().max(255).optional()});

export const createRepositoryFeature: FeatureFactory = context => {
    const repositories = nativeRepositories(context);
    watchCopies();
    context.services.repositories = {prepare:request => answer(() => repositories.prepare(request)),list:repositories.list};
    /** A plugin that is connected has one entry per connection, `<its ID>:<connection>`. Its own entry does not know their addresses and tokens. */
    const providers = () => (context.services.contributions?.list("repositoryProviders") ?? []).filter((p,_i,all) => !p.plugin.revision || !all.some(other => other.id.startsWith(p.id + ":")));
    return {actions:{
        /** It notes which repository a folder belongs to. That is nothing the user has to look for after a failure. */
        repositoryList:reading(z.strictObject(project),({project}) => answer(() => repositories.overview(project))),
        repositoryAdd:action(z.strictObject({...project,...requestId,url:typed(z.string().min(1).max(2048),"저장소 주소를 입력하세요.")}),
            input => answer(() => repositories.add(input))),
        repositoryAddress:action(z.strictObject({...project,repository:z.uuid(),url:typed(z.string().min(1).max(2048),"저장소 주소를 입력하세요.")}),
            ({project,repository,url}) => answer(() => repositories.readdress(project,repository,url))),
        repositoryFork:action(z.strictObject({...project,...requestId,repository:z.uuid(),base:base.optional(),branch:name.optional(),offline:z.boolean().optional()}),({project,requestId,offline,...item}) =>
            answer(async () => (await repositories.prepare({requestId,project,offline,repositories:[{...item,mode:"fork"}]})).checkouts[0])),
        repositoryTarget:action(z.strictObject({...checkout,...requestId,create:z.boolean().optional()}),input => answer(() => repositories.target(input))),
        repositoryInspect:reading(z.strictObject(copy),({project,copy}) => answer(() => repositories.inspect(project,copy))),
        repositoryResume:action(z.strictObject(copy),({project,copy}) => answer(() => repositories.resume(project,copy))),
        repositoryClean:action(z.strictObject({...copy,...requestId,head:z.string().regex(/^[0-9a-f]{40,64}$/).optional(),
            contents:z.string().regex(/^[0-9a-f]{64}$/).optional(),deletesBranch:z.boolean().optional(),missing:z.boolean().optional()}),input => answer(() => repositories.clean(input))),
        repositoryForget:action(z.strictObject(copy),({project,copy}) => answer(() => repositories.forget(project,copy))),
        repositoryRelink:action(z.strictObject({...checkout,path:typed(z.string().min(1).max(4096),"폴더의 전체 경로를 입력하세요.")}),
            ({project,checkout,path}) => answer(() => repositories.relink(project,checkout,path))),
        repositoryProviders:reading(z.strictObject({}),() => ({providers:providers().map(({id,title,plugin}) => ({id,title,plugin:plugin.id}))})),
        repositorySearch:reading(z.strictObject({provider:z.string().min(1).max(200),query:typed(z.string().trim().max(200),"검색어는 200자까지 쓸 수 있습니다.")}),
            async ({provider,query}) => {
            const found = providers().find(p => p.id === provider);
            if (!found) throw new ServerError("unknown-provider","This repository service is not active any more.");
            // A plugin service that keeps settings adds the saved values and secrets. They go back to the same plugin only.
            const saved = context.services.contributions as {settings?(plugin: string): Readonly<Record<string,unknown>>} | undefined;
            const settings = {...Object.fromEntries(found.settings.flatMap(s => s.default === undefined ? [] : [[s.key,s.default]])),...saved?.settings?.(found.plugin.id)};
            let rows: unknown;
            try { rows = await found.search(settings,query,AbortSignal.timeout(20000)); }
            catch (error) {
                if (error instanceof ServerError) throw error;
                throw new ServerError("provider-failed",found.title + " did not answer. Check its connection in the settings.",{service:found.title});
            }
            // The answer of an outside service: only complete entries with an address CCC would clone.
            const list = z.array(z.unknown()).safeParse(rows);
            if (!list.success) throw new ServerError("provider-failed",found.title + " gave an answer that CCC does not understand. Its plugin " + found.plugin.id + " may need an update.",{service:found.title});
            return {repositories:list.data.slice(0,100).flatMap(row => {
                const value = remote.safeParse(row);
                if (!value.success) return [];
                try { parseRemote(value.data.cloneUrl); return [value.data]; } catch { return []; }
            })};
        }),
    }};
};
