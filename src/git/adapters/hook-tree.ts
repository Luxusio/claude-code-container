import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, parse, relative } from "node:path";
import { readLink, text, within } from "./files.js";
import { gitFor } from "./hook-git.js";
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
        /** The folders whose files a hook may give a new content, from `base`. In `without` everything has a fixed one. */
        open:(without: string) => [...made].filter(path => !within(without,path) && path !== join(base,".git")).map(path => relative(base,path)),
        /** Puts what a hook has changed next to itself where the user has it. */
        keep() {
            // `repositoryIn` answers for this one.
            const repository = join(base,".git"), carried = join(dirname(root),"carried");
            if (existsSync(carried)) for (const name of readFileSync(carried,"utf8").split("\n").filter(Boolean)) around.add(join(base,name));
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
/** Git that a hook starts after it went up from its own folder: the real repository with its real files. Answers what puts back
 *  whatever a program has written in there. The `git` that a hook finds does not need it, but one that is started by its path does. */
function repositoryIn(at: string, base: string): (() => void) | undefined {
    const found = readLink(base);
    if (found.kind === "none" || found.kind === "broken") return undefined;
    mkdirSync(at,{recursive:true});
    const {directory,common} = found, settings = text(join(common,"config"),1024 * 1024), head = text(join(directory,"HEAD"),4096);
    // Git reads its own format only from the file itself, never from one that is included. It writes a new value into the last section
    // of that name, so ours comes first, unless it has to win.
    const ours = `[core]\n\tbare = false\n\tworktree = ${JSON.stringify(slashes(base))}\n`;
    const written = /^\s*(worktree|bare\s*=\s*true)\b/im.test(settings) ? settings + "\n" + ours : ours + settings;
    writeFileSync(join(at,"config"),written);
    // Git takes no link here.
    writeFileSync(join(at,"HEAD"),head);
    for (const from of new Set([directory,common])) for (const name of readdirSync(from)) if (name !== "commondir") link(join(from,name),join(at,name));
    const put = (to: string, was: string, now: string) => {
        if (text(to,1024 * 1024) !== was) throw new Error("Two programs have changed it: " + to);
        const next = to + ".ccc-" + process.pid;
        writeFileSync(next,now,{mode:statSync(to).mode & 0o777});
        renameSync(next,to);
    };
    return () => {
        const now = (name: string) => text(join(at,name),1024 * 1024);
        if (now("HEAD") !== head) put(join(directory,"HEAD"),head,now("HEAD"));
        if (now("config") !== written) {
            const rest = now("config").replace(ours,"");
            if (rest === now("config")) throw new Error("Its settings cannot be told from those of CCC: " + common);
            put(join(common,"config"),settings,written.startsWith(ours) ? rest : rest.trimEnd() + "\n");
        }
        for (const name of readdirSync(at)) if (!["HEAD","config"].includes(name) && !name.endsWith(".lock")) {
            const to = join(existsSync(join(common,name)) ? common : directory,name);
            // A folder that was there is a link, or holds the hooks.
            if (!lstatSync(join(at,name)).isDirectory() || !existsSync(to)) replace(join(at,name),to);
        }
    };
}
/**
 * Puts the allowed content of the hooks, and of what lies next to them, where they find each other, and the project around it as it is.
 * Answers what to start for each hook, and with `first` a folder of programs for them. `keep` is for the time after Git has ended.
 */
export function plantHooks({folder,base,list,others}: Hooks & {folder: string; base: string}, content: (path: string) => Buffer, place: string): {programs: Map<Hook,string>; first?: string; keep(): void} {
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
    const back = existsSync(join(base,".git")) ? repositoryIn(join(place,"tree/.git"),base) : undefined;
    tree.surround(folder);
    far?.surround();
    // On Windows most files are missing in the tree, and a program there does not find a script in the place of git.exe.
    const first = process.platform === "win32" ? undefined : gitFor(place,[{root:join(place,"tree"),base,open:tree.open(folder)},...(far ? [{root:join(place,"far"),base:parse(base).root,open:[]}] : [])]);
    return {programs,...(first ? {first} : {}),keep() { tree.keep(); far?.keep(); back?.(); }};
}
