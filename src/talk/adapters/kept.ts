import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
// eslint-disable-next-line n/no-unsupported-features/node-builtins -- every supported version has it, and Codex writes no other form
import { createZstdDecompress } from "node:zlib";
import { separateFolder } from "../../account/adapters/profile-settings.js";
import { antigravityLine } from "../domain/antigravity.js";
import { claudeLine } from "../domain/claude.js";
import { codexLine } from "../domain/codex.js";
import { talk, type KeptPlace, type KeptTalk, type Told } from "../domain/entry.js";
import { claudeFile, folderOf } from "./files.js";

/** Of a long conversation only the end is read. A compressed file has no end to begin at, so it is unpacked up to `unpacked`. */
const longest = 8 * 1024 * 1024, unpacked = 512 * 1024 * 1024, walkMs = 60_000;

const names = async (folder: string) => { try { return await readdir(folder); } catch { return []; } };
/** `part`: these files count their lines, so an ID is unique only within one. */
async function follow(path: string, part: number, meaning: (line: unknown, number: number) => Told[], known: ReturnType<typeof talk>) {
    const {size} = await stat(path), packed = path.endsWith(".zst"), from = packed ? 0 : Math.max(0,size - longest);
    const file = createReadStream(path,{start:from}), plain = packed ? createZstdDecompress() : undefined;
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
        for (const told of meaning(value,number)) if ("kind" in told && (told.kind === "user" || told.kind === "wrapped" || told.kind === "answer")) known.take({...told,id:part + ":" + told.id});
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
const rollout = /^rollout-.*?-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(_[0-9a-f-]{36})?\.jsonl(\.zst)?$/;

/** Conversations from before, as far as CCC can read them: what the user and the agent said. Nothing of them is stored or changed. */
export function keptTalks(now = Date.now) {
    const walks = new Map<string,{at: number; files: Promise<Map<string,string[]>>}>();
    /** Codex keeps one folder a day, what was archived beside them, and further files of a long conversation under the same ID. */
    async function walk(folder: string) {
        const found = new Map<string,string[]>();
        async function look(at: string, depth: number): Promise<void> {
            const inside = await names(at);
            if (depth) return void await Promise.all(inside.filter(n => /^\d+$/.test(n)).map(n => look(join(at,n),depth - 1)));
            for (const name of inside) { const id = rollout.exec(name)?.[1]; if (id) found.set(id,[...found.get(id) ?? [],join(at,name)]); }
        }
        await Promise.all([look(join(folder,"sessions"),3),look(join(folder,"archived_sessions"),0)]);
        return found;
    }
    async function codexFiles(folder: string, id: string) {
        let walked = walks.get(folder);
        if (!walked || now() - walked.at > walkMs) walks.set(folder,walked = {at:now(),files:walk(folder)});
        const paths = (await walked.files).get(id) ?? [];
        // While Codex compresses a file, both are there. Their names begin with the time.
        return paths.filter(p => !p.endsWith(".zst") || !paths.includes(p.slice(0,-4))).sort();
    }
    async function filesOf(place: KeptPlace, id: string): Promise<{paths: string[]; meaning: (line: unknown, number: number) => Told[]} | undefined> {
        const {runtime} = place;
        if (runtime === "claude") { const path = await claudeFile(folderOf({...place,runtime}),id); return path ? {paths:[path],meaning:claudeLine} : undefined; }
        if (runtime === "codex") return {paths:await codexFiles(folderOf({...place,runtime}),id),meaning:codexLine};
        if (runtime !== "antigravity") return undefined;
        const home = place.environment === "docker" ? separateFolder(".gemini",place.profile) ?? join(homedir(),".gemini") : join(homedir(),".gemini");
        const paths = ["antigravity-cli","antigravity"].map(app => join(home,app,"brain",id,".system_generated/logs/transcript.jsonl"));
        for (const path of paths) if (await stat(path).then(s => s.isFile(),() => false)) return {paths:[path],meaning:antigravityLine};
        return undefined;
    }
    return {
        /** Undefined: CCC cannot read the conversations of this tool, or the file is gone. */
        async read(place: KeptPlace, id: string): Promise<KeptTalk | undefined> {
            const found = await filesOf(place,id);
            if (!found?.paths.length) return undefined;
            const known = talk();
            let more = false;
            for (const [i,path] of found.paths.entries()) more = await follow(path,i,found.meaning,known) || more;
            const told = known.read();
            return {entries:told.entries,more:more || told.more};
        },
    };
}
export type KeptTalks = ReturnType<typeof keptTalks>;
