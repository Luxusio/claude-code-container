import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { UnsafeFile } from "@ccc/safe-files";
import { ServerError } from "../../server/adapters/errors.js";
import { profileClaudeDir, profileCodexDir } from "../../home-layout.js";
import { claudeLine } from "../domain/claude.js";
import { codexLine } from "../domain/codex.js";
import { codexFiles, names } from "./codex-files.js";
import { transcript, type Transcript } from "./transcript.js";

export interface TalkPlace { runtime: "claude" | "codex"; environment: string; profile: string }

const exists = async (path: string) => { try { return (await stat(path)).isFile(); } catch { return false; } };
/** The ID of a conversation is unique, so the folder that Claude made out of the path does not matter. */
export async function claudeFile(folder: string, id: string) {
    const all = await names(join(folder,"projects"));
    for (const name of all) if (await exists(join(folder,"projects",name,id + ".jsonl"))) return join(folder,"projects",name,id + ".jsonl");
    return undefined;
}
export function folderOf({runtime,environment,profile}: TalkPlace) {
    const name = profile === "default" ? undefined : profile;
    if (environment === "docker") return runtime === "claude" ? profileClaudeDir(name) : profileCodexDir(name);
    return runtime === "claude" ? process.env.CLAUDE_CONFIG_DIR || join(homedir(),".claude") : process.env.CODEX_HOME || join(homedir(),".codex");
}
/** Below which folder the files of a place have to lie. Containers write in those of their profiles. */
export const boundOf = (place: TalkPlace) => place.environment === "docker" ? folderOf(place) : undefined;
export const isGone = (error: unknown) => ["ENOENT","ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");
/** How old the list of files may be in which a conversation is missing. Somebody who waits for its first words asks again all the time. */
const patience = 1000;
/** How long a further file of a conversation may stay unseen. */
const fresh = 5000;
/** The conversations that somebody looks at. Nothing of them is stored. */
export function talkFiles(kept = 12, codex = codexFiles()) {
    const open = new Map<string,Transcript>();
    async function find(place: TalkPlace, id: string) {
        const folder = folderOf(place), bound = boundOf(place), known = open.get(id);
        if (place.runtime === "claude") {
            if (known) return known;
            const path = await claudeFile(folder,id);
            return path === undefined ? undefined : transcript([path],claudeLine,bound);
        }
        // Codex goes on with a long conversation in further files.
        const paths = await codex.of(folder,id,patience,fresh);
        if (known && (!paths.length || known.goOn(paths))) return known;
        return paths.length ? transcript(paths,codexLine,bound) : undefined;
    }
    return {
        async read(place: TalkPlace, id: string) {
            for (let again = false;; again = true) {
                const found = await find(place,id);
                // A CLI writes its file with the first prompt.
                if (!found) return undefined;
                open.delete(id);
                open.set(id,found);
                for (const old of open.keys()) { if (open.size <= kept) break; open.delete(old); }
                try { return await found.read(); }
                catch (error) {
                    if (open.get(id) === found) open.delete(id);
                    if (error instanceof UnsafeFile) throw new ServerError("not-readable","The file of this conversation is no ordinary file in the folder of its tool. CCC did not open it.");
                    if (!isGone(error)) throw error;
                    // Its CLI moved it, for example into the archive, or deleted it.
                    if (place.runtime === "codex") codex.forget(folderOf(place));
                    if (again) return undefined;
                }
            }
        },
    };
}
export type TalkFiles = ReturnType<typeof talkFiles>;
