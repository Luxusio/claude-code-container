import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
// eslint-disable-next-line n/no-unsupported-features/node-builtins -- every supported version has it, and Codex writes no other form
import { createZstdDecompress } from "node:zlib";
import { openFile, UnsafeFile } from "@ccc/safe-files";
import { separateFolder } from "../../account/adapters/profile-settings.js";
import { antigravityLine } from "../domain/antigravity.js";
import { claudeLine } from "../domain/claude.js";
import { codexLine } from "../domain/codex.js";
import { talk, type KeptPlace, type KeptTalk, type Told } from "../domain/entry.js";
import { codexFiles } from "./codex-files.js";
import { boundOf, claudeFile, folderOf, isGone } from "./files.js";

/** Of a long conversation only the end is read. A compressed file has no end to begin at, so it is unpacked up to `unpacked`. */
const longest = 8 * 1024 * 1024, unpacked = 512 * 1024 * 1024;

/** `part`: these files count their lines, so an ID is unique only within one. */
async function follow(path: string, part: number, meaning: (line: unknown, number: number) => Told[], known: ReturnType<typeof talk>, root: string | undefined) {
    const handle = await openFile(path,root), {size} = await handle.stat(), packed = path.endsWith(".zst"), from = packed ? 0 : Math.max(0,size - longest);
    // Not more than it has now, however fast it grows.
    const file = handle.createReadStream({start:from,end:Math.max(from,size - 1)}), plain = packed ? createZstdDecompress() : undefined;
    if (plain) file.on("error",error => plain.destroy(error));
    const text = new TextDecoder();
    let rest = "", number = 0, read = 0, isCut = from > 0;
    function take(line: string) {
        number++;
        if (isCut) { isCut = false; return; }
        if (!line.trim()) return;
        let value: unknown;
        try { value = JSON.parse(line); } catch { return; }
        // What the agent did in between would only push the words out.
        for (const told of meaning(value,number)) if ("kind" in told && (told.kind === "user" || told.kind === "answer")) known.take({...told,id:part + ":" + told.id});
    }
    try {
        for await (const piece of (plain ? file.pipe(plain) : file) as AsyncIterable<Buffer>) {
            const lines = (rest + text.decode(piece,{stream:true})).split("\n");
            rest = lines.pop()!;
            lines.forEach(take);
            if (plain && (read += piece.length) > unpacked) return true;
        }
        take(rest);
    } finally { file.destroy(); plain?.destroy(); }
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
        const home = place.environment === "docker" ? separateFolder(".gemini",place.profile) ?? join(homedir(),".gemini") : join(homedir(),".gemini");
        // Containers share this folder with the computer.
        const paths = ["antigravity-cli","antigravity"].map(app => join(home,app,"brain",id,".system_generated/logs/transcript.jsonl"));
        for (const path of paths) if (await stat(path).then(s => s.isFile(),() => false)) return {paths:[path],meaning:antigravityLine,root:home};
        return undefined;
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
