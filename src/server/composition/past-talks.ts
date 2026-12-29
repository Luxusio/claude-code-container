import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { separateFolder } from "../../account/adapters/profile-settings.js";
import { openConversations } from "../../agent/adapters/past-open.js";
import { pastConversations, type PastConversation } from "../../agent/adapters/past.js";
import { talkRuntimes, type TalkRuntime } from "../../agent/domain/index.js";
import { around, treeOf, treesOf } from "../../git/adapters/origins.js";
import { noteEarlierContainers, sharedTools } from "../../credentials/adapters/tool-folders.js";
import { ownToolFolder, profileClaudeDir, profileCodexDir } from "../../home-layout.js";
import { listProfiles } from "../../profile.js";
import type { Projects } from "../../project/application/projects.js";
import { realPath, realPathAsync, sameSpelling } from "../../real-path.js";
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
export interface Kept { talk: FoundTalk; cwd: string; inTool: boolean; archives: boolean; copyOf?: string; /** When this look began, see `settled`. */ look: number }
/** Conversations by the folder in which they were held. `project` and `checkout`: it is connected. `loose`: it stands for no project of the user.
 *  `origin`: it belongs to the project of this folder, as another working tree of its repository (`tree`) or as a folder inside of one (`inner`). */
export interface TalkFolder { path: string; origin?: string; tree?: true; branch?: string; inner?: true; project?: string; checkout?: string; loose?: true; talks: FoundTalk[]; /** There are earlier ones. */ older?: true }

/** Where a CLI on this computer keeps its files. */
const ownFolders = () => ({claude:process.env.CLAUDE_CONFIG_DIR || join(homedir(),".claude"),codex:process.env.CODEX_HOME || join(homedir(),".codex")});
/** Those of this computer also hold conversations of containers from the time when these shared them. Only the path tells where one was held. */
const sharedFolders = {
    gemini:() => join(process.env.GEMINI_CLI_HOME || homedir(),".gemini"),
    antigravity:() => join(homedir(),".gemini"),
    opencode:() => join(process.env.XDG_DATA_HOME || join(homedir(),".local/share"),"opencode"),
};
type Shared = keyof typeof sharedFolders;
const isShared = (runtime: TalkRuntime): runtime is Shared => Object.hasOwn(sharedFolders,runtime);
/** The apps of Claude and Codex make a new folder for every conversation that begins without a project. Those hold nothing that the user chose. */
const isScratch = (path: string) => /[\\/]scratch-workspaces(?:[\\/][0-9a-f-]{36}){2}[\\/][^\\/]+$/i.test(path) || /[\\/]Documents[\\/]Codex[\\/]\d{4}-\d\d-\d\d[\\/][^\\/]+$/i.test(path);
const isWithin = (outer: string, path: string) => { const inner = relative(outer,path); return !inner.startsWith("..") && !isAbsolute(inner); };
/** Tests and agents leave conversations in folders that the system throws away. Nobody has a project there, unless they connect it themselves.
 *  With the whole home folder in that place, as in the tests of CCC, it tells nothing. */
function isThrownAway(path: string) {
    const temporary = [tmpdir(),...(process.platform === "win32" ? [] : ["/tmp"])].flatMap(folder => { try { return [realPath(folder)]; } catch { return []; } });
    return temporary.some(folder => isWithin(folder,path) && !isWithin(folder,realHome()));
}
/** Where a folder belongs that is not the main folder of a project itself. Only Git tells. */
function belongs(path: string): Pick<TalkFolder,"origin" | "tree" | "branch" | "inner"> {
    const own = treeOf(path), outer = own || isScratch(path) ? undefined : around(path);
    const tree = own ?? (outer && treeOf(outer.root));
    // Opening this one connects it there without another question, so both sides have to say so.
    if (tree && outer && !tree.sure) return {};
    if (tree) return {origin:tree.origin,tree:true,...(outer ? {inner:true} : {}),...(tree.branch === undefined ? {} : {branch:tree.branch})};
    // Some keep their whole home folder in Git. What is in it are projects all the same.
    return outer && !sameSpelling(outer.root,realHome()) ? {origin:outer.root,inner:true} : {};
}
const isInside = (cwd: string) => /^\/project\/[^/]+-[0-9a-f]{12}(?:\/|$)/.test(cwd);
/** The project of a conversation in a container, as its container is named. */
const projectOf = (cwd: string) => cwd.split("/")[2];
/** OpenCode in a container has a database of its own since then. Only a container of an earlier version opens or archives what is in the one of this computer. */
const left = ({archives,...talk}: PastConversation): PastConversation => ({...talk,unopenable:true});
const shown = 200;
const inContainer = (path: string) => "/project/" + getProjectId(path);
/** Those that are archived take no room from the others. */
function newest<T extends FoundTalk>(talks: T[]) {
    const sorted = talks.sort((a,b) => b.at - a.at);
    return [...sorted.filter(t => !t.archived).slice(0,shown),...sorted.filter(t => t.archived).slice(0,shown)];
}
/** A connected folder inside of a repository is what the user chose as a project. */
const placeOf = (path: string) => treeOf(path) ? belongs(path) : {};
const realHome = () => { try { return realPath(homedir()); } catch { return homedir(); } };
interface Ports {
    projects: Pick<Projects,"list">;
    profiles(): string[];
    report?(error: unknown): void;
    /** A container that runs for a folder, in which its CLI can be asked. */
    container?: FindContainer;
    archive?(request: ToolArchive): Promise<boolean>;
    /** The containers that go on with the folders of this computer. Undefined: the engine does not answer. */
    earlier?(): Promise<Parameters<typeof noteEarlierContainers>[0] | undefined>;
}

