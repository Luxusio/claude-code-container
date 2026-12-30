import { z } from "zod";
import { getContainerName } from "../../docker.js";
import { normalizeProfile } from "../../home-layout.js";
import { listProfiles } from "../../profile.js";
import { allowHostSocket, hostSocketAllowed, hostSocketAlways } from "../../docker-access.js";
import { ProjectError } from "../../project/domain/registry.js";
import { portableSettings } from "../../home/presentation/settings.js";
import { localTools } from "../../tool/adapters/local.js";
import { ServerError } from "../../server/adapters/errors.js";
import { action, reading, type FeatureFactory } from "../../server/presentation/feature.js";
import { inside } from "../../server/adapters/session-folders.js";
import { requireHelper } from "../../system/adapters/helpers.js";
import { operationStore, requestStore, settingsStore } from "../adapters/state.js";
import { miseFile } from "../adapters/mise.js";
import { worker, type WorkerLauncher } from "../adapters/worker.js";
import { folderRequests } from "./folders.js";
import { createEnvironments } from "../application/environments.js";
import { isRepairable } from "../domain/engine-causes.js";
import { repairText } from "../domain/repair.js";

const profile = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/);
const target = {project:z.uuid(),checkout:z.uuid().optional(),profile:profile.optional()};
const requestId = z.uuid();
const consent = {requestId,container:z.string().regex(/^[a-f0-9]{64}$/),accepted:z.array(z.string().min(1).max(100)).max(1000)};
const choice = z.strictObject({environment:z.string().min(1).max(200),profile:profile.nullable().optional()}).nullable();

