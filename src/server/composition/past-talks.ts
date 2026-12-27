import { homedir } from "node:os";
import { join } from "node:path";
import { separateFolder } from "../../account/adapters/profile-settings.js";
import { openConversations } from "../../agent/adapters/past-open.js";
import { pastConversations, type PastConversation } from "../../agent/adapters/past.js";
import { talkRuntimes, type TalkRuntime } from "../../agent/domain/conversation.js";
import { profileClaudeDir, profileCodexDir } from "../../home-layout.js";
import type { Projects } from "../../project/application/projects.js";
import { realPathAsync, sameSpelling } from "../../real-path.js";
import { getProjectId } from "../../utils.js";
import { archivedTalks, isArchived } from "../adapters/archived-talks.js";
import { ServerError } from "../adapters/errors.js";
import { archiveInTool, type ToolArchive } from "../adapters/tool-archive.js";
import type { FindContainer } from "./agent-start.js";

/** A conversation, and all but the folder that opens it again. `open`: its CLI has it open now. */
export interface FoundTalk extends Omit<PastConversation,"cwd" | "archivedAt" | "archives" | "copyOf"> { runtime: TalkRuntime; environment: "local" | "docker"; profile: string; open?: true; archived?: true }
/** One that a CLI keeps for a folder of a project. */
export interface PastTalk extends FoundTalk { checkout: string }
type Place = Pick<PastTalk,"runtime" | "environment" | "profile" | "checkout">;
/** Which conversation of which CLI, without the folder. */
export type TalkPlace = Omit<Place,"checkout">;
/** `inTool`: its CLI has it archived. `archives`: that has a command for it. */
export interface Kept { talk: FoundTalk; cwd: string; inTool: boolean; archives: boolean; copyOf?: string }
/** Conversations by the folder in which they were held. `project` and `checkout`: it is connected. `loose`: it stands for no project of the user. */
export interface TalkFolder { path: string; project?: string; checkout?: string; loose?: true; talks: FoundTalk[] }

/** Where a CLI on this computer keeps its files. */
const ownFolders = () => ({claude:process.env.CLAUDE_CONFIG_DIR || join(homedir(),".claude"),codex:process.env.CODEX_HOME || join(homedir(),".codex")});
/** These have one folder for this computer and for every container that shares it. Only the path of a conversation tells where it was held. */
const sharedFolders = {
    gemini:() => join(process.env.GEMINI_CLI_HOME || homedir(),".gemini"),
    antigravity:() => join(homedir(),".gemini"),
    opencode:() => join(process.env.XDG_DATA_HOME || join(homedir(),".local/share"),"opencode"),
};
type Shared = keyof typeof sharedFolders;
const isShared = (runtime: TalkRuntime): runtime is Shared => Object.hasOwn(sharedFolders,runtime);
/** The apps of Claude and Codex make a new folder for every conversation that begins without a project. Those hold nothing that the user chose. */
const isScratch = (path: string) => /[\\/]scratch-workspaces(?:[\\/][0-9a-f-]{36}){2}[\\/][^\\/]+$/i.test(path) || /[\\/]Documents[\\/]Codex[\\/]\d{4}-\d\d-\d\d[\\/][^\\/]+$/i.test(path);
const isInside = (cwd: string) => /^\/project\/[^/]+-[0-9a-f]{12}(?:\/|$)/.test(cwd);
const shown = 200;
const inContainer = (path: string) => "/project/" + getProjectId(path);
/** Those that are archived take no room from the others. */
function newest<T extends FoundTalk>(talks: T[]) {
    const sorted = talks.sort((a,b) => b.at - a.at);
    return [...sorted.filter(t => !t.archived).slice(0,shown),...sorted.filter(t => t.archived).slice(0,shown)];
}
interface Ports {
    projects: Pick<Projects,"list">;
    profiles(): string[];
    report?(error: unknown): void;
    /** A container that runs for a folder, in which its CLI can be asked. */
    container?: FindContainer;
    archive?(request: ToolArchive): Promise<boolean>;
}

