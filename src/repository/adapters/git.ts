import { existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isHeld } from "../../git/adapters/files.js";
import type { Args } from "../../git/adapters/process.js";
import { aliases, entries, hiddenEdits, worktreeList, type Entry, type Read } from "../../git/adapters/reading.js";
import { connectionProblem } from "../../git/domain/connection.js";
import { parseTodo } from "../../git/domain/porcelain.js";
import { RepositoryError, type Base } from "../domain/index.js";
import { drives } from "../../project/adapters/drives.js";
import type { Git, Status } from "../ports/index.js";
import { movedBack, tryMove, wholeLink } from "./moving.js";
import { clone, correctMarker, explain, line, linked, named, output, readLink, real, run, slashes, temporaryPlace, text, view, type Result, type View } from "./safe-git.js";

/** The real settings, only for questions that never run a hook, a filter, a transport or another program named in the repository. */
const query = (common: string, args: Args<"safe" | "note">) => run(args,common,{GIT_DIR:common});
const inside = async (common: string, args: Args<"safe">) => output(await query(common,args));
/** Changes of refs and worktrees, which would run hooks. */
const change = (common: string, args: Args) => view({directory:common,common},undefined,({run}) => run(args));
const remotes = {GIT_ALLOW_PROTOCOL:"file:http:https:ssh"};

function remoteFailure(err: string) {
    const reason = explain(err), problem = connectionProblem(err);
    if (problem === "login-required") return new RepositoryError("login-required","Git has no working login for this repository. Sign in with your usual Git or SSH setup, then try again.");
    if (problem === "host-unknown") return new RepositoryError("host-unknown","SSH does not know this server yet. Connect to it once in a terminal and check its key.");
    return new RepositoryError("remote-unreachable","The remote repository could not be read. " + reason);
}

/** Undefined only if Git says with exit code 1 that there is no such thing. With any other code it could not look, which proves nothing. */
const found = (result: Result) => result.code === 1 ? undefined : output(result).trim();

/** The name of what is in a folder, as Git writes it. */
const nameIn = (folder: string, path: string) => relative(folder,path).split(sep).join("/");
const within = <T>(path: string, work: (view: View) => Promise<T>) => view(linked(path),path,work);

const operations: [file: string, name: string][] = [["rebase-merge","rebase"],["rebase-apply","rebase"],["MERGE_HEAD","merge"],["CHERRY_PICK_HEAD","cherry-pick"],["REVERT_HEAD","revert"],["BISECT_LOG","bisect"]];
/** Between two commits of a cherry-pick or revert only the list of the rest is left. */
function operation(directory: string) {
    const todo = join(directory,"sequencer/todo");
    return operations.find(([file]) => existsSync(join(directory,file)))?.[1]
        ?? (existsSync(todo) ? parseTodo(text(todo,16 * 1024 * 1024))?.kind : undefined);
}

/** Folders of submodules. A link in place of one is a change of this repository and is never followed. */
const submodules = (path: string, rows: Entry[]) => rows.filter(r => r.mode === "160000" && lstatSync(join(path,r.name),{throwIfNoEntry:false})?.isDirectory()).map(r => r.name);

