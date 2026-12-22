import { existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Args } from "../../git/adapters/process.js";
import { RepositoryError, type Base } from "../domain/index.js";
import type { Git, Status } from "../ports/index.js";
import { clone, explain, line, linked, output, readLink, real, run, temporaryPlace, text, view, type View } from "./safe-git.js";

/** The real settings, only for questions that never run a hook, a filter, a transport or another program named in the repository. */
const query = (common: string, args: Args<"safe" | "note">) => run(args,common,{GIT_DIR:common});
const inside = async (common: string, args: Args<"safe">) => output(await query(common,args));
/** Changes of refs and worktrees, which would run hooks. */
const change = (common: string, args: Args) => view({directory:common,common},undefined,({run}) => run(args));
const remotes = {GIT_ALLOW_PROTOCOL:"file:http:https:ssh"};

function remoteFailure(err: string) {
    const reason = explain(err);
    if (/authentication failed|could not read (username|password)|permission denied|terminal prompts disabled|access denied|403|401/i.test(err))
        return new RepositoryError("login-required","Git has no working login for this repository. Sign in with your usual Git or SSH setup, then try again.");
    if (/host key verification failed/i.test(err)) return new RepositoryError("host-unknown","SSH does not know this server yet. Connect to it once in a terminal and check its key.");
    return new RepositoryError("remote-unreachable","The remote repository could not be read. " + reason);
}

const within = <T>(path: string, work: (view: View) => Promise<T>) => view(linked(path),path,work);

const operations: [file: string, name: string][] = [["rebase-merge","rebase"],["rebase-apply","rebase"],["MERGE_HEAD","merge"],["CHERRY_PICK_HEAD","cherry-pick"],["REVERT_HEAD","revert"],["BISECT_LOG","bisect"]];
const operation = (directory: string) => operations.find(([file]) => existsSync(join(directory,file)))?.[1];

interface Entry { flag: string; mode: string; sha: string; name: string }
const entries = async ({read}: View) => (await read(["ls-files","-v","--stage","-z"])).split("\0").filter(Boolean).map((row): Entry => {
    const tab = row.indexOf("\t"), [flag,mode,sha] = row.slice(0,tab).split(" ");
    return {flag,mode,sha,name:row.slice(tab + 1)};
});
/** Folders of submodules. A link in place of one is a change of this repository and is never followed. */
const submodules = (path: string, rows: Entry[]) => rows.filter(r => r.mode === "160000" && lstatSync(join(path,r.name),{throwIfNoEntry:false})?.isDirectory()).map(r => r.name);

