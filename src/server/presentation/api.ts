import { z } from "zod";
import { failed, noted, type Attempt } from "../../failure/adapters/incidents.js";
import type { Registry } from "../../agent/application/registry.js";
import { browseFolders } from "../../project/adapters/browse.js";
import { revealFolder } from "../../project/adapters/folders.js";
import type { Projects } from "../../project/application/projects.js";
import { ProjectError } from "../../project/domain/registry.js";
import { callAboutListed, fenceInput, type OwnerClient } from "../../terminal/adapters/owner-client.js";
import { size } from "../../terminal/adapters/protocol.js";
import { ServerError } from "../adapters/errors.js";
import { change } from "../../git/adapters/process.js";
import type { Events } from "../application/events.js";
import type { SessionClosing } from "../composition/closing.js";
import type { Sessions } from "../composition/sessions.js";
import { conversationId, talkRuntimes } from "../../agent/domain/index.js";
import { nobodyCanTell, type Operations } from "../application/operations.js";
import { askBeforeDisconnect, typed, type Feature } from "./feature.js";

const project = {project:z.uuid()};
const projectName = typed(z.string().trim().min(1).max(100),"프로젝트 이름은 1자부터 100자까지 쓸 수 있습니다.");
const checkout = {...project,checkout:z.uuid()};
const path = {path:typed(z.string().min(1).max(4096),"폴더의 전체 경로를 입력하세요.")};
const session = {...project,id:z.uuid()};
const named = {...project,session:z.uuid()};
const holder = {...session,client:z.uuid()};
/** `<plugin>/<id>` of an installed plugin. */
const contributed = z.string().max(150).regex(/^[a-z][a-z0-9.-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/) as z.ZodType<`${string}/${string}`>;
const conversation = z.string().regex(conversationId);
const lease = {lease:z.int().positive().optional()};
const schemas = {
    projectList:z.strictObject({archived:z.boolean().optional()}),
    /** `name`: for a new project. Without it the project is named like its folder. `loose`: only to go on with a conversation that was held without a project. */
    projectOpen:z.strictObject({...path,name:projectName.optional(),loose:z.literal(true).optional()}),
    /** A project with a new empty folder. */
    projectCreate:z.strictObject({name:projectName,/** Missing from a page of an earlier version. */ requestId:z.uuid().optional()}),
    /** A folder for a session without a project. */
    projectLoose:z.strictObject({/** The window that asks. Another one gets a folder of its own. */ client:z.uuid().optional()}),
    projectRename:z.strictObject({...project,name:typed(z.string().trim().min(1).max(200),"프로젝트 이름은 1자부터 200자까지 쓸 수 있습니다.")}),
    projectTrust:z.strictObject({...project,trusted:z.boolean()}),
    projectArchive:z.strictObject({...project,archived:z.boolean()}),
    checkoutConnect:z.strictObject({...project,...path}),
    checkoutDisconnect:z.strictObject(checkout),
    eventList:z.strictObject({after:z.int().nonnegative(),wait:z.int().min(0).max(25000).optional()}),
    sessionList:z.strictObject(project),
    /** The same of several projects, for a page that looks whether anything has changed. One that cannot be read is missing. */
    sessionLists:z.strictObject({projects:z.array(project.project).max(1000)}),
    /** Conversations that the CLIs keep for the folders of a project, and that no listed session has. */
    conversationList:z.strictObject(project),
    /** All of them by folder, whether it is a project or not. */
    conversationFolders:z.strictObject({}),
    /** Its own CLI does the same, where that has a way. */
    conversationArchive:z.strictObject({runtime:z.enum(talkRuntimes),environment:z.enum(["local","docker"]),profile:z.string().max(64),conversation,archived:z.boolean()}),
    sessionStart:z.strictObject({...project,checkout:z.uuid().optional(),checkouts:z.array(z.uuid()).max(32).optional(),folder:z.string().min(1).max(4096).optional(),environment:z.union([z.enum(["local","docker"]),contributed]),
        runtime:z.union([z.enum(["shell",...talkRuntimes]),contributed]),profile:z.string().optional(),account:z.uuid().optional(),resumeOf:z.uuid().optional(),conversation:conversation.optional(),copy:z.boolean().optional(),forkOf:z.uuid().optional(),signIn:z.boolean().optional(),parent:z.uuid().optional(),
        client:z.uuid(),requestId:z.uuid(),...size}),
    sessionRead:z.strictObject({...holder,after:z.int().nonnegative(),wait:z.int().min(0).max(10000).optional()}),
    /** `open`: only if the window that holds the input is gone. These are the open tabs of the browser that asks. */
    sessionClaim:z.strictObject({...holder,open:z.array(z.uuid()).max(1000).optional()}),
    sessionFence:z.strictObject({...holder,lease:z.int().positive(),sequence:z.int().positive()}),
    sessionInput:z.strictObject({...holder,data:z.string().min(1).max(16384),...lease,sequence:z.int().positive().optional(),bytes:z.literal(true).optional()}),
    sessionResize:z.strictObject({...holder,...size,...lease}),
    sessionStop:z.strictObject({...holder,...lease}),
    /** Takes it out of the list. Its program ends a little later, and until then `sessionReopen` brings it back. */
    /** `along`: its extra shells, which the page shows only inside it. */
    sessionClose:z.strictObject({...session,along:z.array(z.uuid()).max(16).optional()}),
    sessionReopen:z.strictObject({...session,along:z.array(z.uuid()).max(16).optional()}),
    sessionForget:z.strictObject(session),
    sessionComplete:z.strictObject({...session,completed:z.boolean()}),
    /** The user looks at this session. */
    sessionSeen:z.strictObject(named),
    /** An empty title returns to the automatic name. */
    sessionRename:z.strictObject({...named,title:z.string().max(1000)}),
    /** Lists a session of an agent like one of the user. */
    sessionPin:z.strictObject({...named,pinned:z.boolean()}),
    /** Shows a connected folder in the file manager. Only a registered one, never a path from the page. */
    folderReveal:z.strictObject({...project,checkout:z.uuid().optional()}),
    folderBrowse:z.strictObject({path:path.path.optional()}),
};
/** So long a folder without a project waits for the window that got it. */
const reserved = 3600000;
/** They change nothing. After a defect in any other request the user has to look at the present state. */
const reads: ReadonlySet<string> = new Set<keyof typeof schemas>(["projectList","eventList","sessionList","sessionLists","conversationList","conversationFolders","sessionRead","sessionSeen","folderBrowse","folderReveal"]);
/** What each request of the page does. The page treats a change in another way than a reading, and a test compares both. */
export const requestKinds = (features: Feature[]) => new Map([
    ...Object.keys(schemas).map(name => [name,reads.has(name) ? "reading" : "action"] as const),
    ...features.flatMap(f => Object.entries(f.actions ?? {}).map(([name,{reads}]) => [name,reads ? "reading" : "action"] as const)),
]);
const isTyped = (issue: z.core.$ZodIssue) => issue.code === "custom" && issue.params?.typed === true;
/** A page stays open while CCC is updated or set back. No fault of either version, so nothing is written down. In Korean for a page that does not know the code yet. */
const otherPage = () => new ServerError("page-other","이 페이지와 실행 중인 CCC의 버전이 서로 다릅니다. 페이지를 새로고침하세요.");
/** What does not fit is a mistake of the user only in the fields they fill in. Otherwise the page built the request wrongly, unless it is the page of another version (`other`). */
function understood<T>(schema: z.ZodType<T>, value: unknown, attempt: Attempt, other: boolean): T {
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed.data;
    const {issues} = parsed.error;
    // Only names that the schema itself has. Anything else was sent, and could be a secret.
    const {shape = {}} = schema as {shape?: object};
    if (issues.every(isTyped)) {
        const [{message,path}] = issues, [field] = path;
        // A form with several fields shows it at the right one.
        const known = path.length === 1 && Object.hasOwn(shape,field);
        throw new ServerError("invalid",message,known ? {field} : undefined);
    }
    if (other) throw otherPage();
    attempt.fields = issues.slice(0,5).map(({path,code}) => (Object.hasOwn(shape,path[0] ?? "") ? String(path[0]) + ":" : "") + code);
    throw new ServerError("bad-request","The page sent a request that this server does not understand.");
}
type Input = { [K in keyof typeof schemas]: z.infer<typeof schemas[K]> };

/** Requests of the web page. Paths are accepted only to connect a folder, never to run something in it. */
export function sessionApi(ports: {
    projects: Projects;
    owner: OwnerClient;
    sessions: Omit<Sessions,"isStarting" | "hold" | "holdFolder" | "archiveOf" | "archiveLeft" | "decide"> & Partial<Pick<Sessions,"hold" | "isStarting" | "archiveOf" | "decide">>;
    events: Events;
    closing?: Pick<SessionClosing,"close" | "reopen">;
    features?: Feature[];
    operations?: Operations;
    changed(): Promise<void>;
    agents?(project: string): Pick<Registry,"list" | "seen" | "typed"> | undefined;
}) {
    const {projects,owner,sessions,events,closing,operations,features = []} = ports;
    const known = (id: string) => {
        if (!projects.list(true).some(p => p.id === id)) throw new ProjectError("unknown-project","Select a registered project.");
    };
    /** Refuses to take a folder away while a session works in it. */
    async function checkUnused(project: string, checkout: string) {
        const {sessions:open} = await sessions.list(project);
        const runs = open.some(s => s.state !== "exited" && s.state !== "lost" && "checkouts" in s.refs && s.refs.checkouts.includes(checkout));
        if (runs) throw new ProjectError("in-use","End the sessions in this folder first.");
    }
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
    /** The session is archived or brought back, and then its conversation in its own CLI. */
    async function completeSession(input: Input["sessionComplete"]) {
        const {project,id:session,completed} = input;
        const found = completed ? (await sessions.list(project)).sessions.find(s => s.id === session) : undefined;
        const news = found && "completed" in found && !found.completed ? found.refs.runtime : undefined;
        const value = await callAboutListed(owner,"complete",input);
        // Confirming it twice is not a second completion.
        if (news !== undefined) events.publish({type:"session.completed",project,session,data:{runtime:news}});
        // The session is archived in any case. The answer says what became of its conversation.
        const conversation = await sessions.archiveOf?.(project,session,completed).then(done => done && (done.inTool ? "tool" : "ccc"),error => {
            // Its files are gone, so there is nothing left to archive.
            if (error instanceof ServerError && error.code === "conversation-gone") return undefined;
            if (!(error instanceof ServerError)) noted("Archiving a conversation",error);
            return "refused" as const;
        });
        // No rule waits for that, but every window shows it again.
        if (!completed) events.publish({type:"session.unarchived",project,session});
        return conversation ? {...value,conversation} : value;
    }
    const unused = async (project: string) => !(await sessions.list(project)).sessions.length
        && !projects.list(true).find(p => p.id === project)?.checkouts.some(c => sessions.isStarting?.(project,c.id))
        && !features.some(f => f.needs?.(project));
    /** Folders without a project that a window got and has not used yet. */
    const handed = new Map<string,{client: string; at: number}>();
    const added = new Map(features.flatMap(f => Object.entries(f.actions ?? {})));
    const kinds = requestKinds(features);
    for (const name of added.keys()) if (Object.hasOwn(schemas,name)) throw new Error("Duplicate request: " + name);

    const actions: { [K in keyof Input]: (input: Input[K]) => unknown } = {
        eventList,
        async projectList({archived}) { await projects.look(); return {projects:projects.shown(archived)}; },
        /** `opened`: the folder of the project that this path is. */
        projectOpen:({path,name,loose}) => { const {project} = projects.open(path,name,loose); return published(projects.list(true).find(p => p.id === project.id)!); },
        async projectCreate({name,requestId}) {
            async function create() {
                const project = projects.create(name);
                // Then 변경 shows from the start what the agents do in there. Without Git it is a folder like any other.
                await change(project.checkouts[0].path,["init","--quiet"]).catch(() => undefined);
                return project;
            }
            // The answer can get lost, and a second request would make a second project with a similar name.
            return published(await (requestId && operations ? operations.run(requestId,JSON.stringify(["project.create",name]),create,nobodyCanTell) : create()));
        },
        /** One that was made and never used is given again, so that a dialog that was closed leaves nothing behind. */
        async projectLoose({client}) {
            const isOthers = (id: string) => { const given = handed.get(id); return given !== undefined && given.client !== client && Date.now() - given.at < reserved; };
            const hand = (id: string) => { if (client) handed.set(id,{client,at:Date.now()}); };
            for (const project of projects.untouched()) {
                if (isOthers(project.id) || !await unused(project.id) || isOthers(project.id)) continue;
                hand(project.id);
                return project;
            }
            const made = projects.loose();
            hand(made.id);
            return published(made);
        },
        projectRename:({project,name}) => projects.rename(project,name),
        projectTrust:({project,trusted}) => published(projects.trust(project,trusted)),
        projectArchive:({project,archived}) => published(projects.archive(project,archived)),
        checkoutConnect:({project,path}) => published(projects.connect(project,path)),
        async checkoutDisconnect({project,checkout}) {
            const release = sessions.hold?.(project,checkout);
            try {
                await checkUnused(project,checkout);
                const found = projects.located([]).find(p => p.id === project)?.checkouts.find(c => c.id === checkout);
                if (found) await askBeforeDisconnect(features,{path:found.path,connections:[{project,id:checkout}],earlier:found.earlier},true);
                return await published(projects.disconnect(project,checkout));
            } finally { release?.(); }
        },
        sessionList:({project}) => sessions.list(project),
        async sessionLists({projects:wanted}) {
            const lists = await Promise.allSettled(wanted.map(async project => ({project,...await sessions.list(project)})));
            return {lists:lists.flatMap(l => l.status === "fulfilled" ? [l.value] : [])};
        },
        conversationList:({project}) => { known(project); return sessions.past(project); },
        conversationFolders:() => sessions.pastFolders(),
        async conversationArchive({runtime,environment,profile,conversation,archived}) {
            const value = await sessions.archiveTalk({runtime,environment,profile},conversation,archived);
            // No session shows it, so nothing else tells the other windows.
            events.publish({type:"talk.archived",data:{archived}});
            return value;
        },
        // Whoever has this page is the user. The schema refuses a request that says something else.
        sessionStart:input => sessions.start({...input,origin:"user"}),
        sessionRead:input => owner.call("read",input),
        sessionClaim:input => input.open ? owner.call("claim",input) : callAboutListed(owner,"claim",input),
        sessionFence:input => fenceInput(owner,input),
        sessionInput(input) {
            if (/[\r\n]/.test(input.data)) ports.agents?.(input.project)?.typed(input.id);
            return owner.call("input",input);
        },
        sessionResize:input => owner.call("resize",input),
        sessionStop:input => callAboutListed(owner,"stop",input),
        async sessionClose({project,id,along = []}) {
            const own = closing && (await sessions.list(project)).sessions.filter(s => s.source === "ccc");
            if (!own?.some(s => s.id === id)) throw new ServerError("not-found","Refresh the session list.");
            return closing!.close(project,id,along.filter(one => own.some(s => s.id === one && s.parent === id)));
        },
        async sessionReopen({project,id,along}) { await closing?.reopen(project,id,along); },
        async sessionForget(input) {
            const value = await sessions.remove(input);
            // Its files stay. Without a session and open work of a feature nothing on the page leads there, so nobody has to ask for it any more.
            if (projects.list().some(p => p.id === input.project && p.loose) && await unused(input.project)) await published(projects.archive(input.project,true));
            return value;
        },
        async sessionComplete(input) {
            const decided = sessions.decide?.(input.id);
            try { return await completeSession(input); } finally { decided?.(); }
        },
        async sessionSeen({project,session}) {
            const agents = ports.agents?.(project);
            // A program in a shell can say by itself how it ended.
            if (agents?.list().some(a => a.id === session)) return void agents.seen(session);
            const shown = (await sessions.list(project)).sessions.find(s => s.id === session);
            if (shown?.source !== "ccc" || shown.state !== "running" || !shown.activity) return;
            await owner.call("seen",{project,id:session});
            events.publish({type:"session.seen",project,session});
        },
        async sessionRename({project,session,title}) {
            await sessions.rename(project,session,title);
            events.publish({type:"session.renamed",project,session});
        },
        async sessionPin({project,session,pinned}) {
            await sessions.pin(project,session,pinned);
            events.publish({type:"session.pinned",project,session});
        },
        folderReveal:async ({project,checkout}) => { await revealFolder(projects.resolve(project,checkout).cwd); return {}; },
        folderBrowse:({path}) => browseFolders(projects.list(true),path),
    };
    let lookedAt = 0;
    /** `remote`: another computer shows the page that asks. `other`: the page says that it is of another version. */
    return async (request: unknown, remote = false, other = false): Promise<{status: number; body: unknown}> => {
        // A name that CCC does not know came from outside and is not written to the log.
        const attempt: Attempt = {action:"unknown"};
        try {
            const {action,...params} = understood(z.looseObject({action:z.string()}),request,attempt,other);
            const feature = added.get(action);
            if (!feature && !Object.hasOwn(schemas,action)) throw otherPage();
            attempt.action = action;
            if (remote && (feature?.here || action === "folderReveal")) throw new ServerError("only-there","Only the page of the computer itself can do this.");
            const input = understood(feature?.input ?? schemas[action as keyof Input],params,attempt,other);
            if (input && typeof input === "object" && "project" in input && typeof input.project === "string") known(input.project);
            // Nobody waits for this one. It is for whatever looks at the folders next, and that also says if the list cannot be read.
            if (Date.now() - lookedAt > 3000) {
                lookedAt = Date.now();
                projects.look().catch(() => undefined);
            }
            attempt.changes = kinds.get(action) === "action";
            const run = (feature ? feature.run : actions[action as keyof Input]) as (value: unknown) => unknown;
            return {status:200,body:await run(input) ?? {}};
        } catch (error) { return failed(error,attempt); }
    };
}
