import { z } from "zod";
import type { Projects } from "../../project/application/projects.js";
import { ProjectError } from "../../project/domain/registry.js";
import type { OwnerClient } from "../../terminal/adapters/owner-client.js";
import { size } from "../../terminal/adapters/protocol.js";
import { TerminalError } from "../../terminal/domain/session.js";
import { ServerError } from "../adapters/errors.js";
import type { Events } from "../application/events.js";
import type { Sessions } from "../composition/sessions.js";
import type { Feature } from "./feature.js";

const project = {project:z.uuid()};
const checkout = {...project,checkout:z.uuid()};
const path = {path:z.string().min(1).max(4096)};
const session = {...project,id:z.uuid()};
const holder = {...session,client:z.uuid()};
/** `<extension>/<id>` of an installed extension. */
const contributed = z.string().max(150).regex(/^[a-z][a-z0-9.-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/) as z.ZodType<`${string}/${string}`>;
const lease = {lease:z.int().positive().optional()};
const schemas = {
    projectList:z.strictObject({archived:z.boolean().optional()}),
    projectOpen:z.strictObject(path),
    projectRename:z.strictObject({...project,name:z.string().trim().min(1).max(200)}),
    projectArchive:z.strictObject({...project,archived:z.boolean()}),
    checkoutConnect:z.strictObject({...project,...path}),
    checkoutRelink:z.strictObject({...checkout,...path}),
    checkoutDisconnect:z.strictObject(checkout),
    eventList:z.strictObject({after:z.int().nonnegative(),wait:z.int().min(0).max(25000).optional()}),
    sessionList:z.strictObject(project),
    sessionStart:z.strictObject({...project,checkout:z.uuid().optional(),checkouts:z.array(z.uuid()).max(32).optional(),folder:z.string().min(1).max(4096).optional(),environment:z.union([z.enum(["local","docker"]),contributed]),
        runtime:z.union([z.enum(["shell","claude","codex","antigravity"]),contributed]),profile:z.string().optional(),account:z.uuid().optional(),resumeOf:z.uuid().optional(),signIn:z.boolean().optional(),parent:z.uuid().optional(),
        client:z.uuid(),requestId:z.uuid(),...size}),
    sessionRead:z.strictObject({...holder,after:z.int().nonnegative(),wait:z.int().min(0).max(10000).optional()}),
    sessionClaim:z.strictObject(holder),
    sessionInput:z.strictObject({...holder,data:z.string().min(1).max(16384),...lease,sequence:z.int().positive().optional()}),
    sessionResize:z.strictObject({...holder,...size,...lease}),
    sessionStop:z.strictObject({...holder,...lease}),
    sessionForget:z.strictObject(session),
    sessionComplete:z.strictObject({...session,completed:z.boolean()}),
};
type Input = { [K in keyof typeof schemas]: z.infer<typeof schemas[K]> };

/** Requests of the web page. Paths are accepted only to connect a folder, never to run something in it. */
export function sessionApi(ports: {projects: Projects; owner: OwnerClient; sessions: Sessions; events: Events; features?: Feature[]; changed(): Promise<void>}) {
    const {projects,owner,sessions,events,features = []} = ports;
    const known = (id: string) => {
        if (!projects.list(true).some(p => p.id === id)) throw new ProjectError("unknown-project","Select a registered project.");
    };
    /** After the owner died, only claiming or closing a lost session may start a new one. */
    const left = (project: string, id: string) => owner.leftovers(project).some(s => s.id === id);
    async function published<T>(value: T) { await ports.changed(); return value; }

    async function eventList({after,wait = 0}: Input["eventList"]) {
        const current = events.since(after);
        if (wait && !current.gap && !current.events.length) await new Promise<void>(done => {
            const finish = () => { clearTimeout(timer); stop(); done(); };
            const timer = setTimeout(finish,wait), stop = events.subscribe(finish);
            timer.unref(); // a waiting page must not keep an ended server alive
        });
        return events.since(after);
    }
    const added = new Map(features.flatMap(f => Object.entries(f.actions ?? {})));
    for (const name of added.keys()) if (Object.hasOwn(schemas,name)) throw new Error("Duplicate request: " + name);

    const actions: { [K in keyof Input]: (input: Input[K]) => unknown } = {
        eventList,
        projectList:({archived}) => ({projects:projects.list(archived)}),
        projectOpen:({path}) => { const {project} = projects.open(path); return published(projects.list(true).find(p => p.id === project.id)); },
        projectRename:({project,name}) => projects.rename(project,name),
        projectArchive:({project,archived}) => published(projects.archive(project,archived)),
        checkoutConnect:({project,path}) => published(projects.connect(project,path)),
        checkoutRelink:({project,checkout,path}) => published(projects.relink(project,checkout,path)),
        async checkoutDisconnect({project,checkout}) {
            const {sessions:open} = await sessions.list(project);
            if (open.some(s => s.state !== "exited" && s.state !== "lost" && "checkouts" in s.refs && s.refs.checkouts.includes(checkout)))
                throw new ProjectError("in-use","End the sessions in this folder first.");
            for (const feature of features) await feature.beforeDisconnect?.(project,checkout);
            return published(projects.disconnect(project,checkout));
        },
        sessionList:({project}) => sessions.list(project),
        sessionStart:input => sessions.start(input),
        sessionRead:input => owner.call("read",input),
        sessionClaim:input => owner.call("claim",input,left(input.project,input.id)),
        sessionInput:input => owner.call("input",input),
        sessionResize:input => owner.call("resize",input),
        sessionStop:input => owner.call("stop",input,left(input.project,input.id)),
        sessionForget:input => owner.call("forget",input,left(input.project,input.id)),
        async sessionComplete(input) {
            const {project,id:session,completed} = input;
            const found = completed ? (await sessions.list(project)).sessions.find(s => s.id === session) : undefined;
            const news = found && "completed" in found && !found.completed ? found.refs.runtime : undefined;
            const value = await owner.call("complete",input,left(project,session));
            // Confirming it twice is not a second completion.
            if (news !== undefined) events.publish({type:"session.completed",project,session,data:{runtime:news}});
            return value;
        },
    };
    return async (request: unknown): Promise<{status: number; body: unknown}> => {
        try {
            const {action,...params} = z.looseObject({action:z.string()}).parse(request);
            const feature = added.get(action);
            if (feature) {
                const input = feature.input.parse(params);
                if (input && typeof input === "object" && "project" in input && typeof input.project === "string") known(input.project);
                return {status:200,body:await feature.run(input as never) ?? {}};
            }
            if (!Object.hasOwn(schemas,action)) throw new ServerError("invalid","Unknown request.");
            const name = action as keyof Input;
            const input = schemas[name].parse(params);
            if ("project" in input) known(input.project);
            return {status:200,body:await (actions[name] as (value: unknown) => unknown)(input) ?? {}};
        } catch (error) {
            const expected = error instanceof TerminalError || error instanceof ProjectError || error instanceof ServerError;
            const body = expected ? {code:error.code,message:error.message,...(error instanceof ServerError && error.details !== undefined ? {details:error.details} : {})} : {code:"invalid",message:"The request could not be completed."};
            return {status:409,body};
        }
    };
}
