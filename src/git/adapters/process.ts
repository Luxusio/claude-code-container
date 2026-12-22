import { spawn, type StdioOptions } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The only place that starts Git for the Git panel, the working copies, extensions and integrations. The callers add
 * their options and turn a failure into their own kind of error.
 */

// Variables that would point Git at another repository, index or configuration, or name a program.
const inherited = new RegExp("^(GIT_(DIR|WORK_TREE|IMPLICIT_WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|PREFIX"
    + "|CONFIG|CONFIG_PARAMETERS|CONFIG_COUNT|CONFIG_KEY_\\d+|CONFIG_VALUE_\\d+|GRAFT_FILE|SHALLOW_FILE|NO_REPLACE_OBJECTS|REPLACE_REF_BASE|ATTR_SOURCE"
    + "|(LITERAL|GLOB|NOGLOB|ICASE)_PATHSPECS|EXTERNAL_DIFF|TEMPLATE_DIR|REFLOG_ACTION|ASKPASS|TRACE.*)|SSH_ASKPASS)$","i");
function environment(extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const env = {...process.env};
    for (const name of Object.keys(env)) if (inherited.test(name)) delete env[name];
    // `ext::<command>` is a command in the place of an address.
    if (env.GIT_ALLOW_PROTOCOL) env.GIT_ALLOW_PROTOCOL = env.GIT_ALLOW_PROTOCOL.split(":").filter(name => name !== "ext").join(":");
    // Without a terminal, askpass program or editor nothing can wait for an answer that nobody sees.
    return {...env,GIT_TERMINAL_PROMPT:"0",SSH_ASKPASS_REQUIRE:"never",GIT_EDITOR:"true",GIT_SEQUENCE_EDITOR:"true",GIT_PAGER:"cat",...extra};
}
/** Neither a question nor a change needs these, so the program that a repository names there never runs. */
const never = ["core.fsmonitor=false","protocol.ext.allow=never"];
const settings = (list: string[]) => list.flatMap(setting => ["-c",setting]);

const plain = ["--no-ext-diff","--no-textconv"], outside = "--ignore-submodules=dirty", unsigned = "--no-show-signature";
interface Rule {
    /**
     * What it may do, and so which settings it may see.
     * safe: changes nothing and starts no program that settings can name. Also for a folder that nobody has checked.
     * question: changes nothing, but can start such a program. It sees no command that the user has not allowed.
     * note: starts no program and changes nothing but a settings file.
     * change: everything else, such as what runs hooks. Only once the user has allowed the commands, or without them.
     */
    kind: "safe" | "question" | "note" | "change";
    /** The answer depends on the real place of the settings. */
    real?: true;
    /** How many arguments may follow, if more of them would make it another kind of command. */
    most?: 0 | 1;
    /** Always given, before those of the caller, so that a caller can still ask for something else by name. */
    options?: readonly string[];
}
/** Every command of Git that CCC uses. Another one does not compile until somebody has decided here what it may see.
 *  Where the first argument decides what a command does, it belongs to the name. */
