import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { hasShares, isElsewhere } from "../../real-path.js";

/** Nothing that Git writes there is that large. */
const limit = 65536;
const line = (file: string) => { try { return statSync(file).size > limit ? undefined : readFileSync(file,"utf8").trimEnd(); } catch { return undefined; } };

/** The Git directories that a start of Git in `cwd` could open, and the first entry on the way to them that names a place on another computer than `cwd`. */
function wayOf(cwd: string, env: NodeJS.ProcessEnv) {
    const tree = resolve(cwd), commons: string[] = [];
    let away: string | undefined;
    // A drive can stand for a network folder, and Git may write down that one.
    const isAway = (name: string) => { try { return isElsewhere(name,tree) && isElsewhere(name,realpathSync.native(tree)); } catch { return true; } };
    const follow = (file: string, start = "") => {
        const content = line(file);
        if (content === undefined && existsSync(file)) away ??= file;
        const name = content?.startsWith(start) ? content.slice(start.length) : undefined;
        if (name === undefined || !isAway(name)) return name;
        away ??= file + " → " + name;
        return undefined;
    };
    const look = (directory: string) => {
        commons.push(env.GIT_COMMON_DIR ? resolve(tree,env.GIT_COMMON_DIR) : resolve(directory,follow(join(directory,"commondir")) ?? ""));
    };
    if (env.GIT_DIR) look(resolve(tree,env.GIT_DIR));
    // Git goes on further up if it does not like what it finds, except after a file.
    else for (let at = tree; ; at = dirname(at)) {
        const marker = join(at,".git");
        let stat;
        try { stat = statSync(marker); } catch { /* nothing that Git could use */ }
        const directory = stat?.isDirectory() ? marker : stat?.isFile() ? follow(marker,"gitdir: ") : undefined;
        if (directory !== undefined) look(resolve(at,directory));
        if (stat?.isFile()) break;
        if (existsSync(join(at,"HEAD"))) look(at);
        if (away || at === dirname(at) || dirname(at) === env.GIT_CEILING_DIRECTORIES) break;
    }
    return {away,commons,isAway};
}

interface Copy { file: string; directory: string; path: string; away: boolean }
/** The other working copies that a repository has registered. This reads only its own files. */
function copiesOf(common: string, isAway: (name: string) => boolean): Copy[] {
    let names: string[] = [];
    try { names = readdirSync(join(common,"worktrees")); } catch { /* it has none */ }
    return names.flatMap(name => {
        const directory = join(common,"worktrees",name), file = join(directory,"gitdir"), marker = line(file);
        if (!marker) return [];
        const path = marker.replace(/[\\/]\.git$/,"");
        return [{file,directory,path:isAbsolute(path) ? path : resolve(directory,path),away:isAway(marker)}];
    });
}
/** Whether a copy lies on another computer. Git opens it when it cleans up or lists all copies, and for nothing else. */
export function hasCopiesAway(cwd: string, env: NodeJS.ProcessEnv): boolean {
    if (!hasShares) return false;
    const {commons,isAway} = wayOf(cwd,env);
    return commons.some(common => copiesOf(common,isAway).some(copy => copy.away));
}

/** The answer of `git worktree list --porcelain -z` out of the files alone, with `away` at each copy on another computer. Git writes each path with slashes. Undefined if they do not say it. */
function listOf(common: string, copies: Copy[]): string | undefined {
    let packed: string[] | undefined;
    const block = (path: string, directory: string, more: string[]) => {
        let head = line(join(directory,"HEAD")), branch: string | undefined;
        for (let i = 0; i < 5 && head?.startsWith("ref: "); i++) {
            const ref = branch = head.slice(5);
            // The newer kind of storage has a name here that no branch can have.
            if (!/^refs\/[^\\:]+$/.test(ref) || /\/\./.test(ref) || ref.includes("..")) return undefined;
            head = line(join(common,ref));
            if (head !== undefined) continue;
            try { packed ??= readFileSync(join(common,"packed-refs"),"utf8").split(/\r?\n/); } catch { packed = []; }
            head = packed.find(row => row.endsWith(" " + ref))?.split(" ")[0] ?? "0".repeat(40);
        }
        if (!head || !/^[0-9a-f]+$/.test(head)) return undefined;
        return ["worktree " + path,"HEAD " + head,branch === undefined ? "detached" : "branch " + branch,...more].join("\0");
    };
    const top = basename(common) === ".git" ? dirname(common) : common, main = process.platform === "win32" ? top.replaceAll("\\","/") : top;
    const blocks = [/^\s*bare\s*=\s*true\s*$/im.test(line(join(common,"config")) ?? "") ? "worktree " + main + "\0bare" : block(main,common,[]),
        ...copies.map(({path,directory,away}) => {
            const locked = line(join(directory,"locked"));
            return block(path,directory,[...(locked === undefined ? [] : [("locked " + locked.replace(/\s+/g," ")).trim()]),...(away ? ["away"] : [])]);
        })];
    return blocks.includes(undefined) ? undefined : blocks.map(text => text + "\0\0").join("");
}

/**
 * What to answer in place of Git, because it would open a place on another computer than the folder itself: `away` is the entry in the Git files that
 * names it, `list` what `git worktree list` would say. This has to be asked before each start. `env` is what that Git gets. Undefined: Git may start.
 */
export function insteadOfGit(cwd: string, env: NodeJS.ProcessEnv, args: readonly string[] = []): {away: string; list?: undefined} | {away?: undefined; list: string} | undefined {
    if (!hasShares) return undefined;
    const {away,commons,isAway} = wayOf(cwd,env);
    if (away) return {away};
    if (args[0] !== "worktree") return undefined;
    const copies = commons.flatMap(common => copiesOf(common,isAway)), far = copies.find(copy => copy.away);
    if (!far) return undefined;
    if (args[1] === "list") {
        const list = listOf(commons[0],copiesOf(commons[0],isAway));
        if (list !== undefined) return {list:args.includes("-z") ? list : list.replaceAll("\0","\n")};
    }
    // Git finds these by the end of the registered path. It opens the others only if that does not lead to exactly one.
    const norm = (v: string) => process.platform === "win32" ? v.replaceAll("\\","/").toLowerCase() : v;
    const named = ["lock","unlock","remove"].includes(args[1]) ? copies.find(copy => args.some(arg => norm(arg) === norm(copy.path))) : undefined;
    if (named && !named.away && copies.filter(copy => norm(copy.path).endsWith(norm(named.path))).length === 1) return undefined;
    return {away:far.file + " → " + far.path};
}
