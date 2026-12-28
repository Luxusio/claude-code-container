import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, parse, relative } from "node:path";
import { readLink, text, within } from "./files.js";
import { slashes, type Hook, type Hooks } from "./hooks.js";

/** A folder in which some files have a fixed content, and everything else around them leads to the real place. */
function mirror(root: string, base: string) {
    const made = new Set<string>(), fixed = new Map<string,Buffer>(), around = new Set<string>();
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
            fixed.set(path,content);
            return at;
        },
        /** `complete`: nothing is added in there. */
        surround(complete?: string) {
            for (const path of made) if (!complete || !within(complete,path)) for (const name of namesIn(path)) {
                const from = join(path,name), at = join(root,relative(base,path),name);
                if (link(from,at)) around.add(from);
            }
        },
        /** Puts what a hook has changed next to itself where the user has it. */
        keep() {
            const repository = join(base,".git");
            // The files of `repositoryIn` are for Git and only say where the real repository is.
            for (const path of made) if (path !== repository && isReal(path)) {
                const at = join(root,relative(base,path)), names = new Set(readdirSync(at));
                for (const name of names) if (join(path,name) !== repository && !made.has(join(path,name))) replace(join(at,name),join(path,name),fixed.get(join(path,name)));
                for (const to of [...fixed.keys(),...around])
                    if (dirname(to) === path && !names.has(basename(to)) && !lstatSync(to,{throwIfNoEntry:false})?.isDirectory()) rmSync(to,{force:true});
            }
        },
    };
}
/** Whether no link that somebody has put there meanwhile leads elsewhere. */
const isReal = (folder: string) => { try { return realpathSync(folder) === folder; } catch { return false; } };
/** `was`: what the user has allowed there. Without it, there was nothing or a link to the real file. */
function replace(from: string, to: string, was?: Buffer) {
    const stat = lstatSync(from), old = lstatSync(to,{throwIfNoEntry:false});
    if (stat.isDirectory()) { if (!old) cpSync(from,to,{recursive:true}); return; }
    if (!stat.isFile() || was?.equals(readFileSync(from))) return;
    const target = old?.isSymbolicLink() ? realpathSync(to) : to;
    // Somebody else has changed it meanwhile, or the link leads to something else by now.
    if (was && !(old && lstatSync(target).isFile() && was.equals(readFileSync(target)))) return;
    const next = target + ".ccc-" + process.pid;
    copyFileSync(from,next);
    chmodSync(next,old ? statSync(target).mode & 0o777 : stat.mode & 0o111 ? 0o755 : 0o644);
    renameSync(next,target);
}
/** Of a folder further up one may know the way through without being able to list it. */
const namesIn = (folder: string) => { try { return readdirSync(folder); } catch { return []; } };
/** Answers whether there is a link now. */
function link(to: string, at: string) {
    if (lstatSync(at,{throwIfNoEntry:false})) return false;
    // Windows needs an extra right for a link to a file. A hook then misses this one, and says so.
    try { symlinkSync(to,at,process.platform === "win32" && lstatSync(to).isDirectory() ? "junction" : undefined); return true; } catch { return false; /* As above. */ }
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
 * Answers what to start for each hook. `keep` is for the time after Git has ended.
 */
export function plantHooks({folder,base,list,others}: Hooks & {folder: string; base: string}, content: (path: string) => Buffer, place: string): {programs: Map<Hook,string>; keep(): void} {
    const tree = mirror(join(place,"tree"),base), programs = new Map<Hook,string>();
    let far: ReturnType<typeof mirror> | undefined;
    const at = tree.folder(folder);
    /** The mirror with this folder in it. What lies outside of the project may look for others anywhere. */
    const around = (path: string) => within(base,path) ? tree : far ??= mirror(join(place,"far"),parse(path).root);
    for (const file of others) {
        const path = join(folder,file.way), parent = dirname(path), target = realpathSync(parent);
        if (process.platform === "win32" || target === parent || !within(folder,parent)) { tree.put(path,content(file.path),file.runs); continue; }
        // Behind a link to a folder: the file is where it really is, and may look for others from there.
        around(target).put(join(target,basename(path)),content(file.path),file.runs);
        for (let way = parent; way !== folder; way = dirname(way)) if (lstatSync(way).isSymbolicLink()) {
            const to = realpathSync(way), from = realpathSync(dirname(way));
            link(around(to).folder(to),join(around(from).folder(from),basename(way)));
        }
    }
    for (const hook of list) {
        const target = realpathSync(hook.path), start = join(at,basename(hook.path));
        programs.set(hook,start);
        // A hook can be a link to a file elsewhere, and look for others there.
        if (process.platform === "win32" || target === hook.path || within(folder,target)) { tree.put(hook.path,content(hook.path),true); continue; }
        symlinkSync(around(dirname(target)).put(target,content(hook.path),true),start);
    }
    if (existsSync(join(base,".git"))) repositoryIn(join(place,"tree/.git"),base);
    tree.surround(folder);
    far?.surround();
    return {programs,keep() { tree.keep(); far?.keep(); }};
}
