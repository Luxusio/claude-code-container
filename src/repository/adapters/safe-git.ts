import { existsSync, rmSync, writeFileSync } from "node:fs";
import { devNull } from "node:os";
import { join } from "node:path";
import { text } from "../../git/adapters/files.js";
import { closed, type Closed } from "../../git/adapters/links.js";
import { ask, change, missing, ruleOf, type Args } from "../../git/adapters/process.js";
import { allowedFilters, fillPlace, noteAdded, temporaryPlace, writeSettings, type Setting } from "../../git/adapters/settings.js";
import { RepositoryError } from "../domain/index.js";

export { linked } from "../../git/adapters/links.js";
export { correctMarker, line, named, readLink, real, slashes, text } from "../../git/adapters/files.js";
export { temporaryPlace } from "../../git/adapters/settings.js";

// Hooks are programs. Pruning would drop registrations of folders that are only temporarily away.
const config = ["core.hooksPath=" + devNull,"credential.interactive=false","gc.worktreePruneExpire=never","gc.auto=0","maintenance.auto=false",
    "submodule.recurse=false","http.lowSpeedLimit=1000","http.lowSpeedTime=60"];
const quiet = {GIT_ASKPASS:"",GCM_INTERACTIVE:"never"};
const limit = 64 * 1024 * 1024;

export interface Result { code: number | null; out: string; err: string }
/** Every way in which Git cannot be started here, for example in a folder that nobody may enter. */
const notStarted = (error: unknown) => {
    const {code,syscall} = error as NodeJS.ErrnoException;
    // A file in place of the folder in which Git should start.
    const isBlocked = code === "ENOTDIR";
    if (missing(error) || isBlocked) throw new RepositoryError("git-missing","Git is not installed on this computer, or the folder is gone.");
    if (syscall?.startsWith("spawn")) throw new RepositoryError("git-failed","Git could not do this. It cannot be started in this folder (" + code + ").");
    throw error;
};
function settingsIn(file: string) {
    try { return text(file,1024 * 1024); }
    catch (error) {
        if (error instanceof RepositoryError) throw error;
        throw new RepositoryError("git-failed","Git could not do this. These settings cannot be read: " + file);
    }
}
async function start(args: Args, cwd: string, timeout = 60000, env: NodeJS.ProcessEnv = {}, input?: string): Promise<Result> {
    const {code,out,err,stopped} = await ask(args,{cwd,timeout,limit,config,input,env:{...quiet,...env}}).catch(notStarted);
    if (stopped) throw new RepositoryError("git-failed",stopped === "size" ? "Git answered with too much data." : "Git did not finish in time.");
    return {code,out:out.toString("utf8"),err};
}
/** Directly before a change in an existing repository. */
const look = (common: string, directory = common) => closed({commonDir:common,gitDir:directory},({path,to}) => new RepositoryError("not-permitted",to === undefined
    ? "Git cannot safely write in the Git folder of this repository. Nothing was changed. Delete this or put a real file in its place: " + path
    : "Git would change files outside of this repository through a link in its Git folder. Nothing was changed. "
        + "Make a change in the Git panel to read and allow the link, or delete it: " + path + " → " + to,{path,...(to === undefined ? {} : {to})}));
/** With the real settings of a folder, which nobody has checked. Never asks anything. A note goes to the repository in GIT_DIR, or else to a file of CCC. */
export async function run(args: Args<"safe" | "note">, cwd: string, env?: NodeJS.ProcessEnv) {
    if (ruleOf(args).kind === "note" && env?.GIT_DIR) look(env.GIT_DIR);
    return start(args,cwd,undefined,env);
}
/** Makes a new repository, which has no settings of its own yet. Git uses the logins this computer already has, or fails. */
export const clone = (options: string[], cwd: string, timeout: number, env: NodeJS.ProcessEnv) => start(["clone",...options],cwd,timeout,env);
/** A change that goes on when this server ends. A later one finds it through the lock of the repository. */
async function lasting(args: Args, cwd: string, timeout: number, env: NodeJS.ProcessEnv, closed: Closed, removes?: string): Promise<Result> {
    const all = {LC_ALL:"C",GIT_ALLOW_PROTOCOL:"",GIT_NO_LAZY_FETCH:"1",...quiet,...env};
    const {code,output,timedOut} = await change(cwd,args,{timeout,config,env:all,removes,closed}).catch(notStarted);
    if (timedOut) throw new RepositoryError("unconfirmed","Git did not finish in time. A part of this may have been done. Check the current state.");
    return {code,out:"",err:output};
}
/** One line for the user, without control characters. */
export const explain = (err: string) => (err.split("\n").find(l => /^(fatal|error):/.test(l)) ?? "").replace(/^(fatal|error):\s*/,"")
    .replace(/[\p{Cc}\p{Cf}]/gu,"").slice(0,300);
