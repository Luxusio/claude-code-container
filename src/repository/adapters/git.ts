import { spawn } from "node:child_process";
import { closeSync, constants, copyFileSync, existsSync, fstatSync, lstatSync, mkdtempSync, openSync, readdirSync, readSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { realPath } from "../../project/adapters/folders.js";
import { RepositoryError, type Base, type GitLink } from "../domain/index.js";
import type { Git, Status } from "../ports/index.js";

// An outer Git command must not redirect ours to another repository.
const selectors = ["GIT_DIR","GIT_WORK_TREE","GIT_INDEX_FILE","GIT_COMMON_DIR","GIT_OBJECT_DIRECTORY","GIT_ALTERNATE_OBJECT_DIRECTORIES","GIT_NAMESPACE","GIT_PREFIX","GIT_CONFIG_PARAMETERS"];
// Hooks and fsmonitor are programs. Pruning would drop registrations of folders that are only temporarily away.
const settings = ["core.hooksPath=" + devNull,"core.fsmonitor=false","credential.interactive=false","gc.worktreePruneExpire=never","gc.auto=0","maintenance.auto=false",
    "submodule.recurse=false","http.lowSpeedLimit=1000","http.lowSpeedTime=60"].flatMap(s => ["-c",s]);
const outputLimit = 64 * 1024 * 1024;

export interface Result { code: number | null; out: string; err: string }
/** Never asks anything: Git uses the logins this computer already has, or fails. */
function run(args: string[], cwd: string, timeout = 60000, extra: NodeJS.ProcessEnv = {}): Promise<Result> {
    const env: NodeJS.ProcessEnv = {...process.env,LC_ALL:"C",GIT_TERMINAL_PROMPT:"0",GIT_ASKPASS:"",SSH_ASKPASS_REQUIRE:"never",GCM_INTERACTIVE:"never",
        // Only a call that names its protocols may contact a remote. Git would otherwise fetch missing objects on its own.
        GIT_ALLOW_PROTOCOL:"",GIT_NO_LAZY_FETCH:"1",GIT_PAGER:"cat"};
    for (const name of selectors) delete env[name];
    Object.assign(env,extra);
    return new Promise((ok,fail) => {
        // Its own session: ssh cannot reach the terminal of the server, and Ctrl+C there does not break a clone in half.
        const child = spawn("git",["--no-pager",...settings,...args],{cwd,env,shell:false,windowsHide:true,detached:process.platform !== "win32",stdio:["ignore","pipe","pipe"]});
        const stop = () => { try { if (process.platform === "win32") child.kill("SIGKILL"); else process.kill(-child.pid!,"SIGKILL"); } catch { /* already ended */ } };
        const out: Buffer[] = [];
        let size = 0, err = "", reason: string | undefined;
        const timer = setTimeout(() => { reason = "Git did not finish in time."; stop(); },timeout);
        child.stdout.on("data",(chunk: Buffer) => {
            size += chunk.length;
            if (size > outputLimit) { reason = "Git answered with too much data."; stop(); } else out.push(chunk);
        });
        child.stderr.setEncoding("utf8").on("data",(chunk: string) => { err = (err + chunk).slice(-8192); });
        child.once("error",error => { clearTimeout(timer); fail((error as NodeJS.ErrnoException).code === "ENOENT" ? new RepositoryError("git-missing","Git is not installed on this computer, or the folder is gone.") : error); });
        child.once("close",code => {
            clearTimeout(timer);
            if (reason) fail(new RepositoryError("git-failed",reason)); else ok({code,out:Buffer.concat(out).toString("utf8"),err});
        });
    });
}
/** One line for the user, without control characters or a login that a redirect may contain. */
export const explain = (err: string) => (err.split("\n").find(l => /^(fatal|error):/.test(l)) ?? "").replace(/^(fatal|error):\s*/,"")
    .replace(/[\p{Cc}\p{Cf}]/gu,"").replace(/\/\/[^/\s@]*@/g,"//").slice(0,300);
function output(result: Result) {
    if (result.code !== 0) throw new RepositoryError("git-failed","Git could not do this. " + (explain(result.err) || "Check the repository with Git."));
    return result.out;
}
/** Only for commands that never run a filter, a transport or another program named in the repository. */
const inside = async (common: string, args: string[]) => output(await run(["--git-dir=" + common,...args],common));
const remotes = {GIT_ALLOW_PROTOCOL:"file:http:https:ssh"};

function remoteFailure(err: string) {
    const reason = explain(err);
    if (/authentication failed|could not read (username|password)|permission denied|terminal prompts disabled|access denied|403|401/i.test(err))
        return new RepositoryError("login-required","Git has no working login for this repository. Sign in with your usual Git or SSH setup, then try again.");
    if (/host key verification failed/i.test(err)) return new RepositoryError("host-unknown","SSH does not know this server yet. Connect to it once in a terminal and check its key.");
    return new RepositoryError("remote-unreachable","The remote repository could not be read. " + reason);
}

/** A session can put a pipe or a device where Git keeps a small file. Opening one normally would stop the whole server. */
function text(path: string, limit = 65536) {
    const file = openSync(path,constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    try {
        if (!fstatSync(file).isFile()) throw new RepositoryError("git-failed","This is not a Git file: " + path);
        const buffer = Buffer.alloc(limit + 1);
        let size = 0;
        for (let more = 1; more && size <= limit; size += more) more = readSync(file,buffer,size,buffer.length - size,null);
        if (size > limit) throw new RepositoryError("git-failed","This Git file is too large: " + path);
        return buffer.toString("utf8",0,size);
    } finally { closeSync(file); }
}
const line = (path: string) => text(path).replace(/\r?\n$/,"");
const real = (path: string) => { try { return realPath(path); } catch { return undefined; } };
/** Reads the links between a folder and its Git directory. They are compared and never repaired. */
export function readLink(path: string): GitLink {
    const marker = join(path,".git");
    let stat;
    try { stat = lstatSync(marker); if (stat.isSymbolicLink()) stat = statSync(marker); }
    catch { return {kind:"none"}; }
    if (stat.isDirectory()) return existsSync(join(marker,"HEAD")) ? {kind:"repository",common:realPath(marker),directory:realPath(marker)} : {kind:"none"};
    let target: string | undefined;
    try { target = /^gitdir: (.+)$/.exec(line(marker))?.[1]; } catch { /* reported as broken */ }
    const directory = target && real(resolve(path,target));
    if (!directory) return {kind:"broken",reason:"source-missing"};
    try {
        // A submodule has a Git directory of its own, without a shared one.
        if (!existsSync(join(directory,"commondir"))) return existsSync(join(directory,"HEAD")) ? {kind:"repository",common:directory,directory} : {kind:"broken",reason:"source-missing"};
        const common = real(resolve(directory,line(join(directory,"commondir"))));
        if (!common) return {kind:"broken",reason:"source-missing"};
        const back = real(resolve(directory,line(join(directory,"gitdir"))));
        return back && back === real(marker) ? {kind:"worktree",common,directory} : {kind:"broken",reason:"path-mismatch"};
    } catch { return {kind:"broken",reason:"path-mismatch"}; }
}

/** Settings that describe a repository. Every other one could name a program, another server or another folder. */
const harmless = /^(core\.(repositoryformatversion|filemode|ignorecase|precomposeunicode|symlinks|autocrlf|eol|safecrlf|trustctime|checkstat|longpaths|sparsecheckout|sparsecheckoutcone)|extensions\.(?!worktreeconfig$).+|branch\..+\.(remote|merge)|remote\..+\.(url|fetch|promisor|partialclonefilter))$/s;
const escaped = (value: string) => '"' + value.replace(/[\\"]/g,"\\$&").replace(/\n/g,"\\n") + '"';
type Runner = (args: string[], timeout?: number, env?: NodeJS.ProcessEnv) => Promise<Result>;
interface View { run: Runner; read(args: string[]): Promise<string>; filters: string[] }
/** Sessions in a container can write the settings of a repository, also while Git runs here, and Git would run the programs
 *  they name on this computer. So Git gets a private copy of the harmless settings. Everything else is the real directory. */
async function view<T>({directory,common}: {directory: string; common: string}, path: string | undefined, work: (view: View) => Promise<T>, remote?: string): Promise<T> {
    const place = mkdtempSync(join(tmpdir(),"ccc-git-"));
    try {
        let config = "", own = false;
        const filters = new Set<string>();
        for (const file of [join(common,"config"),join(directory,"config.worktree")]) {
            if (!existsSync(file) || (file.endsWith(".worktree") && !own)) continue;
            writeFileSync(join(place,"raw"),text(file,1024 * 1024));
            for (const entry of output(await run(["config","--file",join(place,"raw"),"--no-includes","--null","--list"],place)).split("\0").filter(Boolean)) {
                const end = entry.indexOf("\n"), key = end < 0 ? entry : entry.slice(0,end), value = end < 0 ? "true" : entry.slice(end + 1);
                const [,section,sub,name] = /^([^.]+)\.(?:(.*)\.)?([^.]+)$/s.exec(key) ?? [];
                if (section === "filter" && sub) filters.add(sub);
                if (key === "extensions.worktreeconfig") own = value !== "false";
                if (!section || !harmless.test(key) || (remote !== undefined && section === "remote")) continue;
                config += "[" + section + (sub === undefined ? "" : " " + escaped(sub)) + "]\n\t" + name + " = " + escaped(value) + "\n";
            }
        }
        if (remote !== undefined) config += '[remote "origin"]\n\turl = ' + escaped(remote) + "\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n";
        writeFileSync(join(place,"config"),config);
        for (const name of ["objects","refs","reftable","packed-refs","shallow","logs","worktrees","info","lfs"]) {
            const target = join(common,name), file = name === "packed-refs" || name === "shallow";
            // Git may create these two later. Through the link they end up in the real directory.
            if (!file && !existsSync(target)) continue;
            try { symlinkSync(target,join(place,name),file ? "file" : "junction"); }
            // Windows allows links to files only with an extra right.
            catch (error) { if (process.platform !== "win32" || !file) throw error; if (existsSync(target)) copyFileSync(target,join(place,name)); }
        }
        const base = {GIT_DIR:directory,GIT_COMMON_DIR:place,...(path === undefined ? {} : {GIT_WORK_TREE:path})};
        const runner: Runner = (args,timeout,env) => run(["--no-optional-locks",...args],path ?? common,timeout,{...base,...env});
        return await work({run:runner,read:async args => output(await runner(args)),filters:[...filters]});
    } finally { rmSync(place,{recursive:true,force:true,maxRetries:3}); }
}
function linked(path: string) {
    const link = readLink(path);
    if (link.kind === "none" || link.kind === "broken") throw new RepositoryError("links-broken","The Git links of this folder do not match its path.");
    return link;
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
        if (real(output(await run(["--no-optional-locks","rev-parse","--show-toplevel"],path)).replace(/\r?\n$/,"")) !== real(path)) throw new RepositoryError("links-broken","Git uses a different folder for this repository.");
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
        if (existsSync(join(path,".gitmodules"))) for (const name of submodules(path,await entries(git)))
            if (!listed.has(name) && readLink(join(path,name)).kind !== "none" && (await status(join(path,name))).changes) { result.changes++; result.edits++; }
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
/** For a repository that disappears as a whole: its remotes are the only other place. */
async function onlyHere(git: View) {
    const tips: string[] = [];
    for (const ref of ["HEAD","refs/stash"]) if ((await git.run(["rev-parse","--verify","--quiet",ref + "^{commit}"])).code === 0) tips.push(ref);
    return (await lonely(git,[...tips,"--branches"],["--remotes"],0)).unpushed > 0;
}
/** Edits of files that Git was told not to look at. */
async function hiddenEdits({read}: View, path: string, rows: Entry[]) {
    let count = 0;
    const files: Entry[] = [];
    for (const row of rows) if ((row.flag === "S" || /[a-z]/.test(row.flag)) && row.mode !== "160000") {
        let stat;
        try { stat = lstatSync(join(path,row.name)); } catch { continue; } // left out on purpose, for example by a sparse checkout
        if (stat.isFile() && row.mode !== "120000") files.push(row); else count++;
    }
    for (let i = 0; i < files.length; i += 200) {
        const part = files.slice(i,i + 200), now = (await read(["hash-object","--",...part.map(f => f.name)])).split("\n");
        count += part.filter((f,n) => f.sha !== now[n]).length;
    }
    return count;
}
const ignoredIn = async ({read}: View) => (await read(["status","--porcelain=v1","-z","--ignored","--untracked-files=normal","--ignore-submodules=all"])).split("\0").filter(l => l.startsWith("!! ")).map(l => l.slice(3));
function modules(root: string): string[] {
    if (!existsSync(root)) return [];
    return readdirSync(root,{withFileTypes:true}).filter(e => e.isDirectory()).flatMap(({name}) => {
        const place = join(root,name);
        return existsSync(join(place,"HEAD")) && existsSync(join(place,"objects")) ? [place,...modules(join(place,"modules"))] : modules(place);
    });
}
/** Submodules of a worktree keep their commits in a directory that disappears with it, also after `git submodule deinit`. */
async function submoduleWork(path: string, directory: string, rows: Entry[], prefix = ""): Promise<{present: boolean; work: string[]; ignored: string[]}> {
    const work: string[] = [], ignored: string[] = [], seen = new Set<string>();
    for (const name of submodules(path,rows)) {
        const folder = join(path,name), link = readLink(folder);
        if (link.kind === "none") continue;
        seen.add(link.kind === "broken" ? folder : link.directory);
        const found = await workIn(folder,prefix + name);
        work.push(...found.work);
        ignored.push(...found.ignored);
    }
    const root = join(directory,"modules");
    for (const place of modules(root)) {
        // Those inside a submodule that is present were checked with it.
        if ([...seen].some(s => place === s || place.startsWith(join(s,"modules")))) continue;
        seen.add(place);
        if (await view({directory:place,common:place},undefined,onlyHere).catch(() => true)) work.push(prefix + relative(root,place));
    }
    return {present:seen.size > 0,work,ignored};
}
/** Names of everything in this folder that exists nowhere else: itself and its submodules. */
async function workIn(folder: string, name: string): Promise<{work: string[]; ignored: string[]}> {
    try {
        const link = linked(folder), state = await status(folder);
        return await view(link,folder,async git => {
            const rows = await entries(git), own = state.changes > 0 || operation(link.directory) !== undefined || await hiddenEdits(git,folder,rows) > 0
                || (link.kind === "worktree" ? state.head !== undefined && (await lonely(git,["HEAD"],["--branches","--remotes"],0)).unpushed > 0 : await onlyHere(git));
            const deeper = await submoduleWork(folder,link.directory,rows,name + "/");
            return {work:[...(own ? [name] : []),...deeper.work],ignored:[...(await ignoredIn(git)).map(i => name + "/" + i),...deeper.ignored]};
        });
    } catch { return {work:[name],ignored:[]}; }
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
    emptySubmodules:async path => existsSync(join(path,".gitmodules")) ? submodules(path,await within(path,entries)).filter(name => readLink(join(path,name)).kind === "none").length : 0,
    operation,
    locked:directory => existsSync(join(directory,"locked")),
    leftovers:(path, branch) => {
        const link = linked(path);
        return view(link,path,async git => {
            const {unpushed,commits} = await lonely(git,["HEAD"],[...(branch ? ["--exclude=" + branch] : []),"--branches","--remotes"],20);
            const rows = await entries(git), below = await submoduleWork(path,link.directory,rows);
            const ignored = [...await ignoredIn(git),...below.ignored], nested: string[] = [];
            for (const name of ignored.filter(i => i.endsWith("/"))) for (const folder of await repositoriesBelow(join(path,name)))
                nested.push(...(await workIn(folder,relative(path,folder))).work);
            return {unpushed,commits,ignored:ignored.slice(0,20),submodules:below.present,submoduleWork:below.work,hidden:await hiddenEdits(git,path,rows),nested};
        });
    },
    strangers:(path, start) => within(path,async ({read}) => {
        const own = new Set((await read(["ls-tree","-r","-z","--name-only",start])).split("\0"));
        return (await read(["ls-files","--others","-z"])).split("\0").filter(name => name && !own.has(name));
    }),
    contains:async (path, commit) => (await run(["--no-optional-locks","cat-file","-e",commit + "^{commit}"],path)).code === 0,
    async clone(url, directory) {
        const result = await run(["clone","--quiet","--no-checkout","--no-recurse-submodules","--template=","--origin","origin","--",url,directory],dirname(directory),30 * 60000,remotes);
        if (result.code !== 0) throw remoteFailure(result.err);
        const common = join(directory,".git");
        const {defaultBranch} = await nativeGit.origin(common);
        if (defaultBranch) {
            // Git allows a branch in one worktree only. The original must not hold one that work needs.
            const start = (await inside(common,["rev-parse","--verify","refs/remotes/origin/" + defaultBranch + "^{commit}"])).trim();
            await inside(common,["update-ref","--no-deref","HEAD",start]);
            await inside(common,["update-ref","-d","refs/heads/" + defaultBranch]);
        }
        return {defaultBranch};
    },
    async origin(common) {
        const url = await run(["--git-dir=" + common,"config","--get","remote.origin.url"],common);
        const head = await run(["--git-dir=" + common,"symbolic-ref","--quiet","refs/remotes/origin/HEAD"],common);
        // The branch may be gone from the remote while its name is still noted here.
        const present = head.code === 0 && (await run(["--git-dir=" + common,"rev-parse","--verify","--quiet",head.out.trim() + "^{commit}"],common)).code === 0;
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
            const commit = await run(["--git-dir=" + common,"rev-parse","--verify","--quiet","--end-of-options",name + "^{commit}"],common);
            if (commit.code === 0) found.push({ref:commit.out.trim(),sha:commit.out.trim()});
        }
        return found;
    },
    ancestor:async (common, older, newer) => (await run(["--git-dir=" + common,"merge-base","--is-ancestor",older,newer],common)).code === 0,
    async worktrees(common) {
        return (await inside(common,["worktree","list","--porcelain"])).split(/\n\n/).filter(Boolean).map(block => {
            const path = /^worktree (.+)$/m.exec(block)?.[1] ?? "";
            return {path:real(path) ?? path,branch:/^branch refs\/heads\/(.+)$/m.exec(block)?.[1]};
        });
    },
    async followers(common, name) {
        return (await inside(common,["for-each-ref","--format=%(refname)%09%(objectname)%09%(upstream)%09%(worktreepath)","refs/heads"])).split("\n").filter(Boolean).flatMap(row => {
            const [ref,sha,upstream,...path] = row.split("\t"), folder = path.join("\t");
            return ref === "refs/heads/" + name || upstream === "refs/remotes/origin/" + name ? [{ref,sha,...(folder ? {path:real(folder) ?? folder} : {})}] : [];
        });
    },
    async createBranch(common, name, start) { await inside(common,["branch","--no-track",name,start]); },
    async follow(common, name, upstream) {
        const result = await run(["--git-dir=" + common,"branch","--set-upstream-to=" + upstream,name],common);
        // A branch that is gone from the remote cannot be followed any more. The copy is complete without it.
        if (result.code !== 0 && (await run(["--git-dir=" + common,"rev-parse","--verify","--quiet","refs/remotes/" + upstream],common)).code === 0) output(result);
    },
    async deleteBranch(common, name, at) {
        if ((await nativeGit.worktrees(common)).some(w => w.branch === name)) return false;
        if ((await run(["--git-dir=" + common,"update-ref","-d","refs/heads/" + name,at],common)).code !== 0) return false;
        await run(["--git-dir=" + common,"config","--remove-section","branch." + name],common); // absent without an upstream
        return true;
    },
    async addWorktree(common, path, branch) { await inside(common,["worktree","add","--quiet","--no-checkout",path,branch]); },
    async complete(directory) {
        // The Git process of an ended server may still be writing files here.
        for (let waited = 0; existsSync(join(directory,"index.lock")); waited += 250) {
            if (waited >= 15000) throw new RepositoryError("unconfirmed","Git may still be preparing this folder. If no Git runs, delete " + join(directory,"index.lock") + " and continue.");
            await delay(250);
        }
        return existsSync(join(directory,"index"));
    },
    async fill(path, branch) {
        await within(path,async ({run,read,filters}) => {
            // Objects of a partial clone come from its remote only now.
            output(await run(["checkout","--quiet","--force","--no-recurse-submodules",branch,"--"],30 * 60000,{GIT_ALLOW_PROTOCOL:"http:https:ssh",GIT_NO_LAZY_FETCH:"0"}));
            for (const name of filters) {
                if ((await run(["config","--get-regexp","^filter\\." + name.replace(/[^A-Za-z0-9_-]/g,"\\$&") + "\\."])).code === 0) continue; // the user has it too
                if (/^[\w.-]+$/.test(name) && !await read(["ls-files","-z","--",":(attr:filter=" + name + ")"])) continue;
                rmSync(join(linked(path).directory,"index"),{force:true}); // not complete
                throw new RepositoryError("filter-local","Files here need the filter program " + name + ", which only this repository defines. CCC does not run programs from repository settings. Add the filter to your own Git settings, for example with `git config --global`.");
            }
        });
    },
    removeWorktree:(common, path, force) => view({directory:common,common},undefined,async ({run}) => {
        output(await run(["worktree","remove",...(force ? ["--force"] : []),path],10 * 60000));
    }),
};
