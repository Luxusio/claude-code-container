import { createHash, randomUUID } from "node:crypto";
import { closeSync, cpSync, linkSync, lstatSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { BigIntStats } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** What a hook finds under one name: a link to the real file, or a content of its own that nobody else can change. */
interface Entry { /** Of the real one, when it was last looked at. */ state?: string; /** Of the content that the hook has. */ hash?: string }
/** A folder that stands for `base` while hooks run (hook-tree.ts). Paths are real ones. */
export interface Tree { root: string; base: string; folders: string[]; entries: Record<string,Entry>;
    /** Whatever is in here stays private: programs that the user has allowed start each other from there. */
    own?: string;
    /** Links in there that lead to somewhere else than to the real place, by that. The hook has not made them. */
    links?: Record<string,string>;
    /** What the user has to hear of moves before the last one. */
    told?: Told }
/** Files, from the top of the project. `late`: they are in their place now, but were not yet while Git worked. `left`: somebody else has changed
 *  them too, and the hook's content is not there. */
interface Told { left: string[];
    /** Folders that a hook has made anew. In the tree nobody can tell `rm -rf` of the former one from an `rm -f` that Git itself would have refused,
     *  so the files that were in there still are. */
    stayed: string[] }
export interface Kept extends Told { late: string[] }

const look = (path: string) => lstatSync(path,{bigint:true,throwIfNoEntry:false});
const stateIn = ({ino,size,mtimeNs,mode}: BigIntStats) => [ino,size,mtimeNs,mode].join();
export const stateOf = (path: string) => { const stat = look(path); return stat && stateIn(stat); };
export const hashOf = (content: Buffer) => createHash("sha256").update(content).digest("hex");
const contentHash = (path: string) => look(path)?.isFile() ? hashOf(readFileSync(path)) : undefined;
/** Beside a file of the project. Nobody can put a link there before. */
const beside = (path: string) => join(dirname(path),".ccc-" + randomUUID());
/** Whether no link that somebody has put there meanwhile leads elsewhere. */
const isReal = (folder: string) => { try { return realpathSync(folder) === folder; } catch { return false; } };
const isWithin = (folder: string, path: string) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);
/** A new content for a file, all at once and never through a link. */
export function write(to: string, content: string | Buffer, mode: number) {
    const next = beside(to);
    try { writeFileSync(next,content,{flag:"wx",mode}); renameSync(next,to); }
    catch (error) { rmSync(next,{force:true}); throw error; }
}
/**
 * Puts what a hook has made into its real place, as if it had worked there: an older file gives way. Answers false, and changes
 * nothing, if somebody else has written there after the hook. `state`: the real one as it was when the hook began.
 * Two folders are for `merge`.
 */
export function take(from: string, to: string, state?: string): boolean {
    const stat = look(from)!, old = look(to), next = beside(to), isFolder = stat.isDirectory();
    // Of something that the hook could not see it cannot have known.
    if (old && (state === undefined || stateIn(old) !== state && old.ctimeNs > stat.ctimeNs)) return false;
    if (old?.isDirectory()) return false;
    // The file itself goes there, so that a program that still writes it does so in the right place. Another disk needs a copy.
    if (!isFolder) try { linkSync(from,next); } catch { if (stat.isSymbolicLink()) symlinkSync(readlinkSync(from),next); else writeFileSync(next,readFileSync(from),{flag:"wx",mode:Number(stat.mode & 0o777n)}); }
    const aside = old && isFolder ? beside(to) : undefined;
    try {
        if (aside) renameSync(to,aside);
        if (isFolder) try { renameSync(from,to); } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
            cpSync(from,next,{recursive:true,verbatimSymlinks:true});
            renameSync(next,to);
        } else renameSync(next,to);
    } catch (error) {
        rmSync(next,{recursive:true,force:true});
        if (aside && !look(to)) renameSync(aside,to);
        throw error;
    }
    if (aside) rmSync(aside,{force:true});
    return true;
}
/** Puts what is in a folder that a hook has made into the one that was there. No file goes away for it, unless the hook has written another one of its name. */
function merge(from: string, to: string, stands: () => void, left: (path: string) => void) {
    const names = new Set(readdirSync(from));
    if (readdirSync(to).some(name => !names.has(name))) stands();
    for (const name of names) {
        const source = join(from,name), target = join(to,name), old = look(target);
        if (old?.isDirectory() && look(source)!.isDirectory()) merge(source,target,stands,left);
        else if (!take(source,target,old && "unknown")) left(target);
    }
}