export const commands = {
    "config --get":{kind:"safe",real:true}, "config --get-regexp":{kind:"safe",real:true}, "config --list":{kind:"safe",real:true},
    "remote":{kind:"safe",real:true,most:0}, "remote get-url":{kind:"safe",real:true}, "worktree list":{kind:"safe",real:true},
    "symbolic-ref --quiet":{kind:"safe",real:true,most:1}, "rev-parse":{kind:"safe",real:true}, "for-each-ref":{kind:"safe",real:true},
    "var":{kind:"safe",real:true,most:1}, "cat-file -e":{kind:"safe",most:1}, "cat-file blob":{kind:"safe",most:1}, "cat-file --batch":{kind:"safe",most:0},
    "ls-files --stage":{kind:"safe",most:1}, "ls-tree":{kind:"safe"}, "merge-base":{kind:"safe"}, "check-ref-format":{kind:"safe",most:1},

    "status":{kind:"question",options:[outside]}, "diff":{kind:"question",options:[...plain,outside]}, "diff-index":{kind:"question",options:[...plain,outside]},
    "diff-tree":{kind:"question",options:plain}, "log":{kind:"question",options:[...plain,unsigned]}, "rev-list":{kind:"question"}, "ls-files":{kind:"question"},
    "fsck":{kind:"question"}, "patch-id":{kind:"question"}, "hash-object":{kind:"question"}, "merge-tree":{kind:"question"}, "write-tree":{kind:"question"},
    "ls-remote":{kind:"question"},

    "config --replace-all":{kind:"note"}, "config --unset-all":{kind:"note"}, "config --remove-section":{kind:"note"}, "branch --set-upstream-to":{kind:"note"},

    // Without the option Git follows a name that stands for another branch, and changes or deletes that one.
    "update-ref":{kind:"change",options:["--no-deref"]},
    "init":{kind:"change"}, "clone":{kind:"change"}, "fetch":{kind:"change"}, "push":{kind:"change"}, "remote set-head":{kind:"change"},
    "worktree add":{kind:"change"}, "worktree remove":{kind:"change"}, "worktree lock":{kind:"change"}, "worktree unlock":{kind:"change"},
    "checkout":{kind:"change"}, "switch":{kind:"change"}, "reset":{kind:"change"}, "branch":{kind:"change"}, "merge":{kind:"change"}, "rebase":{kind:"change"},
    "am":{kind:"change"}, "cherry-pick":{kind:"change"}, "revert":{kind:"change"}, "commit":{kind:"change"}, "stash":{kind:"change"}, "apply":{kind:"change"},
    "update-index":{kind:"change"},
} as const satisfies Record<string,Rule>;
type Commands = typeof commands;
type Command = keyof Commands;
type Name<C extends string> = C extends `${infer First} ${infer Second}` ? [First,Second] : [C];
type Rest<R> = R extends {most: 0} ? [] : R extends {most: 1} ? [] | [string] : string[];
type Call<C> = C extends Command ? readonly [...Name<C>,...Rest<Commands[C]>] : never;
/** The arguments of the commands of these kinds. */
export type Args<K extends Rule["kind"] = Rule["kind"]> = Call<{[C in Command]: Commands[C]["kind"] extends K ? C : never}[Command]>;
export function ruleOf(args: Args): Rule {
    const all: Record<string,Rule | undefined> = commands, both = all[args[0] + " " + args[1]], rule = both ?? all[args[0]];
    if (!rule || args.length - (both ? 2 : 1) > (rule.most ?? Infinity)) throw new Error("Not a known Git command: " + args[0]);
    return rule;
}
function given(args: Args): string[] {
    const {kind,options = []} = ruleOf(args), [name,...rest] = args;
    // The one format that starts a program, to check a signature.
    if (kind === "safe" && rest.some(arg => arg.includes("%(signature"))) throw new Error("Not a safe question: " + name);
    return [name,...options,...rest];
}

const own = process.platform !== "win32";
/** Kills the whole group: hooks and helpers of Git must not outlive it. */
function kill(pid: number | undefined, signal: NodeJS.Signals) {
    if (!pid) return;
    try { process.kill(own ? -pid : pid,signal); } catch { /* already gone */ }
}
/** Addresses may carry a login. */
export const redact = (value: string) => value.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi,"$1");

export interface Question {
    cwd: string;
    /** Goes on top of the cleaned environment. Undefined removes a variable. */
    env?: NodeJS.ProcessEnv;
    config?: string[];
    input?: string | Buffer;
    limit?: number;
    timeout?: number;
    signal?: AbortSignal;
    /** Takes the output instead of `out`. */
    onData?(chunk: Buffer): void;
}
export interface Answer {
    code: number | null;
    out: Buffer;
    /** The end of what Git said about a failure. */
    err: string;
    /** Git was stopped. After "size", `out` holds everything up to the limit. */
    stopped?: "time" | "size" | "cancelled";
}
/**
 * Runs Git and gives back its output. It takes no optional lock and contacts nobody, unless the caller names the
 * protocols. Rejects only if Git cannot be started.
 */