/** Conversations from before, whether CCC opened them or not. Their files are only read. What is kept is which ones the user archived here. */
export function pastTalks({projects,profiles,report,container,archive = archiveInTool,earlier}: Ports) {
    /** How many files were there and not opened, for example a link in a folder that containers share. */
    let leftOut = 0;
    const files = pastConversations(() => { leftOut++; }), open = openConversations(), archived = archivedTalks();
    /** Those that are archived or brought back right now. The next wish about one waits, so that the last one counts. */
    const changing = new Map<string,Promise<unknown>>();
    /** Counts the looks and the wishes. A look that began before the last wish about a conversation says nothing about it. */
    let clock = 0;
    const settled = new Map<string,number>();
    const isOutdated = (key: string, look: number) => changing.has(key) || look < (settled.get(key) ?? 0);
    function kept(look: number, found: PastConversation[], placeOf: (cwd: string) => TalkPlace, opened?: ReadonlySet<string>) {
        const noted = archived.read();
        return found.map(({cwd,archivedAt,archives,copyOf,...talk}): Kept => {
            const place = placeOf(cwd), hidden = isArchived({at:talk.at,archivedAt},noted(place.runtime,talk.id));
            return {cwd,look,inTool:archivedAt !== undefined,archives:archives === true,...(copyOf === undefined ? {} : {copyOf}),
                talk:{...talk,...place,...(opened?.has(talk.id) ? {open:true as const} : {}),...(hidden ? {archived:true as const} : {})}};
        });
    }
    /** Until the engine has said which containers are left, nothing counts as lost. It can start after CCC, so it is asked again. */
    let isKnown = false, askedAt = -Infinity;
    function ask() {
        if (isKnown || !earlier || Date.now() - askedAt < 30_000) return;
        askedAt = Date.now();
        void earlier().then(left => { if (left) { noteEarlierContainers(left,listProfiles()); isKnown = true; } }).catch((error: unknown) => report?.(error));
    }
    ask();
    /** Containers of each profile have folders of their own, which for Gemini and Antigravity lie elsewhere if the profile has settings of its own. */
    async function shared(runtime: Shared): Promise<Kept[]> {
        ask();
        const look = ++clock, all = profiles(), own = all.flatMap(profile => {
            const folder = runtime === "opencode" ? undefined : separateFolder(".gemini",profile);
            return folder === undefined ? [] : [{profile,folder}];
        });
        const listed = all.filter(profile => !own.some(o => o.profile === profile)), place = runtime === "opencode" ? ".local/share/opencode" : ".gemini";
        const others = all.find(p => !own.some(o => o.profile === p)) ?? "default";
        const notes = listed.map(profile => ({profile,projects:sharedTools(profile)}));
        const sharedBy = (cwd: string, isNow = true) => notes.find(({projects}) => projects.get(projectOf(cwd)) === isNow)?.profile;
        const holder = (cwd: string) => sharedBy(cwd) ?? sharedBy(cwd,false) ?? others;
        const local = {runtime,environment:"local" as const,profile:"default"}, inside = (profile: string) => ({runtime,environment:"docker" as const,profile});
        const found = await Promise.all([
            ...listed.map(profile => files[runtime](ownToolFolder(place,profile)).then(found => kept(look,found.filter(talk => isInside(talk.cwd)),() => inside(profile)))),
            files[runtime](sharedFolders[runtime]()).then(found => kept(look,runtime === "opencode" ? found.map(talk => isKnown && isInside(talk.cwd) && !sharedBy(talk.cwd) ? left(talk) : talk) : found,
                cwd => isInside(cwd) ? inside(holder(cwd)) : local)),
            ...own.map(({profile,folder}) => files[runtime](folder).then(found => kept(look,found,() => inside(profile)))),
        ]);
        // A profile began with copies of what this computer had. The one with which somebody went on counts, and before that the one whose container held it.
        const newest = new Map<string,Kept>(), isHeld = ({talk,cwd}: Kept) => isInside(cwd) && talk.profile === holder(cwd);
        for (const one of found.flat()) {
            const other = newest.get(one.talk.id);
            if (!other || one.talk.at > other.talk.at || one.talk.at === other.talk.at && isHeld(one) && !isHeld(other)) newest.set(one.talk.id,one);
        }
        return [...newest.values()];
    }
    async function at({runtime,environment,profile}: TalkPlace): Promise<Kept[]> {
        if (isShared(runtime)) return (await shared(runtime)).filter(({talk}) => talk.environment === environment && talk.profile === profile);
        const name = profile === "default" ? undefined : profile;
        const folder = environment === "local" ? ownFolders()[runtime] : runtime === "claude" ? profileClaudeDir(name) : profileCodexDir(name);
        const look = ++clock, [found,opened] = await Promise.all([files[runtime](folder,environment === "docker"),open[runtime](folder)]);
        return kept(look,found,() => ({runtime,environment,profile}),opened);
    }
    /** `incomplete`: some files could not be read. */
    async function everywhere() {
        const looks = talkRuntimes.flatMap(runtime => isShared(runtime) ? [() => shared(runtime)] : [{runtime,environment:"local" as const,profile:"default"},
            ...profiles().map(profile => ({runtime,environment:"docker" as const,profile}))].map(place => () => at(place)));
        const before = leftOut;
        let incomplete = false;
        const all = await Promise.all(looks.map(look => look().catch((error): Kept[] => {
            report?.(error);
            incomplete = true;
            return [];
        })));
        // A copy that nobody went on with says the same as its original, which is in the list.
        const found = all.flat(), originals = new Set(found.map(k => k.talk.runtime === "claude" ? k.talk.id : undefined));
        return {kept:found.filter(k => k.copyOf === undefined || !originals.has(k.copyOf)),incomplete:incomplete || leftOut !== before};
    }
    const connected = () => projects.list(true).flatMap(p => p.checkouts).filter(c => c.state === "ready");
    /** Where a connected folder was before it moved, without the places that another one has now. */
    function before({earlier = []}: {earlier?: readonly string[]}) {
        const taken = earlier.length ? connected() : [];
        return earlier.filter(path => !taken.some(c => sameSpelling(c.path,path)));
    }
    /** Real paths of the folders on this computer in which conversations began. One that is gone may have moved with a connected folder.
     *  Otherwise it has none. */
    async function realPaths(kept: Kept[]) {
        const paths = [...new Set(kept.filter(k => k.talk.environment === "local").map(k => k.cwd))];
        const moved = connected().flatMap(c => before(c).map(earlier => ({earlier,path:c.path})));
        return new Map(await Promise.all(paths.map(async path => {
            const home = moved.find(m => isWithin(m.earlier,path));
            return [path,await realPathAsync(path).catch(() => home && realPathAsync(join(home.path,relative(home.earlier,path)))).catch(() => undefined)] as const;
        })));
    }
    /** What containers call this folder, and called it where it was before. */
    const names = (folder: {path: string; earlier?: readonly string[]}) => [folder.path,...before(folder)].map(inContainer);
    /** Whether a conversation began in this folder. */
    async function of(folder: {path: string; earlier?: readonly string[]}, kept: Kept[]) {
        const {path} = folder, real = await realPaths(kept), inside = names(folder);
        return kept.filter(({talk,cwd}) => {
            if (talk.environment === "docker") return inside.includes(cwd);
            const place = real.get(cwd);
            return place !== undefined && sameSpelling(place,path);
        }).map(k => k.talk);
    }
    /** The folder on this computer that a container shows under this path, if a project has it. */
    const outside = (cwd: string) => connected().find(c => names(c).includes(cwd))?.path;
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
        const task = before.catch(() => undefined).then(() => change(place,id,wanted)).finally(() => {
            settled.set(key,++clock);
            if (changing.get(key) === task) changing.delete(key);
        });
        changing.set(key,task);
        return task;
    }
    const ready = (project: string) => projects.list(true).find(p => p.id === project)?.checkouts.filter(c => c.state === "ready") ?? [];
    return {
        everywhere,
        setArchived,
        /** What its CLI did about a conversation since CCC last knew, for the sessions that showed it. Undefined: nothing new.
         *  Call `known` once they all say so. Until then it stays news. */
        news({talk:{runtime,id,archived:hidden},inTool,look}: Kept): {archived: boolean; known(): void} | undefined {
            const noted = archived.read()(runtime,id), key = keyOf(runtime,id);
            if (isOutdated(key,look)) return undefined;
            const once = (act: () => void) => () => { if (!isOutdated(key,look)) act(); };
            if (inTool && hidden) return {archived:true,known:once(() => { if (!noted?.inTool) archived.note(runtime,id,{archived:true,at:Date.now(),inTool:true}); })};
            if (inTool || !noted?.inTool) return undefined;
            return {archived:false,known:once(() => archived.drop(runtime,id))};
        },
        /** The user took back an archived session, but its CLI refused to. The lists of CCC show it, until that CLI archives it once more. */
        showAnyway({runtime}: TalkPlace, id: string) {
            settled.set(keyOf(runtime,id),++clock);
            archived.note(runtime,id,{archived:false,at:Date.now(),inTool:false});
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
            const talks = await Promise.all(ready(project).map(async folder => (await of(folder,left)).map((talk): PastTalk => ({...talk,checkout:folder.id}))));
            return {talks:newest(talks.flat()),incomplete};
        },
        /** All by folder, the one with the newest first, whether it is a project or not. Those of archived projects are left out. `except`: sessions show them.
         *  `unplaced`: how many a container keeps for a folder that nothing here names. Its path in the container does not tell where it is. */
        async folders({kept,incomplete}: Awaited<ReturnType<typeof everywhere>>, except: ReadonlySet<string>) {
            const real = await realPaths(kept), folders: TalkFolder[] = [], hidden: string[] = [], away: string[] = [], at = new Map<string,TalkFolder>();
            const isHidden = (path?: string) => path !== undefined && hidden.some(h => sameSpelling(h,path));
            function add(path: string) {
                if (isHidden(path)) return undefined;
                const known = folders.find(f => sameSpelling(f.path,path));
                if (known) return known;
                const place = belongs(path), folder: TalkFolder = {path,...place,...(!place.origin && isScratch(path) ? {loose:true} : {}),talks:[]};
                if (isHidden(place.origin)) { hidden.push(path); return undefined; }
                folders.push(folder);
                return folder;
            }
            for (const {id:project,loose,archived:put,checkouts} of projects.list(true)) for (const {id:checkout,path,state} of checkouts) {
                if (put && !loose) hidden.push(path);
                else if (state === "away") away.push(path);
                else if (state === "ready") folders.push({path,project,checkout,...(loose ? {loose} : placeOf(path)),talks:[]});
            }
            for (const [cwd,path] of real) {
                const isKnown = path !== undefined && folders.some(f => sameSpelling(f.path,path));
                const folder = path === undefined || !isKnown && isThrownAway(path) ? undefined : add(path);
                if (folder) at.set(cwd,folder);
            }
            // A container names a folder only by a hash of its path. Git knows more folders than those of conversations on this computer.
            for (const source of new Set(folders.filter(f => !f.loose).map(f => f.origin ?? f.path))) for (const path of [source,...treesOf(source)]) add(path);
            for (const source of [...hidden]) hidden.push(...treesOf(source));
            const known = connected(), inside = new Map(folders.flatMap(f => names(known.find(c => c.id === f.checkout) ?? f).map(name => [name,f] as const))), placed = new Set([...hidden,...away].map(inContainer));
            let unplaced = 0;
            for (const {talk,cwd} of kept) {
                const folder = talk.environment === "docker" ? inside.get(cwd) : at.get(cwd);
                if (folder) { if (!except.has(talk.id)) folder.talks.push(talk); }
                else if (talk.environment === "docker" && cwd.startsWith("/project/") && !placed.has(cwd)) unplaced++;
            }
            return {folders:folders.filter(f => f.talks.length).map(f => { const talks = newest([...f.talks]); return {...f,talks,...(talks.length < f.talks.length ? {older:true as const} : {})}; }).sort((a,b) => b.talks[0].at - a.talks[0].at),unplaced,incomplete};
        },
        /** The one that the page names, if it is really there. */
        async find(project: string, {checkout,...place}: Place, id: string): Promise<PastTalk | undefined> {
            const root = ready(project).find(c => c.id === checkout);
            if (root === undefined) return undefined;
            const talk = (await of(root,(await at(place)).filter(k => k.talk.id === id)))[0];
            return talk && {...talk,checkout};
        },
    };
}
export type PastTalks = ReturnType<typeof pastTalks>;