/** `isLast`: Git has ended. Otherwise a hook goes on after this, and finds the real files again under their names. */
function moveIn(tree: Tree, isLast: boolean, {late,left,stayed}: Kept) {
    const {root,base,folders,entries,own} = tree, repository = join(base,".git");
    const standing = (path: string) => join(root,relative(base,path)), shown = (path: string) => relative(base,path);
    /** The hook finds the real one from now on, unless it still writes. */
    const relink = (at: string, to: string, state?: string) => {
        if (isLast) return;
        const next = join(dirname(root),"link-" + randomUUID());
        symlinkSync(to,next);
        if (state !== undefined && stateOf(at) !== state) rmSync(next); else renameSync(next,at);
    };
    /** Makes a link of the hook what it would be in the real folder. Answers false if there is nothing to take. */
    const settleLink = (at: string, to: string) => {
        const value = readlinkSync(at);
        if (value === to || tree.links?.[to] === value) return false;
        const next = join(dirname(root),"link-" + randomUUID());
        // A program that copies links as they are has copied the one to the real file. There it would have copied that.
        if (entries[value] || folders.includes(value)) {
            if (!look(value)) return false;
            cpSync(value,next,{recursive:true,verbatimSymlinks:true});
        } else if (isWithin(root,value)) symlinkSync(join(base,relative(root,value)),next);
        else return true;
        rmSync(at);
        renameSync(next,at);
        return true;
    };
    const told = tree.told ??= {left:[],stayed:[]};
    /** Answers false, and changes nothing, if the folder is one that the hook could not see. */
    const takeFolder = (at: string, to: string, state?: string) => {
        const isThere = look(to)?.isDirectory();
        if (isThere && state === undefined) return false;
        if (isLast && !isThere) return take(at,to,state);
        // From here on the hook writes into the real one. The way back is only for a failure.
        const from = isLast ? at : join(dirname(root),"made-" + randomUUID());
        if (!isLast) renameSync(at,from);
        try {
            if (isThere) merge(from,to,() => { if (!told.stayed.includes(shown(to))) told.stayed.push(shown(to)); },path => told.left.push(shown(path)));
            else if (!take(from,to,state)) { renameSync(from,at); return false; }
        } catch (error) { if (!isLast) renameSync(from,at); throw error; }
        relink(at,to);
        if (!isLast) rmSync(from,{recursive:true,force:true});
        return true;
    };
    for (const folder of folders) {
        if (folder === repository || !isReal(folder)) continue;
        const names = new Set(readdirSync(standing(folder)));
        // Under a new name the link of another file is that file, which the hook has renamed. This comes first, because it can have
        // made another one under the old name.
        for (const name of names) {
            const to = join(folder,name), at = standing(to);
            if (entries[to] || folders.includes(to) || look(to) || !look(at)?.isSymbolicLink()) continue;
            const source = resolve(dirname(at),readlinkSync(at)), was = entries[source];
            if (!was || was.hash || look(standing(source))?.isSymbolicLink() || stateOf(source) !== was.state) continue;
            renameSync(source,to);
            entries[to] = {state:stateOf(to)};
            delete entries[source];
            relink(at,to);
            if (isLast) late.push(shown(to));
        }
        for (const name of names) {
            const to = join(folder,name);
            try {
                const at = standing(to), was = entries[to];
                if (to === repository || folders.includes(to) || look(at)?.isSymbolicLink() && !settleLink(at,to)) continue;
                const stat = look(at);
                if (!stat) continue;
                if (was?.hash || !was && own !== undefined && isWithin(own,to) && stat.isFile()) {
                    const hash = contentHash(at), real = look(to);
                    if (!hash || hash === was?.hash) continue;
                    if (was ? contentHash(to) !== was.hash : real) { if (isLast && !was) left.push(shown(to)); continue; }
                    write(to,readFileSync(at),real ? Number(real.mode & 0o777n) : stat.mode & 0o111n ? 0o755 : 0o644);
                    entries[to] = {hash};
                    if (isLast && !was) late.push(shown(to));
                } else if (stat.isFile() || stat.isDirectory() || stat.isSymbolicLink()) {
                    if (!isLast && own !== undefined && isWithin(own,to)) continue;
                    const isFolder = stat.isDirectory();
                    if (!(isFolder ? takeFolder : take)(at,to,was?.state)) { if (isLast) left.push(shown(to)); continue; }
                    entries[to] = {state:stateOf(to)};
                    // Another name for the file is a change of its state.
                    if (!isFolder) relink(at,to,stateOf(at));
                    if (isLast) late.push(shown(to));
                }
            } catch (error) {
                // One that cannot be moved, for example because a program on Windows holds it, must not keep the others here.
                if (!isLast) throw error;
                left.push(shown(to));
            }
        }
        for (const [to,{state,hash}] of Object.entries(entries)) if (dirname(to) === folder && !look(standing(to))) {
            const old = look(to), isUnchanged = old && (hash ? contentHash(to) === hash : stateIn(old) === state);
            // `rm -r` takes only the link to a folder away here, and so does a program that clears links.
            if (old && (old.isDirectory() || !isUnchanged)) { if (isLast && !hash) left.push(shown(to)); continue; }
            rmSync(to,{force:true});
            delete entries[to];
        }
    }
    // What the hook removes from now on is what it finds there now.
    if (!isLast) for (const [to,entry] of Object.entries(entries)) if (!entry.hash && look(standing(to))?.isSymbolicLink()) entry.state = stateOf(to);
    if (isLast) { left.push(...told.left); stayed.push(...told.stayed); }
}
const file = (place: string) => join(place,"moves.json");
export function begin(place: string, trees: Tree[]) {
    for (const tree of trees) for (const folder of tree.folders) for (const {name} of readdirSync(join(tree.root,relative(tree.base,folder)),{withFileTypes:true}).filter(entry => entry.isSymbolicLink())) {
        const to = join(folder,name), value = readlinkSync(join(tree.root,relative(tree.base,to)));
        if (value !== to) (tree.links ??= {})[to] = value;
    }
    writeFileSync(file(place),JSON.stringify(trees),{mode:0o600});
}
/** Works for one program at a time. Undefined if another one is at it. */
export function move(place: string, isLast: boolean): Kept | undefined {
    const lock = join(place,"moves.lock"), kept: Kept = {late:[],left:[],stayed:[]};
    // After Git has ended there is only one that a killed program has left.
    if (isLast) rmSync(lock,{force:true});
    let held;
    try { held = openSync(lock,"wx"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") return undefined; throw error; }
    try {
        const trees = JSON.parse(readFileSync(file(place),"utf8")) as Tree[];
        try { for (const tree of trees) moveIn(tree,isLast,kept); }
        finally { const next = file(place) + ".new"; writeFileSync(next,JSON.stringify(trees),{mode:0o600}); renameSync(next,file(place)); }
        return kept;
    } finally { closeSync(held); rmSync(lock,{force:true}); }
}
/** This file as a program, which the `git` of a hook starts (hook-git.ts). It needs nothing but Node. */
export const program = fileURLToPath(import.meta.url);
if (process.argv[1] && basename(process.argv[1]) === basename(program) && realpathSync(process.argv[1]) === realpathSync(program)) {
    // After that the files go to their place when Git has ended.
    const end = Date.now() + 10000;
    const again = () => { if (!move(process.argv[2],false) && Date.now() < end) setTimeout(again,20); };
    // No await out here: in one file with the others, as in the app, CCC would wait for itself and never start.
    again();
}
