import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { featureDirectory } from "../../server/adapters/json-store.js";
import type { FeatureContext } from "../../server/presentation/feature.js";
import { claudeFile, folderOf } from "../../talk/adapters/files.js";
import type { Place } from "../domain/index.js";

type Context = Pick<FeatureContext,"projects" | "sessions" | "services" | "report">;
const title = "메인 에이전트", client = randomUUID();
/** The conversation of an earlier CLI cannot be opened. A new one gets it from CCC. */
const cannotContinue = new Set(["conversation-unknown","conversation-gone","conversation-unverified","conversation-open","other-account","not-found","unsupported"]);
export const codeOf = (error: unknown) => error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "internal";

/** Claude Code of the user, unchanged and with their own login, in a terminal of CCC. Its folder is empty and private: it reads and writes no files. */
export function claudeEngine({projects,sessions,services,report}: Context, instructions: string) {
    /** The project that holds its terminal. */
    function home() {
        const folder = join(featureDirectory("assistant"),"folder");
        mkdirSync(folder,{recursive:true,mode:0o700});
        return projects.own(folder,title);
    }
    async function start(project: string, resumeOf?: string): Promise<Place> {
        // An agent's own session: it is not in the list of the user, and is not opened again unasked.
        const {id} = await sessions.start({project,environment:"local",runtime:"claude",origin:"agent",client,cols:100,rows:30,requestId:randomUUID(),title,main:instructions,linked:true,
            ...(resumeOf ? {resumeOf} : {})});
        return {project,session:id};
    }
    /** Claude removes old conversations by itself, and does not open one that it no longer has. */
    async function isKept({session}: Place) {
        const id = services.accounts?.conversationsOf?.([session]).get(session);
        return id === undefined || await claudeFile(folderOf({runtime:"claude",environment:"local",profile:"default"}),id) !== undefined;
    }
    return {
        home,
        async open(earlier: Place | undefined) {
            const project = home();
            if (earlier?.project === project && await isKept(earlier)) try { return {place:await start(project,earlier.session),continued:true}; }
            catch (error) { if (!cannotContinue.has(codeOf(error))) throw error; }
            return {place:await start(project),continued:false};
        },
        async runs({project,session}: Place) {
            try {
                const state = (await sessions.list(project)).sessions.find(s => s.id === session)?.state;
                return state === "running" ? true : state === "unknown" ? undefined : false;
            } catch (error) {
                if (codeOf(error) === "unknown-project") return false;
                report(error);
                return undefined;
            }
        },
    };
}
