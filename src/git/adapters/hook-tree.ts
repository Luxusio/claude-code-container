import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, parse, relative } from "node:path";
import { readLink, text, within } from "./files.js";
import { gitFor } from "./hook-git.js";
import { begin, hashOf, move, stateOf, take, write, type Kept, type Tree } from "./hook-moves.js";
import { slashes, type Hook, type Hooks } from "./hooks.js";

/** A folder in which some files have a fixed content, and everything else around them leads to the real place. */
function mirror(root: string, base: string) {
    const tree: Tree = {root,base,folders:[],entries:{}};
    const folder = (path: string): string => {
        const at = join(root,relative(base,path));
        if (!tree.folders.includes(path)) {
            if (path !== base) folder(dirname(path));
            mkdirSync(at,{recursive:true,mode:0o700});
            tree.folders.push(path);
        }
        return at;
    };
    return {
        tree,
        folder,
        put(path: string, content: Buffer, runs: boolean) {
            const at = join(folder(dirname(path)),basename(path));
            writeFileSync(at,content,{mode:runs ? 0o700 : 0o600});
            tree.entries[path] = {hash:hashOf(content)};
            return at;
        },
        /** `own`: nothing is added in there. */
        surround(own?: string) {
            tree.own = own;
            for (const path of tree.folders) if (!own || !within(own,path)) for (const name of namesIn(path)) {
                const from = join(path,name);
                if (link(from,join(root,relative(base,path),name))) tree.entries[from] = {state:stateOf(from)};
            }
        },
    };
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
    const written = /^[ \t]*(worktree|bare[ \t]*=[ \t]*true)\b/im.test(settings) ? settings + "\n" + ours : ours + settings;
    writeFileSync(join(at,"config"),written);
    // Git takes no link here.
    writeFileSync(join(at,"HEAD"),head);
    const links = new Map<string,string | undefined>();
    for (const from of new Set([directory,common])) for (const name of readdirSync(from))
        if (name !== "commondir" && link(join(from,name),join(at,name))) links.set(name,stateOf(join(from,name)));
    const put = (to: string, was: string, now: string) => {
        if (text(to,1024 * 1024) !== was) throw new Error("Two programs have changed it: " + to);
        write(to,now,statSync(to).mode & 0o777);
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
            // What was there is a link. A folder that was there can also be one that holds the hooks.
            const stat = lstatSync(join(at,name));
            if (stat.isFile() || (stat.isDirectory() && !existsSync(to))) take(join(at,name),to,links.get(name));
        }
    };
}
/**
 * Puts the allowed content of the hooks, and of what lies next to them, where they find each other, and the project around it as it is.
 * Answers what to start for each hook, and with `first` a folder of programs for them. `keep` is for the time after Git has ended.
 */
export function plantHooks({folder,base,list,others}: Hooks & {folder: string; base: string}, content: (path: string) => Buffer, place: string): {programs: Map<Hook,string>; first?: string; keep(): Kept} {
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
    const trees = [tree,...(far ? [far] : [])].map(one => one.tree);
    begin(place,trees);
    // On Windows most files are missing in the tree, and a program there does not find a script in the place of git.exe.
    const first = process.platform === "win32" ? undefined : gitFor(place,trees);
    return {programs,...(first ? {first} : {}),keep() {
        const kept = move(place,true)!;
        back?.();
        return kept;
    }};
}