/** Leaves these working trees out. Git names a folder as a whole, also if only they are in it, so then every file is listed. */
const without = (except: readonly string[]) => except.length ? ["--untracked-files=all","--",".",...except.map(name => ":(exclude,literal)" + name)] : [];
async function status(path: string, except: readonly string[] = []): Promise<Status> {
    const link = linked(path);
    return view(link,path,async git => {
        // A submodule that was moved still answers, but for its old folder.
        if (real(output(await run(["rev-parse","--show-toplevel"],path)).replace(/\r?\n$/,"")) !== real(path)) throw new RepositoryError("links-broken","Git uses a different folder for this repository.");
        const result: Status = {changes:0,edits:0}, listed = new Set<string>();
        // Git would look into submodules with their own settings. They are looked at one by one below.
        for (const line of (await git.read(["status","--porcelain=v2","--branch","-z","--no-renames","--untracked-files=normal","--ignore-submodules=dirty",...without(except)])).split("\0")) {
            const [kind,name,value,other,...rest] = line.split(" ");
            if (kind === "#") {
                if (name === "branch.oid" && value !== "(initial)") result.head = value;
                if (name === "branch.head" && value !== "(detached)") result.branch = value;
                if (name === "branch.upstream") result.upstream = value;
                if (name === "branch.ab") { result.ahead = Number(value); result.behind = -Number(other); }
            } else if (kind) {
                result.changes++;
                if (!(kind === "1" && name === ".D")) result.edits++;
                if (kind === "1") listed.add(rest.slice(4).join(" "));
            }
        }
        if (existsSync(join(path,".gitmodules"))) for (const name of submodules(path,await entries(git.read))) if (!listed.has(name) && !except.includes(name)) {
            const folder = join(path,name);
            // Git says nothing about files in the folder of a submodule that was never filled.
            if (readLink(folder).kind === "none" ? readdirSync(folder).length : (await status(folder)).changes) { result.changes++; result.edits++; }
        }
        return result;
    });
}
/** Commits that would exist nowhere else. */
async function lonely({read}: View, tips: string[], places: string[], limit: number) {
    const range = [...tips,"--not",...places,"--"];
    const counted = (await read(["rev-list","--count",...range])).trim();
    // Without a number nobody knows, and that must not look like nothing to lose.
    if (!/^\d+$/.test(counted)) throw new RepositoryError("git-failed","Git could not do this. It did not say which commits exist only here.");
    const unpushed = Number(counted);
    const commits = unpushed && limit ? (await read(["log","--no-show-signature","-z","--format=%H%x09%s","--max-count=" + limit,...range])).split("\0").filter(Boolean)
        .map(row => ({sha:row.slice(0,row.indexOf("\t")),subject:row.slice(row.indexOf("\t") + 1,row.indexOf("\t") + 201)})) : [];
    return {unpushed,commits};
}
const worktrees = async (read: Read) => (await worktreeList(read))
    .map(({path,branch,away}) => ({path:away ? path : real(path) ?? path,branch:branch?.replace(/^refs\/heads\//,""),...(away ? {away} : {})}));
/** The remote had these at the last fetch, also one in the background by `git maintenance`. */
const remote = ["--remotes","--glob=refs/prefetch"];
/** Folders that work with a repository and would be left without it. Asked with the private settings, because the real
 *  ones of a submodule name its folder, and Git stops if that is gone. */
const users = async ({read}: View) => (await worktrees(read)).slice(1).filter(w => w.away || existsSync(w.path)).map(w => w.path);
/** Git takes objects that it cannot read for missing ones. With those of its own refs it fails here instead. */
const readableRefs = ({read}: View) => read(["rev-list","--max-count=1","--all","--"]);
/**
 * Every commit that is gone with this repository, by the names that lead to it, or by its ID alone. Who made it does not
 * matter. `stays`: other copies of this repository. Fails if one of them cannot be read, because then nobody knows.
 */
async function lostWith(git: View, stays: string[]) {
    const {read} = git;
    await readableRefs(git);
    // Only entries of a reflog may be missing. Refs, the HEAD of every worktree and earlier positions. A reflog only adds IDs: its messages prove nothing.
    let lost = (await read(["rev-list","--ignore-missing","--all","--reflog","--not",...remote,"--"])).split("\n").filter(Boolean);
    for (const place of stays) if (lost.length && existsSync(join(place,"HEAD"))) {
        const kept = new Set(await keptIn(place,lost));
        lost = lost.filter(sha => !kept.has(sha));
    }
    if (!lost.length) return [];
    const names = new Map<string,string[]>(lost.map(sha => [sha,[]]));
    for (const row of (await read(["for-each-ref","--format=%(refname)%00%(objectname)%00%(*objectname)%00"])).split("\n")) {
        const [ref,sha,peeled] = row.split("\0");
        names.get(peeled || sha)?.push(ref.replace(/^refs\/((heads|tags)\/)?/,""));
    }
    return [...names].flatMap(([sha,refs]) => refs.length ? refs.map(ref => ref + " (" + sha.slice(0,8) + ")") : [sha.slice(0,8)]);
}
/** Those of the commits that this repository has, with everything that belongs to them. */
const keptIn = (place: string, commits: string[]) => view({directory:place,common:place},undefined,async git => {
    const {read,run} = git;
    await readableRefs(git);
    const there = await read(["rev-list","--no-walk","--ignore-missing","--stdin"],commits.join("\n") + "\n");
    if (!there) return [];
    const whole = await run(["rev-list","--objects","--quiet","--missing=allow-promisor","--stdin","--not","--all"],undefined,undefined,there);
    return whole.code === 0 ? there.split("\n") : [];
});
/** Every ref that keeps commits when this branch is deleted. */
async function placesWithout(git: View, branch?: string) {
    const others = branch === undefined ? [] : [...await aliases(git.read)].filter(([,target]) => target === "refs/heads/" + branch);
    const gone = branch === undefined ? [] : [branch,...others.map(([name]) => name.replace(/^refs\/heads\//,""))];
    return [...gone.map(name => "--exclude=" + name),"--branches","--remotes","--tags"];
}
const ignoredIn = async ({read}: View, except: readonly string[] = []) => (await read(["status","--porcelain=v1","-z","--ignored","--untracked-files=normal","--ignore-submodules=all",...without(except)])).split("\0").filter(l => l.startsWith("!! ")).map(l => l.slice(3));
function modules(root: string): string[] {
    if (!existsSync(root)) return [];
    return readdirSync(root,{withFileTypes:true}).filter(e => e.isDirectory()).flatMap(({name}) => {
        const place = join(root,name);
        return existsSync(join(place,"HEAD")) && existsSync(join(place,"objects")) ? [place,...modules(join(place,"modules"))] : modules(place);
    });
}
/** `work` has to be saved first. `users` are folders that stay and would break without this one. `lost` are commits that
 *  the user can agree to lose, and nobody knows what is in `unreadable`. */
interface Holdings { work: string[]; users: string[]; ignored: string[]; lost: string[]; unreadable: string[] }
const nothing = (): Holdings => ({work:[],users:[],ignored:[],lost:[],unreadable:[]});
function include(all: Holdings, more: Holdings) {
    for (const key of Object.keys(all) as (keyof Holdings)[]) all[key].push(...more[key]);
}
/** The way from a folder to one inside of it, whose name may begin with two dots as well. */
function below(folder: string, path: string) {
    const name = nameIn(folder,path), isOutside = name === ".." || name.startsWith("../") || isAbsolute(name);
    return isOutside ? undefined : name;
}
/** The Git directory of a submodule below `directory` lies at the same place below those that stay. */
function counterparts(stays: string[], directory: string, place: string) {
    const name = below(directory,place);
    return name === undefined ? [] : stays.map(other => join(other,name));
}
/** The Git directories that have submodules of the same names and remain without these. */
function staying(common: string, removed: string[]) {
    const root = join(common,"worktrees");
    return [common,...(existsSync(root) ? readdirSync(root) : []).map(name => join(root,name)).filter(place => !removed.includes(place))];
}
/** Every object folder that Git also reads for this one, as `git clone --reference` notes them. */
function sources(objects: string, found = new Set<string>()) {
    const list = join(objects,"info/alternates");
    for (const row of existsSync(list) ? text(list).split(/\r?\n/) : []) if (row && !row.startsWith("#")) {
        if (row.startsWith("\"")) throw new RepositoryError("not-readable","CCC cannot read this list of object folders: " + list);
        const place = real(resolve(objects,row));
        if (!place || found.has(place)) continue;
        found.add(place);
        sources(place,found);
    }
    return found;
}
/** Repositories that stay but read objects from a folder that goes. They would break, and what they seem to have is not theirs. */
function borrowers(stays: string[], removed: string[]): Holdings {
    const all = nothing(), going = removed.map(path => real(path) ?? path);
    for (const store of stays.flatMap(place => [place,...modules(join(place,"modules"))])) try {
        const used = [...sources(join(store,"objects"))].some(source => going.some(folder => below(folder,source) !== undefined));
        if (used) all.users.push(store);
    } catch { all.unreadable.push(store); }
    return all;
}
/** What a repository that disappears as a whole holds. */
async function heldBy(git: View, name: string, stays: string[]): Promise<Holdings> {
    const used = await users(git);
    if (used.length) return {...nothing(),users:used};
    return {...nothing(),lost:(await lostWith(git,stays)).map(commit => name + ": " + commit)};
}
/** Submodules of a worktree keep their commits in a directory that disappears with it, also after `git submodule deinit`. */
async function submoduleWork(path: string, directory: string, rows: Entry[], stays: string[], prefix = ""): Promise<Holdings & {present: boolean}> {
    const found = nothing(), seen = new Set<string>();
    for (const name of submodules(path,rows)) {
        const folder = join(path,name), link = readLink(folder);
        if (link.kind === "none") {
            found.work.push(...readdirSync(folder).slice(0,5).map(file => prefix + name + "/" + file));
            continue;
        }
        const place = link.kind === "broken" ? undefined : link.directory;
        seen.add(place ?? folder);
        include(found,await workIn(folder,prefix + name,place ? counterparts(stays,directory,place) : []));
    }
    const root = join(directory,"modules");
    for (const place of modules(root)) {
        // Those inside a submodule that is present were checked with it.
        if ([...seen].some(s => place === s || place.startsWith(join(s,"modules")))) continue;
        seen.add(place);
        const name = prefix + nameIn(root,place);
        include(found,await view({directory:place,common:place},undefined,git => heldBy(git,name,counterparts(stays,directory,place)))
            .catch(() => ({...nothing(),unreadable:[name]})));
    }
    return {present:seen.size > 0,...found};
}
/** Everything in this folder that exists nowhere else: in itself and in its submodules. `own`: a repository of the user,
 *  whose branches, stash and HEAD have to be saved first. */
async function workIn(folder: string, name: string, stays: string[], own = false): Promise<Holdings> {
    try {
        const link = linked(folder), state = await status(folder);
        return await view(link,folder,async git => {
            const rows = await entries(git.read), found = nothing(), worktree = link.kind === "worktree";
            const tips = worktree ? ["HEAD"] : ["--exclude=refs/tags/*","--all"], places = worktree ? ["--branches","--remotes"] : [...remote,"--tags"];
            const unsaved = state.changes > 0 || operation(link.directory) !== undefined || (await hiddenEdits(git.read,folder,rows)).length > 0
                || ((worktree || own) && state.head !== undefined && (await lonely(git,tips,places,0)).unpushed > 0);
            if (unsaved) found.work.push(name);
            else if (!worktree) include(found,await heldBy(git,name,stays));
            found.ignored.push(...(await ignoredIn(git)).map(file => name + "/" + file));
            include(found,await submoduleWork(folder,link.directory,rows,stays,name + "/"));
            return found;
        });
    } catch { return {...nothing(),unreadable:[name]}; }
}
/** The folder that a registration names, also if it is gone. */
function folderOf(registration: string) {
    try { return dirname(resolve(registration,line(join(registration,"gitdir")))); } catch { return undefined; }
}
/** Work that is lost with the registration of a worktree whose folder is gone. The Git directories of its submodules are in there. */
async function registeredWork(common: string, path: string) {
    const root = join(common,"worktrees");
    const sameFolder = (place: string) => {
        const found = folderOf(place);
        return found !== undefined && (process.platform === "win32" ? found.toLowerCase() === path.toLowerCase() : found === path);
    };
    const registrations = (existsSync(root) ? readdirSync(root) : []).map(name => join(root,name)).filter(sameFolder);
    if (!registrations.length) throw new RepositoryError("links-broken","The Git registration of this folder could not be found.");
    const stays = staying(common,registrations), all = borrowers(stays,registrations);
    for (const registration of registrations) include(all,await submoduleWork(path,registration,[],stays));
    return all;
}
/** Folders with a Git marker of their own. Git does not look for them in directories it ignores. */
async function repositoriesBelow(folder: string): Promise<string[]> {
    const found: string[] = [], open = [folder];
    for (let next; (next = open.pop()) !== undefined;) {
        const place = next;
        for (const entry of await readdir(place,{withFileTypes:true}).catch(() => []))
            if (process.platform === "win32" ? entry.name.toLowerCase() === ".git" : entry.name === ".git") found.push(place); else if (entry.isDirectory()) open.push(join(place,entry.name));
    }
    return found;
}

/** Compares the files themselves with a commit. A checkout that broke off has no index that Git could compare with. */
async function foreign(git: View, path: string, commit: string) {
    const own = new Map<string,{mode: string; sha: string}>(), folders = new Set<string>();
    const above = (name: string) => name.split("/").slice(0,-1).map((_,i,parts) => parts.slice(0,i + 1).join("/"));
    for (const row of (await git.read(["ls-tree","-r","-z",commit])).split("\0").filter(Boolean)) {
        const tab = row.indexOf("\t"), name = row.slice(tab + 1), [mode,,sha] = row.slice(0,tab).split(" ");
        own.set(name,{mode,sha});
        for (const folder of above(name)) folders.add(folder);
    }
    const added: string[] = [], changed = new Set<string>(), check: string[] = [];
    // What was only staged is work as well, also if its file is gone.
    for (const {name,mode,sha} of await entries(git.read)) { const known = own.get(name); if (!known) added.push(name); else if (known.mode !== mode || known.sha !== sha) changed.add(name); }
    for (const name of (await git.read(["ls-files","--others","-z"])).split("\0").filter(Boolean)) {
        const plain = name.replace(/\/$/,"");
        // Git makes room for a file of the commit and would delete what is in its place.
        if (folders.has(plain) || above(plain).some(a => own.has(a))) changed.add(name); else if (!own.has(name)) added.push(name);
    }
    for (const [name,{mode,sha}] of own) {
        let stat;
        try { stat = lstatSync(join(path,name)); }
        // Missing, or a file is in place of its folder, which was found above.
        catch (error) { if (!["ENOENT","ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) changed.add(name); continue; }
        if (mode === "160000" && stat.isDirectory()) continue;
        if (mode === "120000" && stat.isSymbolicLink()) {
            const target = readlinkSync(join(path,name),{encoding:"buffer"});
            if (createHash(sha.length === 40 ? "sha1" : "sha256").update("blob " + target.length + "\0").update(target).digest("hex") !== sha) changed.add(name);
        // Where Git makes no links (core.symlinks) it writes a file with the target in its place.
        } else if ((mode.startsWith("100") || mode === "120000") && stat.isFile()) check.push(name); else changed.add(name);
    }
    // As the commit has it, or as a filter or a line ending setting of the user wrote it. A filter that fails proves nothing.
    for (let i = 0; i < check.length; i += 200) {
        let part = check.slice(i,i + 200);
        for (const option of [["--no-filters"],[]]) if (part.length) {
            const {code,out} = await git.run(["hash-object",...option,"--",...part]), now = out.split("\n");
            if (code === 0) part = part.filter((name,n) => own.get(name)!.sha !== now[n]);
        }
        for (const name of part) changed.add(name);
    }
    return {added,changed:[...changed]};
}

/** Git copies these small files into a new worktree. A session could put a link there and read a file of this computer in the copy. */
function present(file: string) {
    const stat = lstatSync(file,{throwIfNoEntry:false});
    if (stat && !stat.isFile()) throw new RepositoryError("git-failed","This is not a Git file: " + file);
    return stat !== undefined;
}
/** What `git worktree add` writes for a new worktree, but could not with private settings. Repeatable until the files are there. */
export async function handOver(path: string) {
    const {common,directory} = linked(path), set = (key: string, value: string) => query(common,["config","--replace-all",key,value]);
    const on = async (key: string) => (await run(["config","--get","--file",join(common,"config"),"--no-includes","--type=bool",key],common)).out.trim() === "true";
    const source = join(common,"config.worktree"), target = join(directory,"config.worktree");
    // The selection of a sparse checkout is in there, and whatever else the user set for this folder only.
    if (present(source) && !existsSync(target) && await on("extensions.worktreeConfig")) {
        const place = temporaryPlace("copy"), draft = join(place,"config");
        try {
            writeFileSync(draft,text(source,1024 * 1024));
            for (const key of ["core.bare","core.worktree"]) {
                const result = await run(["config","--unset-all","--file",draft,key],place);
                if (result.code !== 5) output(result); // 5: not set
            }
            writeFileSync(target,text(draft,1024 * 1024),{flag:"wx"}); // never through a link
        } finally { rmSync(place,{recursive:true,force:true}); }
    }
    // Git before 2.48 would take a relative link for a broken one and drop the registration. This keeps it out.
    if (!isAbsolute(line(join(path,".git")).replace(/^gitdir: /,"")) && !await on("extensions.relativeWorktrees")) {
        output(await set("core.repositoryFormatVersion","1"));
        output(await set("extensions.relativeWorktrees","true"));
    }
}

/** A link that starts at the real settings leads elsewhere from the private ones: Git for Windows shortens it before it follows the folders. */
function absoluteLink(path: string) {
    const back = join(linked(path).directory,"gitdir");
    if (!existsSync(back) || isAbsolute(line(back))) return;
    rmSync(back);
    writeFileSync(back,join(path,".git").replaceAll("\\","/") + "\n",{flag:"wx"});
}
export const nativeGit: Git = {
    link:readLink,
    status,
    enclosing(path) {
        for (let at = dirname(path);; at = dirname(at)) {
            const {kind} = readLink(at);
            if (kind === "repository" || kind === "worktree") return at;
            if (at === dirname(at)) return undefined;
        }
    },
    open:async path => {
        if (process.platform !== "win32") return [];
        const rows = (await within(path,git => git.read(["status","--porcelain=v2","-z","--no-renames","--untracked-files=no","--ignore-submodules=all"]))).split("\0");
        // Staged ones are changes in any case.
        const names = rows.filter(row => row.startsWith("1 .M ")).map(row => row.split(" ").slice(8).join(" ")), found: string[] = [];
        for (const name of names) if (await isHeld(join(path,name))) found.push(name);
        return found;
    },
    emptySubmodules:async path => existsSync(join(path,".gitmodules")) ? submodules(path,await within(path,git => entries(git.read))).filter(name => !readdirSync(join(path,name)).length).length : 0,
    operation,
    locked:directory => existsSync(join(directory,"locked")),
    leftovers:(path, branch, except = []) => {
        const link = linked(path);
        return view(link,path,async git => {
            const places = await placesWithout(git,branch);
            // A branch without a commit has no HEAD, but its folder can still hold files.
            const started = found(await git.run(["rev-parse","--verify","--quiet","HEAD^{commit}"])) !== undefined;
            const {unpushed,commits} = started ? await lonely(git,["HEAD"],places,20) : {unpushed:0,commits:[]};
            const rows = (await entries(git.read)).filter(row => !except.includes(row.name)), stays = link.kind === "worktree" ? staying(link.common,[link.directory]) : [];
            const held = borrowers(stays,[path,link.directory]), {present:submodules,...work} = await submoduleWork(path,link.directory,rows,stays);
            include(held,work);
            const ignored = [...await ignoredIn(git,except),...held.ignored];
            const nested: string[] = [], using = [...held.users], lost = [...held.lost], unreadable = [...held.unreadable];
            for (const name of ignored.filter(i => i.endsWith("/"))) for (const folder of await repositoriesBelow(join(path,name))) {
                const found = await workIn(folder,nameIn(path,folder),[],true);
                nested.push(...found.work);
                using.push(...found.users);
                lost.push(...found.lost);
                unreadable.push(...found.unreadable);
            }
            // Git names real paths. One inside this folder does not stay.
            const place = real(path) ?? path, users: string[] = [];
            for (const user of using) {
                const name = below(place,user);
                if (name === undefined) users.push(user); else nested.push(name);
            }
            return {unpushed,commits,ignored,submodules,submoduleWork:held.work,users,lost,unreadable,
                hidden:await hiddenEdits(git.read,path,rows),nested:[...new Set(nested)]};
        });
    },
    registeredWork,
    foreign:(path, commit) => within(path,git => foreign(git,path,commit)),
    preparing:directory => existsSync(join(directory,"index.lock")),
    contains:async (path, commit) => (await run(["cat-file","-e",commit + "^{commit}"],path)).code === 0,
    firstCommit:path => within(path,async git => (await git.read(["rev-list","--max-parents=0","--first-parent","HEAD"])).trim() || undefined),
    async clone(url, directory) {
        const result = await clone(["--quiet","--no-checkout","--no-recurse-submodules","--template=","--origin","origin","--",url,directory],dirname(directory),30 * 60000,remotes);
        if (result.code !== 0) throw remoteFailure(result.err);
        const common = join(directory,".git");
        const {defaultBranch} = await nativeGit.origin(common);
        if (defaultBranch) {
            // Git allows a branch in one worktree only. The original must not hold one that work needs.
            const start = (await inside(common,["rev-parse","--verify","refs/remotes/origin/" + defaultBranch + "^{commit}"])).trim();
            output(await change(common,["update-ref","HEAD",start]));
            output(await change(common,["update-ref","-d","refs/heads/" + defaultBranch]));
        }
        return {defaultBranch};
    },
    async origin(common) {
        const url = await query(common,["config","--get","remote.origin.url"]);
        const head = found(await query(common,["symbolic-ref","--quiet","refs/remotes/origin/HEAD"]));
        // The branch may be gone from the remote while its name is still noted here.
        const present = head !== undefined && found(await query(common,["rev-parse","--verify","--quiet",head + "^{commit}"])) !== undefined;
        return {url:found(url),defaultBranch:present ? head.replace(/^refs\/remotes\/origin\//,"") : undefined};
    },
    async refresh(common, url) {
        await view({directory:common,common},undefined,async ({run}) => {
            const result = await run(["fetch","--quiet","--prune","--no-recurse-submodules","origin"],30 * 60000,remotes);
            if (result.code !== 0) throw remoteFailure(result.err);
            // Fails if the remote names no branch. Then the noted one is only valid while it exists.
            await run(["remote","set-head","origin","--auto"],60000,remotes);
        },url);
        return {defaultBranch:(await nativeGit.origin(common)).defaultBranch};
    },
    serves:(common, url) => view({directory:common,common},undefined,async ({run,read}) => {
        const result = await run(["fetch","--quiet","--no-tags","--no-recurse-submodules","--refmap=","origin","HEAD"],30 * 60000,remotes);
        if (/couldn't find remote ref HEAD/.test(result.err)) throw new RepositoryError("repository-empty","This repository has no commits yet. Push a first commit, then try again.");
        if (result.code !== 0) throw remoteFailure(result.err);
        const there = (await inside(common,["rev-parse","--verify","FETCH_HEAD^{commit}"])).trim();
        const firsts = async (...from: string[]) => (await read(["rev-list","--max-parents=0",...from])).split("\n").filter(Boolean);
        const here = new Set(await firsts("--branches","--remotes","--tags"));
        return (await firsts(there)).some(commit => here.has(commit));
    },url),
    async setOrigin(common, url, former) {
        const push = found(await query(common,["config","--get","remote.origin.pushurl"]));
        if (push !== undefined && former(push)) output(await query(common,["config","--unset-all","remote.origin.pushurl"]));
        output(await query(common,["config","--replace-all","remote.origin.url",url]));
    },
    async candidates(common, text) {
        // Git on macOS stores names in composed form, whatever the keyboard or the page sent.
        const name = text.normalize("NFC");
        // Only a plain name reaches Git, never an expression such as `a..b` or an option.
        if (name.startsWith("-") || /[\s~^:?*[\]\\\p{Cc}]|\.\.|@\{/u.test(name) || !name) throw new RepositoryError("base-missing","Enter the name of a branch, a tag or a commit.");
        const places = [`refs/heads/${name}`,`refs/tags/${name}`,`refs/remotes/${name}`] as const, wanted: string[] = [name,...places];
        const patterns = name.startsWith("refs/") ? [name as `refs/${string}`] : [...places,`refs/remotes/*/${name}` as const];
        const raw = await inside(common,["for-each-ref","--format=%(refname)%09%(objectname)%09%(*objectname)%09%(objecttype)%09%(*objecttype)",...patterns]);
        const rows = raw.split("\n").filter(Boolean).map(l => l.split("\t"));
        const found: Base[] = [];
        for (const [ref,sha,peeled,type,peeledType] of rows) {
            if (!wanted.includes(ref) && !(ref.startsWith("refs/remotes/") && ref.endsWith("/" + name) && ref.split("/").length === name.split("/").length + 3)) continue;
            if ((peeledType || type) === "commit") found.push({ref,sha:peeled || sha});
        }
        if (/^[0-9a-f]{7,64}$/.test(name)) {
            const commit = await query(common,["rev-parse","--verify","--quiet","--end-of-options",name + "^{commit}"]);
            if (commit.code === 0) found.push({ref:commit.out.trim(),sha:commit.out.trim()});
        }
        return found;
    },
    ancestor:async (common, older, newer) => found(await query(common,["merge-base","--is-ancestor",older,newer])) !== undefined,
    async worktrees(common) {
        return worktrees(args => inside(common,args as Args<"safe">));
    },
    async followers(common, name) {
        return (await inside(common,["for-each-ref","--format=%(refname)%09%(objectname)%09%(upstream)%09%(worktreepath)","refs/heads"])).split("\n").filter(Boolean).flatMap(row => {
            const [ref,sha,upstream,...path] = row.split("\t"), folder = path.join("\t");
            return ref === "refs/heads/" + name || upstream === "refs/remotes/origin/" + name ? [{ref,sha,...(folder ? {path:named(common,folder) ?? folder} : {})}] : [];
        });
    },
    async obstacle(common, name) {
        const all = (await inside(common,["for-each-ref","--format=%(refname)","refs/heads"])).split("\n").map(ref => ref.replace(/^refs\/heads\//,"")).filter(Boolean);
        const fold = process.platform === "win32" || process.platform === "darwin" ? (v: string) => v.toLowerCase() : (v: string) => v;
        const target = fold(name);
        return all.find(other => { const existing = fold(other); return target.startsWith(existing + "/") || existing.startsWith(target + "/"); });
    },
    async branch(common, name) {
        const ref = `refs/heads/${name}` as const, found = await query(common,["for-each-ref","--format=%(refname) %(objectname)",ref]);
        // The pattern also finds the branches below this name.
        const row = output(found).split("\n").find(row => row.startsWith(ref + " "));
        if (row) return row.slice(ref.length + 1);
        // Git leaves out a ref that it cannot read and only remarks on it. `rev-parse` does not tell it from one that is not there.
        if (found.err.trim()) throw new RepositoryError("git-failed","Git cannot read the branch " + name + ".");
        return undefined;
    },
    heldElsewhere:(common, name, commit) => view({directory:common,common},undefined,async git =>
        (await lonely(git,[commit],await placesWithout(git,name),0)).unpushed === 0),
    async createBranch(common, name, start) { output(await change(common,["branch","--no-track",name,start])); },
    async follow(common, name, upstream) {
        const result = await query(common,["branch","--set-upstream-to",upstream,name]);
        // A branch that is gone from the remote cannot be followed any more. The copy is complete without it.
        if (result.code !== 0 && (await query(common,["rev-parse","--verify","--quiet","refs/remotes/" + upstream])).code !== 1) output(result);
    },
    async deleteBranch(common, name, at) {
        const fold = process.platform === "win32" || process.platform === "darwin" ? (v: string) => v.toLowerCase() : (v: string) => v;
        if ((await nativeGit.worktrees(common)).some(w => fold(w.branch ?? "") === fold(name))) return false;
        if ((await change(common,["update-ref","-d","refs/heads/" + name,at])).code !== 0) return false;
        await query(common,["config","--remove-section","branch." + name]); // absent without an upstream
        return true;
    },
    async addWorktree(common, path, branch) {
        present(join(common,"info/sparse-checkout"));
        mkdirSync(join(common,"worktrees"),{recursive:true}); // Git would otherwise make it beside the private settings
        await view({directory:common,common},undefined,async ({read}) => {
            await read(["worktree","add","--quiet","--no-checkout",path,branch]);
            correctMarker(path,common);
        });
        // A look meanwhile may have noted it as never asked.
        drives.answered({path});
    },
    async complete(directory) {
        // The Git process of an ended server may still be writing files here.
        for (let waited = 0; existsSync(join(directory,"index.lock")); waited += 250) {
            if (waited >= 15000) throw new RepositoryError("unconfirmed","Git may still be preparing this folder. If no Git runs, delete " + join(directory,"index.lock") + " and continue.",{lock:join(directory,"index.lock")});
            await delay(250);
        }
        return existsSync(join(directory,"index"));
    },
    async fill(path, branch) {
        await handOver(path);
        await within(path,async ({run,read,filters}) => {
            // Objects of a partial clone come from its remote only now.
            output(await run(["checkout","--quiet","--force","--no-recurse-submodules",branch,"--"],30 * 60000,{GIT_ALLOW_PROTOCOL:"http:https:ssh",GIT_NO_LAZY_FETCH:"0"}));
            for (const name of filters) {
                if ((await run(["config","--get-regexp","^filter\\." + name.replace(/[^A-Za-z0-9_-]/g,"\\$&") + "\\."])).code === 0) continue; // the user has it too
                if (/^[\w.-]+$/.test(name) && !(await read(["ls-files","-t","-z","--",":(attr:filter=" + name + ")"])).split("\0").some(f => f && !f.startsWith("S "))) continue;
                rmSync(join(linked(path).directory,"index"),{force:true}); // not complete
                throw new RepositoryError("filter-local","Files here need the filter program " + name + ", which only this repository defines. CCC does not run programs from repository settings. Add the filter to your own Git settings, for example with `git config --global`.");
            }
        });
    },
    removeWorktree:(common, path, force) => view({directory:common,common},undefined,async ({lasting}) => {
        const windows = process.platform === "win32";
        if (!existsSync(path) && movedBack(path)) throw new RepositoryError("changed","The folder of this working copy was found again: " + path + ". Look at it once more.");
        // A program that works in there keeps its folder. Git would find out only after it has deleted the rest.
        if (windows && existsSync(path)) {
            await tryMove(path);
            absoluteLink(path);
        }
        const putBack = process.platform === "darwin" && path.normalize("NFC") !== path && existsSync(path) ? wholeLink(path) : undefined;
        const answer = await lasting(["worktree","remove",...(force ? ["--force"] : []),slashes(path)],10 * 60000,path).catch((error: unknown) => { putBack?.(); throw error; });
        if (answer.code !== 0) putBack?.();
        // Git for Windows leaves long paths and links to folders behind, some without an error, and forgets the copy all the same.
        if (windows && existsSync(path) && !existsSync(join(path,".git")) && !(await worktrees(args => inside(common,args as Args<"safe">))).some(w => w.path.toLowerCase() === path.toLowerCase())) {
            try { rmSync(path,{recursive:true,force:true,maxRetries:5,retryDelay:200}); }
            catch (error) { throw new RepositoryError("git-failed","Git removed the copy, but its folder could not be deleted: " + (error as Error).message,{left:[path]}); }
            return;
        }
        output(answer);
    }),
};
