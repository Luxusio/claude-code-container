import { homedir } from "node:os";
import { join } from "node:path";
import { openConversations } from "../../agent/adapters/past-open.js";
import { pastConversations, type PastConversation } from "../../agent/adapters/past.js";
import { profileClaudeDir, profileCodexDir } from "../../home-layout.js";
import type { Projects } from "../../project/application/projects.js";
import { realPathAsync, sameSpelling } from "../../real-path.js";
import { getProjectId } from "../../utils.js";

/** The CLIs that tell which conversation they show, and open one by its ID. */
type Runtime = "claude" | "codex";
/** A conversation, and all but the folder that opens it again. `open`: its CLI has it open now. */
export interface FoundTalk extends Omit<PastConversation,"cwd"> { runtime: Runtime; environment: "local" | "docker"; profile: string; open?: true }
/** One that a CLI keeps for a folder of a project. */
export interface PastTalk extends FoundTalk { checkout: string }
type Place = Pick<PastTalk,"runtime" | "environment" | "profile" | "checkout">;
interface Kept { talk: FoundTalk; cwd: string }

/** Where a CLI on this computer keeps its files. */
const ownFolders = () => ({claude:process.env.CLAUDE_CONFIG_DIR || join(homedir(),".claude"),codex:process.env.CODEX_HOME || join(homedir(),".codex")});
const runtimes: Runtime[] = ["claude","codex"];
const shown = 200;
const inContainer = (path: string) => "/project/" + getProjectId(path);
const newest = <T extends {at: number}>(talks: T[]) => talks.sort((a,b) => b.at - a.at).slice(0,shown);

/** Conversations from before, whether CCC opened them or not. Only read, and nothing of them is kept. */
export function pastTalks({projects,profiles,report}: {projects: Pick<Projects,"list">; profiles(): string[]; report?(error: unknown): void}) {
    const files = pastConversations(), open = openConversations();
    async function at({runtime,environment,profile}: Omit<Place,"checkout">): Promise<Kept[]> {
        const name = profile === "default" ? undefined : profile;
        const folder = environment === "local" ? ownFolders()[runtime] : runtime === "claude" ? profileClaudeDir(name) : profileCodexDir(name);
        const [found,opened] = await Promise.all([files[runtime](folder),open[runtime](folder)]);
        return found.map(({cwd,...talk}) => ({cwd,talk:{...talk,runtime,environment,profile,...(opened.has(talk.id) ? {open:true as const} : {})}}));
    }
    /** `incomplete`: some files could not be read. */
    async function everywhere() {
        const places = runtimes.flatMap(runtime => [{runtime,environment:"local" as const,profile:"default"},
            ...profiles().map(profile => ({runtime,environment:"docker" as const,profile}))]);
        let incomplete = false;
        const all = await Promise.all(places.map(place => at(place).catch((error): Kept[] => {
            report?.(error);
            incomplete = true;
            return [];
        })));
        return {kept:all.flat(),incomplete};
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
    const ready = (project: string) => projects.list(true).find(p => p.id === project)?.checkouts.filter(c => c.state === "ready") ?? [];
    return {
        /** The newest first. */
        async list(project: string, except: ReadonlySet<string>) {
            const {kept,incomplete} = await everywhere(), left = kept.filter(k => !except.has(k.talk.id));
            const talks = await Promise.all(ready(project).map(async ({id:checkout,path}) => (await of(path,left)).map((talk): PastTalk => ({...talk,checkout}))));
            return {talks:newest(talks.flat()),incomplete};
        },
        /** Those of folders that are no project, by folder, the one with the newest first. `unplaced`: how many a container keeps for a folder
         *  that nothing here names. Its path in the container does not tell where it is. */
        async elsewhere() {
            const {kept,incomplete} = await everywhere(), real = await realPaths(kept);
            const known = projects.list(true).flatMap(p => p.checkouts.map(c => c.path)), folders = new Map<string,FoundTalk[]>();
            for (const path of real.values()) if (path !== undefined && !known.some(k => sameSpelling(k,path))) folders.set(path,[]);
            const inside = new Map([...folders.keys()].map(path => [inContainer(path),path])), knownInside = new Set(known.map(inContainer));
            let unplaced = 0;
            for (const {talk,cwd} of kept) {
                const path = talk.environment === "docker" ? inside.get(cwd) : real.get(cwd);
                if (path !== undefined) folders.get(path)?.push(talk);
                else if (talk.environment === "docker" && cwd.startsWith("/project/") && !knownInside.has(cwd)) unplaced++;
            }
            const all = [...folders].map(([path,talks]) => ({path,talks:newest(talks)})).filter(f => f.talks.length);
            return {folders:all.sort((a,b) => b.talks[0].at - a.talks[0].at),unplaced,incomplete};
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