export function output(result: Result) {
    if (result.code !== 0) throw new RepositoryError("git-failed","Git could not do this. " + (explain(result.err) || "Check the repository with Git."));
    return result.out;
}

/** Settings that describe a repository. Every other one could name a program, another server or another folder. */
const harmless = /^(core\.(repositoryformatversion|bare|filemode|ignorecase|precomposeunicode|symlinks|autocrlf|eol|safecrlf|trustctime|checkstat|longpaths|sparsecheckout|sparsecheckoutcone|sharedrepository|logallrefupdates)|worktree\.userelativepaths|extensions\.(?!worktreeconfig$).+|branch\..+\.(remote|merge)|remote\..+\.(url|fetch|promisor|partialclonefilter))$/s;
/** They name a list of patterns, which is copied as well. */
const lists = ["core.excludesfile","core.attributesfile"];
export interface PrivateSettings {
    /** Points Git at the repository with the private settings. It goes on top of an environment without other GIT_ variables. */
    env: NodeJS.ProcessEnv;
    /** Filters that the repository itself defines and the user has not allowed. Git does not know them here. */
    filters: string[];
}
/**
 * For work that needs nothing else from the repository. Sessions in a container can change the settings of a
 * repository, also while Git runs here, and Git would run the hooks, filters and other programs they name on this computer.
 * So Git gets a private copy of the harmless settings and of the filters that the user has allowed. Everything else is
 * the real directory, also for writing.
 *
 * `path` is the working tree, undefined for commands without one. `remote` replaces every remote by an `origin` at this address.
 * The settings are read once and removed after `work`. Not for `git config`, which has to change the real file, and not for
 * the path of the main folder in `git worktree list` and `%(worktreepath)`, which Git derives from the place of the settings.
 */
export async function withPrivateSettings<T>({directory,common}: {directory: string; common: string}, path: string | undefined, work: (git: PrivateSettings) => Promise<T>, remote?: string): Promise<T> {
    const place = temporaryPlace("copy");
    try {
        const kept: Setting[] = [], filters = new Set<string>();
        let own = false;
        for (const file of [join(common,"config"),join(directory,"config.worktree")]) {
            if (!existsSync(file) || (file.endsWith(".worktree") && !own)) continue;
            writeFileSync(join(place,"raw"),settingsIn(file));
            const listed = await run(["config","--list","--file",join(place,"raw"),"--no-includes","--null"],place);
            rmSync(join(place,"raw"));
            for (const entry of output(listed).split("\0").filter(Boolean)) {
                const end = entry.indexOf("\n"), key = end < 0 ? entry : entry.slice(0,end), value = end < 0 ? "true" : entry.slice(end + 1);
                if (key.startsWith("filter.")) filters.add(key.slice(7,key.lastIndexOf(".")));
                if (key === "extensions.worktreeconfig") own = value !== "false";
                if ((lists.includes(key) || harmless.test(key)) && !(remote !== undefined && key.startsWith("remote."))) kept.push([key,value]);
            }
        }
        for (const setting of path === undefined ? [] : await allowedFilters(path,common)) {
            kept.push(setting);
            filters.delete(setting[0].slice(7,setting[0].lastIndexOf(".")));
        }
        if (remote !== undefined) kept.push(["remote.origin.url",remote],["remote.origin.fetch","+refs/heads/*:refs/remotes/origin/*"]);
        fillPlace(place,common,writeSettings(kept,place,path ?? common));
        return await work({env:{GIT_DIR:directory,GIT_COMMON_DIR:place,...(path === undefined ? {} : {GIT_WORK_TREE:path})},filters:[...filters]});
    } finally { rmSync(place,{recursive:true,force:true,maxRetries:3}); }
}
type Runner = (args: Args, timeout?: number, env?: NodeJS.ProcessEnv, input?: string) => Promise<Result>;
export interface View {
    run: Runner;
    read(args: Args, input?: string): Promise<string>;
    /** `removes`: the folder that this change deletes. No session starts there meanwhile, also after a change of the server. */
    lasting(args: Args, timeout?: number, removes?: string): Promise<Result>;
    filters: string[];
}
export const view = <T>(link: {directory: string; common: string}, path: string | undefined, work: (view: View) => Promise<T>, remote?: string) =>
    withPrivateSettings(link,path,({env,filters}) => {
        const cwd = path ?? link.common;
        const runner: Runner = async (args,timeout,extra,input) => {
            if (ruleOf(args).kind === "change") {
                look(link.common,link.directory);
                noteAdded(env.GIT_COMMON_DIR!,args,link.common);
            }
            return start(args,cwd,timeout,{...env,...extra},input);
        };
        return work({run:runner,read:async (args,input) => output(await runner(args,undefined,undefined,input)),filters,
            lasting:async (args,timeout = 60000,removes) => lasting(args,cwd,timeout,env,look(link.common,link.directory),removes)});
    },remote);
