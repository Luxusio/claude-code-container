import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { readLink, text, within } from "./files.js";
import { slashes, type Hook, type Hooks } from "./hooks.js";

/** A folder in which some files have a fixed content, and everything else around them leads to the real place. */
function mirror(root: string, base: string) {
    const made = new Set<string>();
    const folder = (path: string): string => {
        const at = join(root,relative(base,path));
        if (!made.has(path)) {
            if (path !== base) folder(dirname(path));
            mkdirSync(at,{recursive:true,mode:0o700});
            made.add(path);
        }
        return at;
    };
    return {
        folder,
        put(path: string, content: Buffer, runs: boolean) {
            const at = join(folder(dirname(path)),basename(path));
            writeFileSync(at,content,{mode:runs ? 0o700 : 0o600});
            return at;
        },
        /** `complete`: nothing is added in there. */
        surround(complete?: string) {
            for (const path of made) if (!complete || !within(complete,path)) for (const name of readdirSync(path)) link(join(path,name),join(root,relative(base,path),name));
        },
    };
}
function link(to: string, at: string) {
    if (lstatSync(at,{throwIfNoEntry:false})) return;
    // Windows needs an extra right for a link to a file. A hook then misses this one, and says so.
    try { symlinkSync(to,at,process.platform === "win32" && lstatSync(to).isDirectory() ? "junction" : undefined); } catch { /* As above. */ }
}
/** Git that a hook starts after it went up from its own folder: the real repository with its real files. */
function repositoryIn(at: string, base: string) {
    const found = readLink(base);
    if (found.kind === "none" || found.kind === "broken") return;
    mkdirSync(at,{recursive:true});
    // Git reads its own format only from the file itself, never from one that is included.
    writeFileSync(join(at,"config"),text(join(found.common,"config"),1024 * 1024) + `\n[core]\n\tbare = false\n\tworktree = ${JSON.stringify(slashes(base))}\n`);
    // Git takes no link here.
    copyFileSync(join(found.directory,"HEAD"),join(at,"HEAD"));
    for (const from of new Set([found.directory,found.common])) for (const name of readdirSync(from)) if (name !== "commondir") link(join(from,name),join(at,name));
}
/**
 * Puts the allowed content of the hooks, and of what lies next to them, where they find each other, and the project around it as it is.
 * Answers what to start for each hook.
 */
export function plantHooks({folder,base,list,others}: Hooks & {folder: string; base: string}, content: (path: string) => Buffer, place: string): Map<Hook,string> {
    const tree = mirror(join(place,"tree"),base), far: ReturnType<typeof mirror>[] = [], programs = new Map<Hook,string>();
    const at = tree.folder(folder);
    for (const file of others) tree.put(join(folder,file.way),content(file.path),file.runs);
    for (const hook of list) {
        const target = realpathSync(hook.path), start = join(at,basename(hook.path));
        programs.set(hook,start);
        // A hook can be a link to a file elsewhere, and look for others there.
        if (process.platform === "win32" || target === hook.path || within(folder,target)) { tree.put(hook.path,content(hook.path),true); continue; }
        const outside = within(base,target) ? undefined : mirror(join(place,"far" + far.length),dirname(target));
        if (outside) far.push(outside);
        symlinkSync((outside ?? tree).put(target,content(hook.path),true),start);
    }
    if (existsSync(join(base,".git"))) repositoryIn(join(place,"tree/.git"),base);
    tree.surround(folder);
    for (const other of far) other.surround();
    return programs;
}
