import { spawn } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { devNull } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { RepositoryError, type Base, type GitLink } from "../domain/index.js";
import type { Git, Status } from "../ports/index.js";

// An outer Git command must not redirect ours to another repository.
const selectors = ["GIT_DIR","GIT_WORK_TREE","GIT_INDEX_FILE","GIT_COMMON_DIR","GIT_OBJECT_DIRECTORY","GIT_ALTERNATE_OBJECT_DIRECTORIES","GIT_NAMESPACE","GIT_PREFIX","GIT_CONFIG_PARAMETERS"];
// Hooks and fsmonitor are programs. Pruning would drop registrations of folders that are only temporarily away.
const settings = ["core.hooksPath=" + devNull,"core.fsmonitor=false","credential.interactive=false","gc.worktreePruneExpire=never",
    "submodule.recurse=false","http.lowSpeedLimit=1000","http.lowSpeedTime=60"].flatMap(s => ["-c",s]);
const outputLimit = 64 * 1024 * 1024;

export interface Result { code: number | null; out: string; err: string }
/** Never asks anything: Git uses the logins this computer already has, or fails. */
function run(args: string[], cwd: string, timeout = 60000): Promise<Result> {
    const env: NodeJS.ProcessEnv = {...process.env,LC_ALL:"C",GIT_TERMINAL_PROMPT:"0",GIT_ASKPASS:"",SSH_ASKPASS_REQUIRE:"never",GCM_INTERACTIVE:"never",
        GIT_ALLOW_PROTOCOL:"file:http:https:ssh",GIT_PAGER:"cat"};
    for (const name of selectors) delete env[name];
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
async function git(args: string[], cwd: string, timeout?: number) {
    const result = await run(args,cwd,timeout);
    if (result.code !== 0) throw new RepositoryError("git-failed","Git could not do this. " + (explain(result.err) || "Check the repository with Git."));
    return result.out;
}
const inside = (common: string, args: string[]) => git(["--git-dir=" + common,...args],common);
const read = (path: string, args: string[]) => git(["--no-optional-locks",...args],path);

function remoteFailure(err: string) {
    const reason = explain(err);
    if (/authentication failed|could not read (username|password)|permission denied|terminal prompts disabled|access denied|403|401/i.test(err))
        return new RepositoryError("login-required","Git has no working login for this repository. Sign in with your usual Git or SSH setup, then try again.");
    if (/host key verification failed/i.test(err)) return new RepositoryError("host-unknown","SSH does not know this server yet. Connect to it once in a terminal and check its key.");
    return new RepositoryError("remote-unreachable","The remote repository could not be read. " + reason);
}

const text = (path: string) => readFileSync(path,"utf8").replace(/\r?\n$/,"");
const real = (path: string) => { try { return realpathSync(path); } catch { return undefined; } };
/** Reads the links between a folder and its Git directory. They are compared and never repaired. */
export function readLink(path: string): GitLink {
    const marker = join(path,".git");
    let stat;
    try { stat = lstatSync(marker); if (stat.isSymbolicLink()) stat = statSync(marker); }
    catch { return {kind:"none"}; }
    if (stat.isDirectory()) return existsSync(join(marker,"HEAD")) ? {kind:"repository",common:realpathSync(marker),directory:realpathSync(marker)} : {kind:"none"};
    const target = stat.size < 65536 ? /^gitdir: (.+)$/.exec(text(marker))?.[1] : undefined;
    const directory = target && real(resolve(path,target));
    if (!directory) return {kind:"broken",reason:"source-missing"};
    try {
        // A submodule has a Git directory of its own, without a shared one.
        if (!existsSync(join(directory,"commondir"))) return existsSync(join(directory,"HEAD")) ? {kind:"repository",common:directory,directory} : {kind:"broken",reason:"source-missing"};
        const common = real(resolve(directory,text(join(directory,"commondir"))));
        if (!common) return {kind:"broken",reason:"source-missing"};
        const back = real(resolve(directory,text(join(directory,"gitdir"))));
        return back && back === real(marker) ? {kind:"worktree",common,directory} : {kind:"broken",reason:"path-mismatch"};
    } catch { return {kind:"broken",reason:"path-mismatch"}; }
}

const operations: [file: string, name: string][] = [["rebase-merge","rebase"],["rebase-apply","rebase"],["MERGE_HEAD","merge"],["CHERRY_PICK_HEAD","cherry-pick"],["REVERT_HEAD","revert"],["BISECT_LOG","bisect"]];
const operation = (directory: string) => operations.find(([file]) => existsSync(join(directory,file)))?.[1];

async function status(path: string): Promise<Status> {
    // A submodule that was moved still answers, but for its old folder.
    if (real((await read(path,["rev-parse","--show-toplevel"])).replace(/\r?\n$/,"")) !== real(path)) throw new RepositoryError("links-broken","Git uses a different folder for this repository.");
    const result: Status = {changes:0,edits:0};
    for (const line of (await read(path,["status","--porcelain=v2","--branch","-z","--no-renames","--untracked-files=normal","--ignore-submodules=none"])).split("\0")) {
        const [kind,name,value,other] = line.split(" ",4);
        if (kind === "#") {
            if (name === "branch.oid" && value !== "(initial)") result.head = value;
            if (name === "branch.head" && value !== "(detached)") result.branch = value;
            if (name === "branch.upstream") result.upstream = value;
            if (name === "branch.ab") { result.ahead = Number(value); result.behind = -Number(other); }
        } else if (kind) {
            result.changes++;
            if (!(kind === "1" && name === ".D")) result.edits++;
        }
    }
    return result;
}
/** Commits that would exist nowhere else. */
async function lonely(path: string, tips: string[], places: string[], limit: number) {
    const range = [...tips,"--not",...places,"--"];
    const unpushed = Number(await read(path,["rev-list","--count",...range]));
    const commits = unpushed && limit ? (await read(path,["log","--no-show-signature","-z","--format=%H%x09%s","--max-count=" + limit,...range])).split("\0").filter(Boolean)
        .map(row => ({sha:row.slice(0,row.indexOf("\t")),subject:row.slice(row.indexOf("\t") + 1,row.indexOf("\t") + 201)})) : [];
    return {unpushed,commits};
}
const submodules = async (path: string) => (await read(path,["ls-files","--stage","-z"])).split("\0").filter(l => l.startsWith("160000 ")).map(l => l.slice(l.indexOf("\t") + 1));
/** Submodules of a worktree keep their commits in a directory that disappears with it. */
async function submoduleWork(path: string, prefix = ""): Promise<{present: boolean; work: string[]}> {
    const work: string[] = [];
    let present = false;
    for (const name of await submodules(path)) {
        const folder = join(path,name), link = readLink(folder);
        if (link.kind === "none") continue;
        present = true;
        try {
            const state = await status(folder);
            const {unpushed} = await lonely(folder,["HEAD","--branches"],["--remotes"],0);
            const stash = (await run(["--no-optional-locks","rev-parse","--verify","--quiet","refs/stash"],folder)).code === 0;
            if (link.kind === "broken" || state.changes || unpushed || stash || operation(link.directory)) work.push(prefix + name);
            work.push(...(await submoduleWork(folder,prefix + name + "/")).work);
        } catch { work.push(prefix + name); }
    }
    return {present,work};
}

export const nativeGit: Git = {
    link:readLink,
    status,
    emptySubmodules:async path => existsSync(join(path,".gitmodules")) ? (await submodules(path)).filter(name => readLink(join(path,name)).kind === "none").length : 0,
    operation,
    locked:directory => existsSync(join(directory,"locked")),
    async leftovers(path, branch) {
        const {unpushed,commits} = await lonely(path,["HEAD"],[...(branch ? ["--exclude=" + branch] : []),"--branches","--remotes"],20);
        const ignored = (await read(path,["status","--porcelain=v1","-z","--ignored","--untracked-files=normal","--ignore-submodules=all"])).split("\0").filter(l => l.startsWith("!! ")).map(l => l.slice(3));
        const {present,work} = await submoduleWork(path);
        return {unpushed,commits,ignored:ignored.slice(0,20),submodules:present,submoduleWork:work};
    },
    contains:async (path, commit) => (await run(["--no-optional-locks","cat-file","-e",commit + "^{commit}"],path)).code === 0,
    async clone(url, directory) {
        const result = await run(["clone","--quiet","--no-checkout","--no-recurse-submodules","--template=","--origin","origin","--",url,directory],dirname(directory),30 * 60000);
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
        return {url:url.code === 0 ? url.out.trim() : undefined,defaultBranch:head.code === 0 ? head.out.trim().replace(/^refs\/remotes\/origin\//,"") : undefined};
    },
    async refresh(common) {
        const result = await run(["--git-dir=" + common,"fetch","--quiet","--prune","--no-recurse-submodules","origin"],common,30 * 60000);
        if (result.code !== 0) throw remoteFailure(result.err);
    },
    async candidates(common, name) {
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
    async createBranch(common, name, start, upstream) {
        await inside(common,["branch","--no-track",name,start]);
        if (upstream) await inside(common,["branch","--set-upstream-to=" + upstream,name]);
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
    async fill(path, branch) { await git(["checkout","--quiet","--force","--no-recurse-submodules",branch,"--"],path,30 * 60000); },
    async removeWorktree(common, path, force) { await git(["--git-dir=" + common,"worktree","remove",...(force ? ["--force"] : []),path],common,10 * 60000); },
};
