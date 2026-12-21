import { spawn } from "node:child_process";
import { closeSync, constants, copyFileSync, existsSync, fstatSync, lstatSync, mkdtempSync, openSync, readSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { devNull, homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { realPath } from "../../project/adapters/folders.js";
import { RepositoryError, type GitLink } from "../domain/index.js";

// An outer Git command must not redirect ours to another repository.
const selectors = ["GIT_DIR","GIT_WORK_TREE","GIT_INDEX_FILE","GIT_COMMON_DIR","GIT_OBJECT_DIRECTORY","GIT_ALTERNATE_OBJECT_DIRECTORIES","GIT_NAMESPACE","GIT_PREFIX","GIT_CONFIG_PARAMETERS"];
// Hooks and fsmonitor are programs. Pruning would drop registrations of folders that are only temporarily away.
const settings = ["core.hooksPath=" + devNull,"core.fsmonitor=false","credential.interactive=false","gc.worktreePruneExpire=never","gc.auto=0","maintenance.auto=false",
    "submodule.recurse=false","http.lowSpeedLimit=1000","http.lowSpeedTime=60"].flatMap(s => ["-c",s]);
const outputLimit = 64 * 1024 * 1024;

export interface Result { code: number | null; out: string; err: string }
/** Never asks anything: Git uses the logins this computer already has, or fails. */
export function run(args: string[], cwd: string, timeout = 60000, extra: NodeJS.ProcessEnv = {}): Promise<Result> {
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
export function output(result: Result) {
    if (result.code !== 0) throw new RepositoryError("git-failed","Git could not do this. " + (explain(result.err) || "Check the repository with Git."));
    return result.out;
}
/** A session can put a pipe or a device where Git keeps a small file. Opening one normally would stop the whole server. */
export function text(path: string, limit = 65536) {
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
export const line = (path: string) => text(path).replace(/\r?\n$/,"");
export const real = (path: string) => { try { return realPath(path); } catch { return undefined; } };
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

/** The links of a working tree, checked in both directions. */
export function linked(path: string) {
    const link = readLink(path);
    if (link.kind === "none" || link.kind === "broken") throw new RepositoryError("links-broken","The Git links of this folder do not match its path.");
    return link;
}

/** Settings that describe a repository. Every other one could name a program, another server or another folder. */
const harmless = /^(core\.(repositoryformatversion|bare|filemode|ignorecase|precomposeunicode|symlinks|autocrlf|eol|safecrlf|trustctime|checkstat|longpaths|sparsecheckout|sparsecheckoutcone|sharedrepository|logallrefupdates)|worktree\.userelativepaths|extensions\.(?!worktreeconfig$).+|branch\..+\.(remote|merge)|remote\..+\.(url|fetch|promisor|partialclonefilter))$/s;
/** Settings that name a list of patterns. Git gets a copy of the list. */
const lists = ["core.excludesfile","core.attributesfile"];
const escaped = (value: string) => '"' + value.replace(/[\\"]/g,"\\$&").replace(/\n/g,"\\n") + '"';
export interface PrivateSettings {
    /** Points Git at the repository with the private settings. It goes on top of an environment without other GIT_ variables. */
    env: NodeJS.ProcessEnv;
    /** Filters that the repository itself defines. Git does not know them here. */
    filters: string[];
}
/**
 * The one way to run Git in a folder that a session can write. Sessions in a container can change the settings of a
 * repository, also while Git runs here, and Git would run the hooks, filters and other programs they name on this computer.
 * So Git gets a private copy of the harmless settings. Everything else is the real directory, also for writing.
 *
 * `path` is the working tree, undefined for commands without one. `remote` replaces every remote by an `origin` at this address.
 * The settings are read once and removed after `work`. Not for `git config`, which has to change the real file, and not for
 * the path of the main folder in `git worktree list` and `%(worktreepath)`, which Git derives from the place of the settings.
 */
export async function withPrivateSettings<T>({directory,common}: {directory: string; common: string}, path: string | undefined, work: (git: PrivateSettings) => Promise<T>, remote?: string): Promise<T> {
    const place = mkdtempSync(join(tmpdir(),"ccc-git-"));
    try {
        let config = "", own = false;
        const filters = new Set<string>();
        for (const file of [join(common,"config"),join(directory,"config.worktree")]) {
            if (!existsSync(file) || (file.endsWith(".worktree") && !own)) continue;
            writeFileSync(join(place,"raw"),text(file,1024 * 1024));
            for (const entry of output(await run(["config","--file",join(place,"raw"),"--no-includes","--null","--list"],place)).split("\0").filter(Boolean)) {
                const end = entry.indexOf("\n"), key = end < 0 ? entry : entry.slice(0,end);
                let value = end < 0 ? "true" : entry.slice(end + 1);
                const [,section,sub,name] = /^([^.]+)\.(?:(.*)\.)?([^.]+)$/s.exec(key) ?? [];
                if (section === "filter" && sub) filters.add(sub);
                if (key === "extensions.worktreeconfig") own = value !== "false";
                if (lists.includes(key)) {
                    let patterns = "";
                    // Git also goes on without a list that is not there.
                    try { patterns = text(resolve(path ?? common,value.replace(/^~(?=\/)/,homedir())),1024 * 1024); } catch { /* empty */ }
                    writeFileSync(value = join(place,name),patterns);
                } else if (!section || !harmless.test(key) || (remote !== undefined && section === "remote")) continue;
                config += "[" + section + (sub === undefined ? "" : " " + escaped(sub)) + "]\n\t" + name + " = " + escaped(value) + "\n";
            }
        }
        if (remote !== undefined) config += '[remote "origin"]\n\turl = ' + escaped(remote) + "\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n";
        writeFileSync(join(place,"config"),config);
        for (const name of ["objects","refs","reftable","packed-refs","shallow","HEAD","logs","worktrees","info","lfs"]) {
            const target = join(common,name), file = ["packed-refs","shallow","HEAD"].includes(name);
            // Git may create the files later. Through the link they end up in the real directory.
            if (!file && !existsSync(target)) continue;
            try { symlinkSync(target,join(place,name),file ? "file" : "junction"); }
            // Windows allows links to files only with an extra right.
            catch (error) { if (process.platform !== "win32" || !file) throw error; if (existsSync(target)) copyFileSync(target,join(place,name)); }
        }
        return await work({env:{GIT_DIR:directory,GIT_COMMON_DIR:place,...(path === undefined ? {} : {GIT_WORK_TREE:path})},filters:[...filters]});
    } finally { rmSync(place,{recursive:true,force:true,maxRetries:3}); }
}
type Runner = (args: string[], timeout?: number, env?: NodeJS.ProcessEnv) => Promise<Result>;
export interface View { run: Runner; read(args: string[]): Promise<string>; filters: string[] }
export const view = <T>(link: {directory: string; common: string}, path: string | undefined, work: (view: View) => Promise<T>, remote?: string) =>
    withPrivateSettings(link,path,({env,filters}) => {
        const runner: Runner = (args,timeout,extra) => run(["--no-optional-locks",...args],path ?? link.common,timeout,{...env,...extra});
        return work({run:runner,read:async args => output(await runner(args)),filters});
    },remote);
