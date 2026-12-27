import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { profileClaudeDir, profileCodexDir } from "../../home-layout.js";
import { claudeLine } from "../domain/claude.js";
import { codexLine } from "../domain/codex.js";
import { transcript, type Transcript } from "./transcript.js";

export interface TalkPlace { runtime: "claude" | "codex"; environment: string; profile: string }

const names = async (folder: string) => { try { return await readdir(folder); } catch { return []; } };
const exists = async (path: string) => { try { return (await stat(path)).isFile(); } catch { return false; } };
/** The ID of a conversation is unique, so the folder that Claude made out of the path does not matter. */
export async function claudeFile(folder: string, id: string) {
    const all = await names(join(folder,"projects"));
    for (const name of all) if (await exists(join(folder,"projects",name,id + ".jsonl"))) return join(folder,"projects",name,id + ".jsonl");
    return undefined;
}
/** Codex keeps one folder a day. The newest come first, because a session that is open was used lately. */
async function codexFile(folder: string, id: string) {
    async function look(at: string, depth: number): Promise<string | undefined> {
        for (const name of (await names(at)).sort().reverse()) {
            if (!depth) { if (name.startsWith("rollout-") && name.endsWith(id + ".jsonl")) return join(at,name); }
            else if (/^\d+$/.test(name)) { const found = await look(join(at,name),depth - 1); if (found) return found; }
        }
        return undefined;
    }
    return look(join(folder,"sessions"),3);
}
export function folderOf({runtime,environment,profile}: TalkPlace) {
    const name = profile === "default" ? undefined : profile;
    if (environment === "docker") return runtime === "claude" ? profileClaudeDir(name) : profileCodexDir(name);
    return runtime === "claude" ? process.env.CLAUDE_CONFIG_DIR || join(homedir(),".claude") : process.env.CODEX_HOME || join(homedir(),".codex");
}
/** The conversations that somebody looks at. Nothing of them is stored. */
export function talkFiles(kept = 12) {
    const open = new Map<string,Transcript>();
    return {
        async read(place: TalkPlace, id: string) {
            let found = open.get(id);
            if (!found) {
                const path = await (place.runtime === "claude" ? claudeFile : codexFile)(folderOf(place),id);
                // A CLI writes its file with the first prompt.
                if (!path) return undefined;
                found = transcript(path,place.runtime === "claude" ? claudeLine : codexLine);
            }
            open.delete(id);
            open.set(id,found);
            for (const old of open.keys()) { if (open.size <= kept) break; open.delete(old); }
            return found.read();
        },
    };
}
export type TalkFiles = ReturnType<typeof talkFiles>;
