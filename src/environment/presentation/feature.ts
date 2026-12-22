import { z } from "zod";
import { getContainerName } from "../../docker.js";
import { normalizeProfile } from "../../home-layout.js";
import { listProfiles } from "../../profile.js";
import { nativeFolders } from "../../project/adapters/folders.js";
import { hostSocketAllowed } from "../../container-restart-guidance.js";
import { ProjectError } from "../../project/domain/registry.js";
import { ServerError } from "../../server/adapters/errors.js";
import { action, reading, type FeatureFactory } from "../../server/presentation/feature.js";
import { inside } from "../../server/adapters/session-folders.js";
import { requireHelper } from "../../system/adapters/helpers.js";
import { operationStore, settingsStore } from "../adapters/state.js";
import { miseFile } from "../adapters/mise.js";
import { worker, type WorkerLauncher } from "../adapters/worker.js";
import { createEnvironments } from "../application/environments.js";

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
        roots:() => projects.list(true).flatMap(p => p.checkouts.filter(c => c.state === "ready").map(c => c.path)),
        inside,
        isAt({inode,born},path) {
            const now = nativeFolders.observe(path);
            // The device number of an external volume changes when it is mounted again.
            return now?.inode === inode && now.born === born;
        },
        connected:(project,checkout) => projects.list(true).some(p => p.id === project && p.checkouts.some(c => c.id === checkout)),
        profiles:listProfiles,
        extended:id => context.services.extensions?.get("environments",id) !== undefined,
        place(id,checkoutId,name,fresh) {
            const {project,checkout} = projects.resolve(id,checkoutId);
            if (fresh && project.archived) throw new ProjectError("archived","Restore the project before working in it.");
            return {project:project.id,checkout:checkout.id,profile:name,root:checkout.path,folder:checkout.identity,
                container:getContainerName(checkout.path,normalizeProfile(name))};
        },
        socketAllowed:hostSocketAllowed,
        observe:at => processes.observe(at.root,at.profile,at.left),
        files:(_at,container) => processes.files(container),
        launch:job => processes.launch(job,error => {
            report(error);
            store.update(all => { const own = all.find(o => o.id === job.id); if (own) Object.assign(own,{state:"failed",code:"prepare-failed",message:"The process could not be started.",updated:Date.now()}); });
        }),
        ended:processes.ended,
        // The folder may have been moved since a session began. Its container has the name of the path where the session was opened.
        sessions:async at => (await sessions.list(at.project)).sessions.flatMap(s => s.source === "ccc" && s.state === "running" && s.refs.environment === "docker"
            && getContainerName(s.cwd,normalizeProfile(s.refs.profile)) === at.container ? [{id:s.id,title:s.title,runtime:s.refs.runtime,pid:s.pid,
                account:context.services.accounts?.accountOf(s.id) !== undefined}] : []),
        // Checked before anything is recorded. Reading asks for it in the worker.
        once:(id,meaning,write,reconcile) => operations.run(id,meaning,async () => { await requireHelper("environment"); return write(); },reconcile),
        refuse:(code,message,details) => new ServerError(code,message,details),
        ending:(project,sessions) => events.publish({type:"environment.ending",project,data:{sessions}}),
        changed:({project,checkout,profile,action,state}) => events.publish({type:"environment.changed",project,data:{checkout,profile,action,state}}),
        report,now:Date.now,
        later(milliseconds,run) { const timer = setTimeout(run,milliseconds); return () => clearTimeout(timer); },
    });
    context.services.environments = {standard:environments.standard,ready:environments.ready};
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
                // The user's own CCC setting for trusted work. The page shows it and never sets it.
                newSocket:hostSocketAllowed()})),
            environmentOperation:reading(z.strictObject(target),input => environments.operation(input)),
            environmentReview:reading(z.strictObject({...target,purpose:z.enum(["stop","replace"])}),({purpose,...input}) => environments.review(input,purpose)),
            environmentPrepare:action(z.strictObject({...target,requestId}),({requestId,...input}) => environments.prepare(input,requestId)),
            environmentStop:action(z.strictObject({...target,...consent}),({requestId,container,accepted,...input}) => environments.stop(input,requestId,{container,accepted})),
            environmentReplace:action(z.strictObject({...target,...consent}),({requestId,container,accepted,...input}) => environments.replace(input,requestId,{container,accepted})),
            // Forgets the containers that no longer run.
            environmentLeft:action(z.strictObject({}),() => environments.left()),
            environmentStopLeft:action(z.strictObject({name:z.string().min(1).max(300),...consent}),({name,requestId,container,accepted}) => environments.stopLeft(name,requestId,{container,accepted})),
        },
        beforeDisconnect:environments.beforeDisconnect,
        start:() => environments.start(),
        stop:() => environments.end(),
    };
};
export const createEnvironmentFeature: FeatureFactory = environmentFeature();