async function status(path: string): Promise<Status> {
    const link = linked(path);
    return view(link,path,async git => {
        // A submodule that was moved still answers, but for its old folder.
        if (real(output(await run(["rev-parse","--show-toplevel"],path)).replace(/\r?\n$/,"")) !== real(path)) throw new RepositoryError("links-broken","Git uses a different folder for this repository.");
        const result: Status = {changes:0,edits:0}, listed = new Set<string>();
        // Git would look into submodules with their own settings. They are looked at one by one below.
        for (const line of (await git.read(["status","--porcelain=v2","--branch","-z","--no-renames","--untracked-files=normal","--ignore-submodules=dirty"])).split("\0")) {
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
        if (existsSync(join(path,".gitmodules"))) for (const name of submodules(path,await entries(git))) if (!listed.has(name)) {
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
    const unpushed = Number(await read(["rev-list","--count",...range]));
    const commits = unpushed && limit ? (await read(["log","--no-show-signature","-z","--format=%H%x09%s","--max-count=" + limit,...range])).split("\0").filter(Boolean)
        .map(row => ({sha:row.slice(0,row.indexOf("\t")),subject:row.slice(row.indexOf("\t") + 1,row.indexOf("\t") + 201)})) : [];
    return {unpushed,commits};
}
/** What `git worktree list --porcelain` answers. */
const listed = (raw: string) => raw.split(/\n\n/).filter(Boolean).map(block => {
    const path = /^worktree (.+)$/m.exec(block)?.[1] ?? "";
    return {path:real(path) ?? path,branch:/^branch refs\/heads\/(.+)$/m.exec(block)?.[1]};
});
/**
 * What a repository that would disappear as a whole holds alone. `reasons` keep it, each as an addition to its name. The
 * commits of `tags` are only held by these tags. Releases are often tagged like that, so the user can agree to lose them.
 * The same goes for a commit of `recorded`, those that the repository around this one names for its submodules.
 * `stays` is another copy of this repository, whose commits are not lost. Other than that, only the remotes count.
 */
async function onlyHere(git: View, stays?: string, recorded: string[] = []): Promise<{reasons: string[]; tags: string[]}> {
    const kept = await keptIn(stays);
    // Another folder works with this repository and would be left without it. Asked with the private settings, because
    // the real ones of a submodule name its folder, and Git stops if that is gone.
    const used = listed(await git.read(["worktree","list","--porcelain"])).slice(1).filter(w => existsSync(w.path));
    if (used.length) return {reasons:used.map(w => " (worktree: " + w.path + ")"),tags:[]};
    // Fetched in the background by `git maintenance`.
    const places = ["--remotes","--glob=refs/prefetch"];
    const missing = async (tips: string[], elsewhere: string[]) =>
        (await git.read(["rev-list","--ignore-missing","--stdin",...tips,"--not",...elsewhere,"--"],kept)).split("\n").filter(Boolean);
    const others = "--exclude=refs/tags/*";
    // Branches and the stash. A tag beside them does not make them less of a work of the user.
    if ((await missing(["--max-count=1",others,"--glob=refs/*"],places)).length) return {reasons:[""],tags:[]};
    // `--all` also covers the HEAD of every worktree. That of an untouched submodule is often the commit of a tag.
    const pinned: string[] = [];
    if ((await missing(["--max-count=1",others,"--all"],[...places,"--tags"])).length) {
        const head = (await git.read(["rev-parse","--verify","HEAD"])).trim();
        const beyond = async () => (await missing(["--max-count=1",others,"--all"],[...places,"--tags",head])).length > 0;
        if (!recorded.includes(head) || await beyond() || !await fetched(git,head)) return {reasons:[""],tags:[]};
        if (!await checkedOut(stays,head)) pinned.push(head.slice(0,8));
    }
    const lost = new Set(await missing(["--tags"],places));
    if (!lost.size) return {reasons:[],tags:pinned};
    const rows = (await git.read(["for-each-ref","--format=%(refname:lstrip=2) %(objectname) %(*objectname)","refs/tags"])).split("\n");
    const tags = rows.map(row => row.split(" ")).flatMap(([name,...shas]) => {
        const sha = shas.find(sha => lost.has(sha));
        return sha ? [name + " (" + sha.slice(0,8) + ")"] : [];
    });
    return {reasons:tags.length ? [] : [""],tags:[...tags,...pinned]};
}
/** Whether HEAD came to this commit by a checkout, as `git submodule update` does it. One that was made here is work of the user. */
async function fetched({read}: View, commit: string) {
    const moves = (await read(["log","-g","--format=%H %gs","HEAD","--"])).split("\n").filter(move => move.startsWith(commit));
    return moves.at(-1)?.startsWith(commit + " checkout: ") ?? false;
}
/** Whether the HEAD of a repository that stays is this commit or a later one. */
async function checkedOut(place: string | undefined, commit: string) {
    if (!place || !existsSync(join(place,"HEAD"))) return false;
    return view({directory:place,common:place},undefined,async ({run}) => (await run(["merge-base","--is-ancestor",commit,"HEAD"])).code === 0).catch(() => false);
}
/** Commits of a repository that stays, as input of `onlyHere`. Only refs count: they keep a commit for good. */
async function keptIn(place: string | undefined) {
    if (!place || !existsSync(join(place,"HEAD"))) return "";
    // The type is asked for so that Git looks at the objects themselves and fails if one is missing.
    const refs = await view({directory:place,common:place},undefined,({read}) => read(["for-each-ref","--format=%(objecttype) %(objectname)"])).catch(() => "");
    return refs.split("\n").filter(row => /^(commit|tag) /.test(row)).map(row => "^" + row.slice(row.indexOf(" ") + 1) + "\n").join("");
}
/** Edits of files that Git was told not to look at. */
async function hiddenEdits({read}: View, path: string, rows: Entry[]) {
    const found: string[] = [], files: Entry[] = [];
    for (const row of rows) if ((row.flag === "S" || /[a-z]/.test(row.flag)) && row.mode !== "160000") {
        let stat;
        try { stat = lstatSync(join(path,row.name)); } catch { continue; } // left out on purpose, for example by a sparse checkout
        if (stat.isFile() && row.mode !== "120000") files.push(row); else found.push(row.name);
    }
    for (let i = 0; i < files.length; i += 200) {
        const part = files.slice(i,i + 200), now = (await read(["hash-object","--",...part.map(f => f.name)])).split("\n");
        found.push(...part.filter((f,n) => f.sha !== now[n]).map(f => f.name));
    }
    return found.sort();
}
/** Other names of a branch, made with `git symbolic-ref`. They lead nowhere without it. */
const aliases = async ({read}: View, branch: string) => (await read(["for-each-ref","--format=%(refname:lstrip=2) %(symref)","refs/heads"])).split("\n")
    .filter(row => row.endsWith(" refs/heads/" + branch)).map(row => row.slice(0,row.indexOf(" ")));
/** Every ref that keeps commits when this branch is deleted. */
async function placesWithout(git: View, branch?: string) {
    const gone = branch === undefined ? [] : [branch,...await aliases(git,branch)];
    return [...gone.map(name => "--exclude=" + name),"--branches","--remotes","--tags"];
}
const ignoredIn = async ({read}: View) => (await read(["status","--porcelain=v1","-z","--ignored","--untracked-files=normal","--ignore-submodules=all"])).split("\0").filter(l => l.startsWith("!! ")).map(l => l.slice(3));
function modules(root: string): string[] {
    if (!existsSync(root)) return [];
    return readdirSync(root,{withFileTypes:true}).filter(e => e.isDirectory()).flatMap(({name}) => {
        const place = join(root,name);
        return existsSync(join(place,"HEAD")) && existsSync(join(place,"objects")) ? [place,...modules(join(place,"modules"))] : modules(place);
    });
}
/** `work` exists nowhere else, and neither do the commits of `tags`. */
interface Holdings { work: string[]; ignored: string[]; tags: string[] }
/** The Git directory of a submodule below `directory` lies at the same place below the one that stays. */
function counterpart(stays: string | undefined, directory: string, place: string) {
    const name = relative(directory,place);
    return stays && !name.startsWith("..") && !isAbsolute(name) ? join(stays,name) : undefined;
}
/**
 * Submodules of a worktree keep their commits in a directory that disappears with it, also after `git submodule deinit`.
 * `stays`: Git directory that has submodules of the same names and is not removed.
 */
async function submoduleWork(path: string, directory: string, rows: Entry[], stays?: string, prefix = ""): Promise<Holdings & {present: boolean}> {
    const found: Holdings = {work:[],ignored:[],tags:[]}, seen = new Set<string>();
    const recorded = rows.filter(row => row.mode === "160000").map(row => row.sha);
    for (const name of submodules(path,rows)) {
        const folder = join(path,name), link = readLink(folder);
        if (link.kind === "none") { found.work.push(...readdirSync(folder).slice(0,5).map(file => prefix + name + "/" + file)); continue; }
        seen.add(link.kind === "broken" ? folder : link.directory);
        const inner = await workIn(folder,prefix + name,link.kind === "broken" ? undefined : counterpart(stays,directory,link.directory),recorded);
        found.work.push(...inner.work);
        found.ignored.push(...inner.ignored);
        found.tags.push(...inner.tags);
    }
    const root = join(directory,"modules");
    for (const place of modules(root)) {
        // Those inside a submodule that is present were checked with it.
        if ([...seen].some(s => place === s || place.startsWith(join(s,"modules")))) continue;
        seen.add(place);
        const name = prefix + relative(root,place), other = counterpart(stays,directory,place);
        const {reasons,tags} = await view({directory:place,common:place},undefined,git => onlyHere(git,other,recorded)).catch(() => ({reasons:[""],tags:[]}));
        found.work.push(...reasons.map(reason => name + reason));
        found.tags.push(...tags.map(tag => name + ": " + tag));
    }
    return {present:seen.size > 0,...found};
}
/** Everything in this folder that exists nowhere else: in itself and in its submodules. */
async function workIn(folder: string, name: string, stays?: string, recorded?: string[]): Promise<Holdings> {
    try {
        const link = linked(folder), state = await status(folder);
        return await view(link,folder,async git => {
            const rows = await entries(git), own = state.changes > 0 || operation(link.directory) !== undefined || (await hiddenEdits(git,folder,rows)).length > 0
                || (link.kind === "worktree" && state.head !== undefined && (await lonely(git,["HEAD"],["--branches","--remotes"],0)).unpushed > 0);
            const {reasons,tags} = own ? {reasons:[""],tags:[]} : link.kind === "worktree" ? {reasons:[],tags:[]} : await onlyHere(git,stays,recorded);
            const deeper = await submoduleWork(folder,link.directory,rows,stays,name + "/");
            return {work:[...reasons.map(reason => name + reason),...deeper.work],
                ignored:[...(await ignoredIn(git)).map(i => name + "/" + i),...deeper.ignored],
                tags:[...tags.map(tag => name + ": " + tag),...deeper.tags]};
        });
    } catch { return {work:[name],ignored:[],tags:[]}; }
}
/** The folder that a registration names, also if it is gone. */
function folderOf(registration: string) {
    try { return dirname(resolve(registration,line(join(registration,"gitdir")))); } catch { return undefined; }
}
/** Work that is lost with the registration of a worktree whose folder is gone. The Git directories of its submodules are in there. */
async function registeredWork(common: string, path: string) {
    const root = join(common,"worktrees");
    const registrations = (existsSync(root) ? readdirSync(root) : []).map(name => join(root,name)).filter(place => folderOf(place) === path);
    if (!registrations.length) throw new RepositoryError("links-broken","The Git registration of this folder could not be found.");
    const all = await Promise.all(registrations.map(async registration => {
        // Its index is still there and names the commits of its submodules.
        const rows = await view({directory:registration,common},undefined,entries).catch(() => []);
        return submoduleWork(path,registration,rows,common);
    }));
    return {work:all.flatMap(found => found.work),tags:all.flatMap(found => found.tags)};
}
/** Folders with a Git marker of their own. Git does not look for them in directories it ignores. */
async function repositoriesBelow(folder: string): Promise<string[]> {
    const found: string[] = [], open = [folder];
    for (let next; (next = open.pop()) !== undefined;) {
        const place = next;
        for (const entry of await readdir(place,{withFileTypes:true}).catch(() => []))
            if (entry.name === ".git") found.push(place); else if (entry.isDirectory()) open.push(join(place,entry.name));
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
    for (const {name,mode,sha} of await entries(git)) { const known = own.get(name); if (!known) added.push(name); else if (known.mode !== mode || known.sha !== sha) changed.add(name); }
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
        } else if (mode.startsWith("100") && stat.isFile()) check.push(name); else changed.add(name);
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
async function handOver(path: string) {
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
    emptySubmodules:async path => existsSync(join(path,".gitmodules")) ? submodules(path,await within(path,entries)).filter(name => !readdirSync(join(path,name)).length).length : 0,
    operation,
    locked:directory => existsSync(join(directory,"locked")),
    leftovers:(path, branch) => {
        const link = linked(path);
        return view(link,path,async git => {
            const places = await placesWithout(git,branch);
            // A branch without a commit has no HEAD, but its folder can still hold files.
            const started = (await git.run(["rev-parse","--verify","--quiet","HEAD^{commit}"])).code === 0;
            const {unpushed,commits} = started ? await lonely(git,["HEAD"],places,20) : {unpushed:0,commits:[]};
            const rows = await entries(git), below = await submoduleWork(path,link.directory,rows,link.kind === "worktree" ? link.common : undefined);
            const ignored = [...await ignoredIn(git),...below.ignored], nested: string[] = [], tags = [...below.tags];
            for (const name of ignored.filter(i => i.endsWith("/"))) for (const folder of await repositoriesBelow(join(path,name))) {
                const found = await workIn(folder,relative(path,folder));
                nested.push(...found.work);
                tags.push(...found.tags);
            }
            return {unpushed,commits,ignored,submodules:below.present,submoduleWork:below.work,tags,hidden:await hiddenEdits(git,path,rows),nested};
        });
    },
    registeredWork,
    foreign:(path, commit) => within(path,git => foreign(git,path,commit)),
    preparing:directory => existsSync(join(directory,"index.lock")),
    contains:async (path, commit) => (await run(["cat-file","-e",commit + "^{commit}"],path)).code === 0,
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
        const head = await query(common,["symbolic-ref","--quiet","refs/remotes/origin/HEAD"]);
        // The branch may be gone from the remote while its name is still noted here.
        const present = head.code === 0 && (await query(common,["rev-parse","--verify","--quiet",head.out.trim() + "^{commit}"])).code === 0;
        return {url:url.code === 0 ? url.out.trim() : undefined,defaultBranch:present ? head.out.trim().replace(/^refs\/remotes\/origin\//,"") : undefined};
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
    async candidates(common, text) {
        // Git on macOS stores names in composed form, whatever the keyboard or the page sent.
        const name = text.normalize("NFC");
        // Only a plain name reaches Git, never an expression such as `a..b` or an option.
        if (name.startsWith("-") || /[\s~^:?*[\]\\\p{Cc}]|\.\.|@\{/u.test(name) || !name) throw new RepositoryError("base-missing","Enter the name of a branch, a tag or a commit.");
        const wanted = [name,"refs/heads/" + name,"refs/tags/" + name,"refs/remotes/" + name];
        const rows = (await inside(common,["for-each-ref","--format=%(refname)%09%(objectname)%09%(*objectname)%09%(objecttype)%09%(*objecttype)",
            ...(name.startsWith("refs/") ? [name] : [...wanted.slice(1),"refs/remotes/*/" + name])])).split("\n").filter(Boolean).map(l => l.split("\t"));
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
    ancestor:async (common, older, newer) => (await query(common,["merge-base","--is-ancestor",older,newer])).code === 0,
    async worktrees(common) {
        return listed(await inside(common,["worktree","list","--porcelain"]));
    },
    async followers(common, name) {
        return (await inside(common,["for-each-ref","--format=%(refname)%09%(objectname)%09%(upstream)%09%(worktreepath)","refs/heads"])).split("\n").filter(Boolean).flatMap(row => {
            const [ref,sha,upstream,...path] = row.split("\t"), folder = path.join("\t");
            return ref === "refs/heads/" + name || upstream === "refs/remotes/origin/" + name ? [{ref,sha,...(folder ? {path:real(folder) ?? folder} : {})}] : [];
        });
    },
    async branch(common, name) {
        const ref = "refs/heads/" + name, found = await query(common,["for-each-ref","--format=%(objectname) %(refname)",ref]);
        // The pattern also finds the branches below this name.
        const row = output(found).split("\n").find(row => row.slice(row.indexOf(" ") + 1) === ref);
        if (row) return row.slice(0,row.indexOf(" "));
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
        if (result.code !== 0 && (await query(common,["rev-parse","--verify","--quiet","refs/remotes/" + upstream])).code === 0) output(result);
    },
    async deleteBranch(common, name, at) {
        if ((await nativeGit.worktrees(common)).some(w => w.branch === name)) return false;
        if ((await change(common,["update-ref","-d","refs/heads/" + name,at])).code !== 0) return false;
        await query(common,["config","--remove-section","branch." + name]); // absent without an upstream
        return true;
    },
    async addWorktree(common, path, branch) {
        present(join(common,"info/sparse-checkout"));
        mkdirSync(join(common,"worktrees"),{recursive:true}); // Git would otherwise make it beside the private settings
        await view({directory:common,common},undefined,async ({read}) => {
            await read(["worktree","add","--quiet","--no-checkout",path,branch]);
            // Git before 2.48 writes the place of the settings into the new folder.
            const marker = join(path,".git"), target = resolve(path,line(marker).replace(/^gitdir: /,"")), directory = real(target);
            if (directory && directory !== target) writeFileSync(marker,"gitdir: " + directory + "\n");
        });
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
        output(await lasting(["worktree","remove",...(force ? ["--force"] : []),path],10 * 60000,path));
    }),
};
