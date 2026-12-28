import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { openFile, UnsafeFile } from "@ccc/safe-files";
import { separateFolder } from "../../account/adapters/profile-settings.js";
import { ownToolFolder } from "../../home-layout.js";
import { antigravityLine } from "../domain/antigravity.js";
import { claudeLine } from "../domain/claude.js";
import { codexLine } from "../domain/codex.js";
import { talk, type KeptPlace, type KeptTalk, type Told } from "../domain/entry.js";
import { codexFiles } from "./codex-files.js";
import { boundOf, claudeFile, folderOf, isGone } from "./files.js";
import { isPacked, mostUnpacked, pieces } from "./pieces.js";

/** Of a long conversation only the end is read. */
const longest = 8 * 1024 * 1024;

/** `part`: these files count their lines, so an ID is unique only within one. */
async function follow(path: string, part: number, meaning: (line: unknown, number: number) => Told[], known: ReturnType<typeof talk>, root: string | undefined) {
    const handle = await openFile(path,root), {size} = await handle.stat(), packed = isPacked(path), from = packed ? 0 : Math.max(0,size - longest);
    const text = new TextDecoder();
    let rest = "", number = 0, read = 0, isCut = from > 0;
    function take(line: string) {
        number++;
        if (isCut) { isCut = false; return; }
        if (!line.trim()) return;
        let value: unknown;
        try { value = JSON.parse(line); } catch { return; }
        // What the agent did in between would only push the words out.
        for (const told of meaning(value,number)) if ("kind" in told && (told.kind === "user" || told.kind === "wrapped" || told.kind === "answer")) known.take({...told,id:part + ":" + told.id});
    }
    for await (const piece of pieces(handle,from,size,packed)) {
        const lines = (rest + text.decode(piece,{stream:true})).split("\n");
        rest = lines.pop()!;
        lines.forEach(take);
        if (packed && (read += piece.length) > mostUnpacked) return true;
    }
    take(rest);
    return from > 0;
}
/** Conversations from before, as far as CCC can read them: what the user and the agent said. Nothing of them is stored or changed. */
export function keptTalks(now = Date.now) {
    const codex = codexFiles(now);
    async function filesOf(place: KeptPlace, id: string): Promise<{paths: string[]; meaning: (line: unknown, number: number) => Told[]; root?: string} | undefined> {
        const {runtime} = place;
        if (runtime === "claude") { const path = await claudeFile(folderOf({...place,runtime}),id); return path ? {paths:[path],meaning:claudeLine,root:boundOf({...place,runtime})} : undefined; }
        if (runtime === "codex") return {paths:await codex.of(folderOf({...place,runtime}),id),meaning:codexLine,root:boundOf({...place,runtime})};
        if (runtime !== "antigravity") return undefined;
        const shared = join(homedir(),".gemini"), separate = place.environment === "docker" ? separateFolder(".gemini",place.profile) : undefined;
        // Conversations of containers from the time when these shared the folder of this computer can still be only there.
        const homes = separate !== undefined ? [separate] : place.environment === "docker" ? [ownToolFolder(".gemini",place.profile),shared] : [shared];
        const found = await Promise.all(homes.flatMap(home => ["antigravity-cli","antigravity"].map(async app => {
            const path = join(home,app,"brain",id,".system_generated/logs/transcript.jsonl");
            return stat(path).then(s => s.isFile() ? [{path,home,at:s.mtimeMs}] : [],() => []);
        })));
        // In both, one is a copy. The one with which somebody went on counts, as in the list.
        const [newest] = found.flat().sort((a,b) => b.at - a.at);
        return newest && {paths:[newest.path],meaning:antigravityLine,root:newest.home};
    }
    return {
        /** Undefined: CCC cannot read the conversations of this tool, or the file is gone. */
        async read(place: KeptPlace, id: string): Promise<KeptTalk | undefined> {
            for (let again = false;; again = true) {
                const found = await filesOf(place,id);
                if (!found?.paths.length) return undefined;
                const known = talk();
                let more = false;
                try { for (const [i,path] of found.paths.entries()) more = await follow(path,i,found.meaning,known,found.root) || more; }
                catch (error) {
                    if (error instanceof UnsafeFile) return undefined;
                    if (again || !isGone(error)) throw error;
                    // Its CLI compressed it or moved it into the archive since the list was made.
                    if (place.runtime === "codex") codex.forget(folderOf({...place,runtime:"codex"}));
                    continue;
                }
                const told = known.read();
                return {entries:told.entries,more:more || told.more};
            }
        },
    };
}
export type KeptTalks = ReturnType<typeof keptTalks>;