export function ask(args: Args, {cwd,env,config = [],input,limit = 4 * 1024 * 1024,timeout = 20000,signal,onData}: Question): Promise<Answer> {
    const base = ["--no-pager",...settings([...never,"core.untrackedCache=false","log.showSignature=false","gc.auto=0","maintenance.auto=false",...config])];
    return new Promise((ok,fail) => {
        // Its own session: ssh cannot reach the terminal of the server, and Ctrl+C there does not break a clone in half.
        const child = spawn("git",[...base,...given(args)],{cwd,shell:false,windowsHide:true,detached:own,stdio:["pipe","pipe","pipe"],
            env:environment({LC_ALL:"C",GIT_OPTIONAL_LOCKS:"0",GIT_ALLOW_PROTOCOL:"",GIT_NO_LAZY_FETCH:"1",...env})});
        const chunks: Buffer[] = [];
        let size = 0, err = "", stopped: Answer["stopped"];
        const stop = (reason: Answer["stopped"]) => { stopped ??= reason; kill(child.pid,"SIGKILL"); };
        const timer = setTimeout(() => stop("time"),timeout), cancel = () => stop("cancelled");
        signal?.addEventListener("abort",cancel,{once:true});
        if (signal?.aborted) cancel();
        const done = () => { clearTimeout(timer); signal?.removeEventListener("abort",cancel); };
        child.stdin.on("error",() => { /* Git may finish before it has read everything */ });
        child.stdin.end(input);
        child.stdout.on("data",(chunk: Buffer) => {
            if (stopped) return;
            const part = chunk.length > limit - size ? chunk.subarray(0,limit - size) : chunk;
            size += part.length;
            if (onData) onData(part); else chunks.push(part);
            if (part.length < chunk.length) stop("size");
        });
        child.stderr.setEncoding("utf8").on("data",(chunk: string) => { err = (err + chunk).slice(-8192); });
        child.once("error",error => { done(); fail(error); });
        child.once("close",code => { done(); ok({code,out:Buffer.concat(chunks),err:redact(err),...(stopped ? {stopped} : {})}); });
    });
}
export const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

export interface WriteOptions { input?: string | Buffer; env?: NodeJS.ProcessEnv; timeout?: number; config?: string[];
    /** Ends a command that prints nothing for this long. Only for commands that report progress. */
    idle?: number; signal?: AbortSignal;
    /** The folder that this change deletes. */
    removes?: string }
export interface Written { code: number | null; output: string; timedOut: boolean; cancelled: boolean }
/** Set while the lock of a repository is held. Git outlives this server, so a later one must be able to find it. */
export const recorder = new AsyncLocalStorage<{begin(cwd: string, pid: number, removes?: string): void; end(): void}>();
const outputLimit = 64 * 1024, diskLimit = 64 * 1024 * 1024;

/**
 * Runs a change with the user's own hooks, signing, helpers and settings. Its output goes to a file that already
 * has no name, so the change is not broken off when this server ends. Never throws for a failed change.
 */
export function change(cwd: string, args: Args, options: WriteOptions = {}): Promise<Written> {
    const {input,env = {},timeout = 15 * 60000,config = [],idle = Infinity,signal} = options, record = recorder.getStore();
    const file = join(tmpdir(),"ccc-git-" + randomUUID()), output = openSync(file,"wx+",0o600);
    if (own) rmSync(file);
    const release = () => { closeSync(output); if (!own) rmSync(file,{force:true}); };
    return new Promise((ok,fail) => {
        const stdio: StdioOptions = ["pipe",output,output];
        // Automatic cleanup would drop registrations of working copies that only containers can see.
        // Global options and configuration given here reach the hooks too, so there are as few as possible.
        const child = spawn("git",["--no-pager",...settings(["gc.worktreePruneExpire=never",...never,...config]),...given(args)],
            {cwd,shell:false,windowsHide:true,detached:own,stdio,env:environment(env)});
        if (child.pid) record?.begin(cwd,child.pid,options.removes);
        let timedOut = false, cancelled = false, size = 0, last = performance.now();
        const stop = () => { kill(child.pid,"SIGTERM"); setTimeout(() => kill(child.pid,"SIGKILL"),3000).unref(); };
        const end = () => { timedOut = true; stop(); }, cancel = () => { cancelled = true; stop(); };
        const timer = setTimeout(end,timeout), watch = setInterval(() => {
            const now = fstatSync(output).size;
            if (now !== size) { size = now; last = performance.now(); }
            if (size > diskLimit || performance.now() - last > idle) end();
        },Math.min(2000,idle));
        if (signal?.aborted) cancel(); else signal?.addEventListener("abort",cancel,{once:true});
        const done = () => { clearTimeout(timer); clearInterval(watch); signal?.removeEventListener("abort",cancel); record?.end(); };
        child.stdin!.on("error",() => { /* a hook may refuse before the input was read */ });
        child.stdin!.end(input);
        child.once("error",error => { done(); release(); fail(error); });
        child.once("exit",code => {
            done();
            const {size} = fstatSync(output), buffer = Buffer.alloc(Math.min(size,outputLimit));
            readSync(output,buffer,0,buffer.length,Math.max(0,size - buffer.length));
            release();
            // Of a progress line only its last state is worth reading.
            ok({code,timedOut,cancelled,output:redact(buffer.toString("utf8")).replace(/[^\n]*\r(?!\n)/g,"").trim()});
        });
    });
}