/** Conversations from before, whether CCC opened them or not. Their files are only read. What is kept is which ones the user archived here. */
export function pastTalks({projects,profiles,report,container,archive = archiveInTool}: Ports) {
    const files = pastConversations(), open = openConversations(), archived = archivedTalks();
    /** Those that are archived or brought back right now. The next wish about one waits, so that the last one counts. */
    const changing = new Map<string,Promise<unknown>>();
    function kept(found: PastConversation[], placeOf: (cwd: string) => TalkPlace, opened?: ReadonlySet<string>) {
        const noted = archived.read();
        return found.map(({cwd,archivedAt,archives,copyOf,...talk}): Kept => {
            const place = placeOf(cwd), hidden = isArchived({at:talk.at,archivedAt},noted(place.runtime,talk.id));
            return {cwd,inTool:archivedAt !== undefined,archives:archives === true,...(copyOf === undefined ? {} : {copyOf}),
                talk:{...talk,...place,...(opened?.has(talk.id) ? {open:true as const} : {}),...(hidden ? {archived:true as const} : {})}};
        });
    }
    /** A profile with settings of its own has its own folder of Gemini and Antigravity. */
    async function shared(runtime: Shared): Promise<Kept[]> {
        const all = profiles(), own = all.flatMap(profile => {
            const folder = runtime === "opencode" ? undefined : separateFolder(".gemini",profile);
            return folder === undefined ? [] : [{profile,folder}];
        });
        const others = all.find(p => !own.some(o => o.profile === p)) ?? "default";
        const local = {runtime,environment:"local" as const,profile:"default"}, inside = (profile: string) => ({runtime,environment:"docker" as const,profile});
        return (await Promise.all([
            files[runtime](sharedFolders[runtime]()).then(found => kept(found,cwd => isInside(cwd) ? inside(others) : local)),
            ...own.map(({profile,folder}) => files[runtime](folder).then(found => kept(found,() => inside(profile)))),
        ])).flat();
    }
    async function at({runtime,environment,profile}: TalkPlace): Promise<Kept[]> {
        if (isShared(runtime)) return (await shared(runtime)).filter(({talk}) => talk.environment === environment && talk.profile === profile);
        const name = profile === "default" ? undefined : profile;
        const folder = environment === "local" ? ownFolders()[runtime] : runtime === "claude" ? profileClaudeDir(name) : profileCodexDir(name);
        const [found,opened] = await Promise.all([files[runtime](folder),open[runtime](folder)]);
        return kept(found,() => ({runtime,environment,profile}),opened);
    }
    /** `incomplete`: some files could not be read. */
    async function everywhere() {
        const looks = talkRuntimes.flatMap(runtime => isShared(runtime) ? [() => shared(runtime)] : [{runtime,environment:"local" as const,profile:"default"},
            ...profiles().map(profile => ({runtime,environment:"docker" as const,profile}))].map(place => () => at(place)));
        let incomplete = false;
        const all = await Promise.all(looks.map(look => look().catch((error): Kept[] => {
            report?.(error);
            incomplete = true;
            return [];
        })));
        // A copy that nobody went on with says the same as its original, which is in the list.
        const found = all.flat(), originals = new Set(found.map(k => k.talk.runtime === "claude" ? k.talk.id : undefined));
        return {kept:found.filter(k => k.copyOf === undefined || !originals.has(k.copyOf)),incomplete};
    }
    /** Real paths of the folders on this computer in which conversations began. Those that are gone have none. */
    async function realPaths(kept: Kept[]) {
        const paths = [...new Set(kept.filter(k => k.talk.environment === "local").map(k => k.cwd))];
        return new Map(await Promise.all(paths.map(async path => [path,await realPathAsync(path).catch(() => undefined)] as const)));
    }
    /** Whether a conversation began in this folder. */
    async function of(path: string, kept: Kept[]) {
        const real = await realPaths(kept), inside = inContainer(path);
        return kept.filter(({talk,cwd}) => {
            if (talk.environment === "docker") return cwd === inside;
            const folder = real.get(cwd);
            return folder !== undefined && sameSpelling(folder,path);
        }).map(k => k.talk);
    }
    /** The folder on this computer that a container shows under this path, if a project has it. */
    const outside = (cwd: string) => projects.list(true).flatMap(p => p.checkouts).find(c => c.state === "ready" && inContainer(c.path) === cwd)?.path;
    /** Lets its own CLI do it. False if that has no way, or none that works now. */
    async function askTool({talk:{runtime,environment,profile,id},cwd,archives}: Kept, wanted: boolean) {
        if (!archives) return false;
        const request = {runtime,id,archived:wanted}, name = profile === "default" ? undefined : profile;
        if (environment === "local") return archive({...request,cwd:homedir(),
            // Codex on Windows does not find its folder the way Node does. It has to be the one in which CCC found the conversation.
            ...(runtime === "codex" ? {env:{CODEX_HOME:ownFolders().codex}} : {})});
        const path = outside(cwd), running = path === undefined || !container ? undefined : await Promise.resolve().then(() => container(path,path,name)).catch(() => undefined);
        return running !== undefined && await archive({...request,cwd:path!,container:running});
    }
    const keyOf = (runtime: string, id: string) => runtime + " " + id;
    /** Both sides say the same afterwards. Where the CLI cannot be asked, only the lists of CCC change. */
    async function change(place: TalkPlace, id: string, wanted: boolean): Promise<{inTool: boolean}> {
        const {runtime} = place, find = async () => (await at(place)).find(k => k.talk.id === id), found = await find();
        if (!found) throw new ServerError("conversation-gone","The CLI no longer keeps this conversation.");
        if (wanted && found.talk.open) throw new ServerError("conversation-open","This conversation is open in another program.");
        let inTool = found.inTool === wanted;
        if (!inTool) try { inTool = await askTool(found,wanted); }
        catch (error) {
            // Another program may have done the same meanwhile.
            inTool = (await find())?.inTool === wanted;
            if (!inTool) throw new ServerError("archive-refused","The CLI did not archive or restore this conversation: " + (error instanceof Error ? error.message : ""));
        }
        if (inTool && !wanted) archived.drop(runtime,id);
        else archived.note(runtime,id,{archived:wanted,at:Date.now(),inTool});
        return {inTool};
    }
    function setArchived(place: TalkPlace, id: string, wanted: boolean) {
        const key = keyOf(place.runtime,id), before = changing.get(key) ?? Promise.resolve();
        const task = before.catch(() => undefined).then(() => change(place,id,wanted)).finally(() => { if (changing.get(key) === task) changing.delete(key); });
        changing.set(key,task);
        return task;
    }
    const ready = (project: string) => projects.list(true).find(p => p.id === project)?.checkouts.filter(c => c.state === "ready") ?? [];
    return {
        everywhere,
        setArchived,
        /** What its CLI did about a conversation since CCC last knew, for the sessions that showed it. Undefined: nothing new. */
        news({talk:{runtime,id,archived:hidden},inTool}: Kept): boolean | undefined {
            const noted = archived.read()(runtime,id);
            if (changing.has(keyOf(runtime,id))) return undefined;
            if (inTool && hidden) {
                if (!noted?.inTool) archived.note(runtime,id,{archived:true,at:Date.now(),inTool:true});
                return true;
            }
            if (inTool || !noted?.inTool) return undefined;
            archived.drop(runtime,id);
            return false;
        },
        /** Before a session goes on with it. Some CLIs do not open one that is archived. */
        async wake(place: TalkPlace, id: string) {
            const noted = archived.read()(place.runtime,id);
            const found = place.runtime === "claude" ? undefined : (await at(place).catch((error): Kept[] => { report?.(error); return []; })).find(k => k.talk.id === id);
            if (found?.inTool && found.archives) await setArchived(place,id,false);
            else if (noted) archived.drop(place.runtime,id);
        },
        /** The newest first. */
        async list(project: string, {kept,incomplete}: Awaited<ReturnType<typeof everywhere>>, except: ReadonlySet<string>) {
            const left = kept.filter(k => !except.has(k.talk.id));
            const talks = await Promise.all(ready(project).map(async ({id:checkout,path}) => (await of(path,left)).map((talk): PastTalk => ({...talk,checkout}))));
            return {talks:newest(talks.flat()),incomplete};
        },
        /** All by folder, the one with the newest first, whether it is a project or not. Those of archived projects are left out. `except`: sessions show them.
         *  `unplaced`: how many a container keeps for a folder that nothing here names. Its path in the container does not tell where it is. */
        async folders({kept,incomplete}: Awaited<ReturnType<typeof everywhere>>, except: ReadonlySet<string>) {
            const real = await realPaths(kept), folders: TalkFolder[] = [], hidden: string[] = [], at = new Map<string,TalkFolder>();
            for (const {id:project,loose,archived:put,checkouts} of projects.list(true)) for (const {id:checkout,path,state} of checkouts) {
                if (put && !loose) hidden.push(path);
                else if (state === "ready") folders.push({path,project,checkout,...(loose ? {loose} : {}),talks:[]});
            }
            for (const [cwd,path] of real) {
                if (path === undefined || hidden.some(h => sameSpelling(h,path))) continue;
                let folder = folders.find(f => sameSpelling(f.path,path));
                if (!folder) folders.push(folder = {path,...(isScratch(path) ? {loose:true} : {}),talks:[]});
                at.set(cwd,folder);
            }
            const inside = new Map(folders.map(f => [inContainer(f.path),f])), hiddenInside = new Set(hidden.map(inContainer));
            let unplaced = 0;
            for (const {talk,cwd} of kept) {
                const folder = talk.environment === "docker" ? inside.get(cwd) : at.get(cwd);
                if (folder) { if (!except.has(talk.id)) folder.talks.push(talk); }
                else if (talk.environment === "docker" && cwd.startsWith("/project/") && !hiddenInside.has(cwd)) unplaced++;
            }
            return {folders:folders.filter(f => f.talks.length).map(f => ({...f,talks:newest(f.talks)})).sort((a,b) => b.talks[0].at - a.talks[0].at),unplaced,incomplete};
        },
        /** The one that the page names, if it is really there. */
        async find(project: string, {checkout,...place}: Place, id: string): Promise<PastTalk | undefined> {
            const root = ready(project).find(c => c.id === checkout)?.path;
            if (root === undefined) return undefined;
            const talk = (await of(root,(await at(place)).filter(k => k.talk.id === id)))[0];
            return talk && {...talk,checkout};
        },
    };
}
export type PastTalks = ReturnType<typeof pastTalks>;
