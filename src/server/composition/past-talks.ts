import { homedir } from "node:os";
import { join } from "node:path";
import { pastConversations, type PastConversation } from "../../agent/adapters/past.js";
import { profileClaudeDir, profileCodexDir } from "../../home-layout.js";
import type { Projects } from "../../project/application/projects.js";
import { getProjectId } from "../../utils.js";

/** The CLIs that tell which conversation they show, and open one by its ID. */
type Runtime = "claude" | "codex";
/** One that a CLI keeps for a folder of a project, with all that opens it again. */
export interface PastTalk extends PastConversation { runtime: Runtime; environment: "local" | "docker"; profile: string; checkout: string }
type Place = Pick<PastTalk,"runtime" | "environment" | "profile" | "checkout">;

/** Where a CLI on this computer keeps its files. */
const ownFolders = () => ({claude:process.env.CLAUDE_CONFIG_DIR || join(homedir(),".claude"),codex:process.env.CODEX_HOME || join(homedir(),".codex")});
const runtimes: Runtime[] = ["claude","codex"];
const shown = 200;

/** Conversations from before, whether CCC opened them or not. Only read, and nothing of them is kept. */
export function pastTalks({projects,profiles,report}: {projects: Pick<Projects,"list">; profiles(): string[]; report?(error: unknown): void}) {
    const files = pastConversations();
    async function at(place: Place, root: string) {
        const {runtime,environment,profile} = place, docker = environment === "docker", name = profile === "default" ? undefined : profile;
        const folder = docker ? runtime === "claude" ? profileClaudeDir(name) : profileCodexDir(name) : ownFolders()[runtime];
        return (await files[runtime](folder,docker ? "/project/" + getProjectId(root) : root)).map((talk): PastTalk => ({...talk,...place}));
    }
    const rootOf = (project: string, checkout: string) => projects.list(true).find(p => p.id === project)?.checkouts.find(c => c.id === checkout && c.state === "ready")?.path;
    return {
        /** The newest first. `incomplete`: some files could not be read. */
        async list(project: string, except: ReadonlySet<string>) {
            const found = projects.list(true).find(p => p.id === project)?.checkouts.filter(c => c.state === "ready") ?? [];
            const places = found.flatMap(({id:checkout,path}) => runtimes.flatMap(runtime => [
                {place:{runtime,environment:"local" as const,profile:"default",checkout},path},
                ...profiles().map(profile => ({place:{runtime,environment:"docker" as const,profile,checkout},path})),
            ]));
            let incomplete = false;
            const all = await Promise.all(places.map(({place,path}) => at(place,path).catch(error => {
                report?.(error);
                incomplete = true;
                return [];
            })));
            const talks = all.flat().filter(t => !except.has(t.id)).sort((a,b) => b.at - a.at);
            return {talks:talks.slice(0,shown),incomplete};
        },
        /** The one that the page names, if it is really there. */
        async find(project: string, place: Place, id: string) {
            const root = rootOf(project,place.checkout);
            return root === undefined ? undefined : (await at(place,root)).find(t => t.id === id);
        },
    };
}
export type PastTalks = ReturnType<typeof pastTalks>;