export const environmentFeature = (launcher?: WorkerLauncher): FeatureFactory => context => {
    const {projects,sessions,events,operations,report} = context;
    const processes = worker(launcher), store = operationStore();
    const environments = createEnvironments({
        settings:settingsStore(),operations:store,
        projects:() => projects.list(true).map(p => p.id),
        roots:() => projects.list().flatMap(p => p.checkouts.filter(c => c.state === "ready" || c.state === "away").map(c => c.path)),
        inside,
        whereIs:(folder,place) => projects.whereIs(folder,[place]),
        connected:(project,checkout) => projects.list(true).some(p => p.id === project && p.checkouts.some(c => c.id === checkout)),
        profiles:listProfiles,
        extended:id => context.services.contributions?.get("environments",id) !== undefined,
        place(id,checkoutId,name,fresh) {
            const {project,checkout,startFolder} = projects.resolve(id,checkoutId);
            if (fresh && project.archived) throw new ProjectError("archived","Restore the project before working in it.");
            return {project:project.id,checkout:checkout.id,profile:name,root:checkout.path,identity:startFolder.identity,
                container:getContainerName(checkout.path,normalizeProfile(name))};
        },
        socketAllowed:({root}) => hostSocketAllowed(root),
        observe:at => processes.observe(at.root,at.profile,at.left),
        files:(_at,container) => processes.files(container),
        launch:job => processes.launch(job,error => {
            report(error);
            store.update(all => { const own = all.find(o => o.id === job.id); if (own) Object.assign(own,{state:"failed",code:"prepare-failed",message:"The process could not be started.",updated:Date.now()}); });
        }),
        ended:processes.ended,
        // The folder may have been moved since a session began. Its container has the name of the path where the session was opened.
        sessions:async at => (await sessions.list(at.project)).sessions.flatMap(s => s.source === "ccc" && s.state === "running" && s.refs.environment === "docker"
            && getContainerName(s.cwd,normalizeProfile(s.refs.profile)) === at.container ? [{id:s.id,title:s.title,runtime:s.refs.runtime,pid:s.pid}] : []),
        // Checked before anything is recorded. Reading asks for it in the worker.
        once:(id,meaning,write,reconcile) => operations.run(id,meaning,async () => { await requireHelper("environment"); return write(); },reconcile),
        refuse:(code,message,details) => new ServerError(code,message,details),
        ending:(project,sessions) => events.publish({type:"environment.ending",project,data:{sessions}}),
        changed({project,checkout,profile,root,action,state}) {
            events.publish({type:"environment.changed",project,data:{checkout,profile,action,state}});
            // Nobody in a stopped container uses a folder any more.
            if (root && action !== "prepare" && state === "done") folders.retry(project,root);
        },
        report,now:Date.now,
        later(milliseconds,run) { const timer = setTimeout(run,milliseconds); return () => clearTimeout(timer); },
    });
    const folders = folderRequests(context,change => processes.folder(change),requestStore()), rootOf = (at: {project: string; checkout?: string}) => projects.resolve(at.project,at.checkout).checkout.path;
    context.services.environments = {standard:environments.standard,ready:environments.ready,tools:folders.tools,
        discard:(path,names) => processes.discard(path,names).catch(error => { report(error); return names.map(name => ({name,why:"unknown"})); })};
    return {
        actions:{
            environmentList:reading(z.strictObject({project:z.uuid().optional()}),({project}) => environments.list(project)),
            environmentChoose:action(z.strictObject({project:z.uuid().optional(),choice}),({project,choice}) => {
                const result = environments.choose(project,choice);
                events.publish({type:"environment.chosen",...(project ? {project} : {})});
                return result;
            }),
            environmentReady:reading(z.strictObject({...target,environment:z.string().min(1).max(200).optional()}),input => environments.ready(input)),
            environmentState:reading(z.strictObject(target),async input => ({...await environments.state(input),
                mise:miseFile(projects.resolve(input.project,input.checkout).checkout.path) ?? null,
                // `socketAlways`: the server was started with it, for all folders. The page cannot take that back.
                newSocket:environments.socketAllowed(input),socketAlways:hostSocketAlways(),
                /** Folders of the computer that the user opened for this container. */ folders:folders.list(rootOf(input))})),
            environmentFolderClose:action(z.strictObject({...target,path:z.string().min(1).max(4096)}),async ({path,...input}) => { await folders.close(input.project,rootOf(input),path); return {}; }),
            environmentSocket:action(z.strictObject({...target,allowed:z.boolean()}),({allowed,...input}) => {
                allowHostSocket(projects.resolve(input.project,input.checkout).checkout.path,allowed);
                events.publish({type:"environment.chosen",project:input.project});
                return {allowed:environments.socketAllowed(input)};
            }),
            environmentOperation:reading(z.strictObject(target),input => environments.operation(input)),
            environmentReview:reading(z.strictObject({...target,purpose:z.enum(["stop","replace"])}),({purpose,...input}) => environments.review(input,purpose)),
            /** Opens a session of the user on this computer, because without Docker there is no other place. */
            environmentRepair:action(z.strictObject({project:z.uuid(),checkout:z.uuid().optional(),requestId}),async ({project,checkout,requestId}) => {
                const at = {project,...(checkout ? {checkout} : {})};
                const {container:{state,reason}} = await environments.state(at);
                const problem = state !== "unavailable" || reason === "engine-unsupported" ? undefined : isRepairable(reason) ? reason : "engine-unavailable";
                if (!problem) throw new ServerError("changed","Docker does not need this. Look at the container again.");
                const missing = new Set<string>((await localTools.all()).all.filter(t => !t.found).map(t => t.tool)), usual = portableSettings().defaultTool;
                const runtime = ([usual,"claude","codex"] as const).find(tool => (tool === "claude" || tool === "codex") && !missing.has(tool)) as "claude" | "codex" | undefined;
                if (!runtime) throw new ServerError("no-agent","Claude and Codex are not installed on this computer.");
                const {id} = await sessions.start({...at,environment:"local",runtime,origin:"user",cols:120,rows:32,requestId,title:"Docker 해결",
                    prompt:{text:repairText(problem),mode:"terminal"}});
                return {session:id};
            }),
            environmentPrepare:action(z.strictObject({...target,requestId}),({requestId,...input}) => environments.prepare(input,requestId)),
            environmentStop:action(z.strictObject({...target,...consent}),({requestId,container,accepted,...input}) => environments.stop(input,requestId,{container,accepted})),
            environmentReplace:action(z.strictObject({...target,...consent}),({requestId,container,accepted,...input}) => environments.replace(input,requestId,{container,accepted})),
            // Forgets the containers that no longer run.
            environmentLeft:action(z.strictObject({}),() => environments.left()),
            environmentStopLeft:action(z.strictObject({name:z.string().min(1).max(300),...consent}),({name,requestId,container,accepted}) => environments.stopLeft(name,requestId,{container,accepted})),
        },
        beforeDisconnect:environments.beforeDisconnect,
        async start() { await environments.start(); await folders.resume(); },
        stop:() => environments.end(),
    };
};
export const createEnvironmentFeature: FeatureFactory = environmentFeature();
