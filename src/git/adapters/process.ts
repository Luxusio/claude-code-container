import { spawn, type ChildProcess, type StdioOptions } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync, rm, rmSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { hostProgram } from "@ccc/device-lab/program-search.js";
import { hasCopiesAway, insteadOfGit } from "../../process/adapters/git-places.js";
import { endTree } from "../../process-tree.js";
import { awayText, namedFrom } from "./files.js";
import type { Closed } from "./links.js";

/**
 * The only place that starts Git for the Git panel, the working copies, extensions and integrations. The callers add
 * their options and turn a failure into their own kind of error.
 */

// Variables that would point Git at another repository, index or configuration, or name a program.
const inherited = new RegExp("^(GIT_(DIR|WORK_TREE|IMPLICIT_WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|PREFIX"
    + "|CONFIG|CONFIG_PARAMETERS|CONFIG_COUNT|CONFIG_KEY_\\d+|CONFIG_VALUE_\\d+|GRAFT_FILE|SHALLOW_FILE|NO_REPLACE_OBJECTS|REPLACE_REF_BASE|ATTR_SOURCE"
    + "|(LITERAL|GLOB|NOGLOB|ICASE)_PATHSPECS|EXTERNAL_DIFF|TEMPLATE_DIR|REFLOG_ACTION|ASKPASS|TRACE.*)|SSH_ASKPASS)$","i");
const addresses = "file:git:http:https:ssh";
/**
 * `ext::<command>` is a command in the place of an address. For any other name that Git does not know, such as `zz::x`, it runs
 * `git remote-zz`, and that can be an alias in the settings of the repository. So only the ways of Git itself count, or those that
 * the user has listed. This variable goes before every setting, so `neverStarted` alone refuses nothing.
 */
export function withoutCommandAddresses(env: NodeJS.ProcessEnv) {
    env.GIT_ALLOW_PROTOCOL = (env.GIT_ALLOW_PROTOCOL ?? addresses).split(":").filter(name => name !== "ext").join(":");
    return env;
}
/** These variables for a Git that starts in `cwd`. */
const startedIn = (cwd: string, all: NodeJS.ProcessEnv) => all.GIT_DIR ? {...all,GIT_DIR:namedFrom(cwd,all.GIT_DIR)} : all;
function environment(extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const env = {...process.env};
    for (const name of Object.keys(env)) if (inherited.test(name)) delete env[name];
    // Without a terminal, askpass program or editor nothing can wait for an answer that nobody sees.
    const all: NodeJS.ProcessEnv = {...env,GIT_TERMINAL_PROMPT:"0",SSH_ASKPASS_REQUIRE:"never",GIT_EDITOR:"true",GIT_SEQUENCE_EDITOR:"true",GIT_PAGER:"cat",...extra};
    return withoutCommandAddresses({...all,GIT_ALLOW_PROTOCOL:all.GIT_ALLOW_PROTOCOL ?? env.GIT_ALLOW_PROTOCOL});
}
/** Neither a question nor a change needs these, so the program that a repository names there never runs. Also for worktree.ts. */
export const neverStarted = ["core.fsmonitor=false","protocol.ext.allow=never"];
/** With the user's submodule.recurse Git would also reset the files inside of submodules, which no preview shows. */
export const withoutSubmodules = "submodule.recurse=false";
/** CCC writes and reads messages in UTF-8, whatever the settings say for a terminal. */
const encoding = ["i18n.commitEncoding=UTF-8","i18n.logOutputEncoding=UTF-8"];
const never = [...neverStarted,...encoding,...(process.platform === "win32" ? ["core.longpaths=true"] : [])];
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
    /**
     * For a safe command: every argument that may follow. A `*` at the end stands for any text, and alone for a name, which never
     * starts with a dash. Whatever is not here is refused, because a new option or field may start a program.
     */
    known?: readonly string[];
    /** Only one argument may follow, because a second one would make it a change. */
    single?: true;
    /** Always given, before those of the caller, so that a caller can still ask for something else by name. */
    options?: readonly string[];
}
/** Every command of Git that CCC uses. Another one does not compile until somebody has decided here what it may see.
 *  Where the first argument decides what a command does, it belongs to the name. */
export const commands = {
    "config --get":{kind:"safe",real:true,known:["--file","--no-includes","--type=bool","*"]},
    "config --get-regexp":{kind:"safe",real:true,known:["*"]},
    "config --list":{kind:"safe",real:true,known:["--file","--no-includes","--show-scope","--null","-z","*"]},
    "remote":{kind:"safe",known:[]}, "remote get-url":{kind:"safe",known:["--push","--all","*"]},
    "worktree list":{kind:"safe",real:true,known:["--porcelain","-z"]}, "symbolic-ref --quiet":{kind:"safe",real:true,known:["*"],single:true},
    "rev-parse":{kind:"safe",real:true,known:["--verify","--quiet","--symbolic-full-name","--path-format=absolute","--git-dir","--git-common-dir",
        "--absolute-git-dir","--git-path","--show-toplevel","--end-of-options","*"]},
    // A field such as %(signature) starts a program, also as an order. So each format is here as a whole.
    "for-each-ref":{kind:"safe",real:true,known:["--count=1","--count=100","--sort=-committerdate","--contains=*","refs/*","--format=x","--format=%(refname)",
        "--format=%(refname) %(objectname)","--format=%(refname) %(symref)",
        "--format=%(objecttype) %(objectname) %(*objecttype) %(*objectname)",
        "--format=%(refname)%00%(objectname)%00%(*objectname)%00","--format=%(refname)%00%(upstream:track,nobracket)%00",
        "--format=%(refname)%09%(objectname)%09%(upstream)%09%(worktreepath)",
        "--format=%(refname)%09%(objectname)%09%(*objectname)%09%(objecttype)%09%(*objecttype)",
        "--format=%(refname)%00%(objectname)%00%(*objectname)%00%(HEAD)%00%(upstream)%00%(worktreepath)%00%(committerdate:unix)%00%(contents:subject)%00%(symref)%00"]},
    "var":{kind:"safe",real:true,known:["GIT_AUTHOR_IDENT"]}, "cat-file -e":{kind:"safe",known:["*"]}, "cat-file blob":{kind:"safe",known:["*"]},
    "cat-file --batch":{kind:"safe",known:[]}, "ls-files --stage":{kind:"safe",known:["-z"]}, "merge-base":{kind:"safe",known:["--is-ancestor","--fork-point","*"]},
    "ls-tree":{kind:"safe",known:["-r","-z","-l","--full-tree","--name-only","--format=%(objectmode) %(objectname) %(path)","*"]},
    "check-ref-format":{kind:"safe",known:["*"]}, "check-attr":{kind:"safe",known:["-z","--stdin","conflict-marker-size"]},

    "status":{kind:"question",options:[outside]}, "diff":{kind:"question",options:[...plain,outside]}, "diff-index":{kind:"question",options:[...plain,outside]},
    "diff-tree":{kind:"question",options:plain}, "log":{kind:"question",options:[...plain,unsigned]}, "rev-list":{kind:"question"}, "ls-files":{kind:"question"},
    "fsck":{kind:"question"}, "patch-id":{kind:"question"}, "hash-object":{kind:"question"}, "merge-tree":{kind:"question"}, "cat-file --filters":{kind:"question"}, "write-tree":{kind:"question"},
    "ls-remote":{kind:"question"},

    "config --replace-all":{kind:"note"}, "config --global":{kind:"note"}, "config --unset-all":{kind:"note"}, "config --rename-section":{kind:"note"}, "config --remove-section":{kind:"note"}, "branch --set-upstream-to":{kind:"note"},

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
type Text<K> = K extends `${infer Start}*` ? `${Start}${string}` : K;
type Rest<R> = R extends {known: readonly (infer K)[]} ? R extends {single: true} ? [] | [Text<K>] : Text<K>[] : string[];
type Call<C> = C extends Command ? readonly [...Name<C>,...Rest<Commands[C]>] : never;
/** The arguments of the commands of these kinds. */
export type Args<K extends Rule["kind"] = Rule["kind"]> = Call<{[C in Command]: Commands[C]["kind"] extends K ? C : never}[Command]>;
/** They make a new repository, in which nobody could have put anything yet. */
export type New = Call<"init" | "clone">;
const fits = (arg: string, known: string) => known === "*" ? !arg.startsWith("-") : known.endsWith("*") ? arg.startsWith(known.slice(0,-1)) : arg === known;
export function ruleOf(args: Args): Rule {
    const all: Record<string,Rule | undefined> = commands, both = all[args[0] + " " + args[1]], rule = both ?? all[args[0]];
    if (!rule) throw new Error("Not a known Git command: " + args[0]);
    const {known,single} = rule, rest = args.slice(both ? 2 : 1);
    const strange = known && rest.find(arg => !known.some(one => fits(arg,one)));
    if (strange !== undefined || (single && rest.length > 1)) throw new Error("Not a known use of git " + args[0] + ": " + (strange ?? rest[1]));
    return rule;
}
function given(args: Args): string[] {
    const {options = []} = ruleOf(args), [name,...rest] = args;
    return [name,...options,...rest];
}

const own = process.platform !== "win32";
/** Windows gives the number of a program that has ended to another one, which must not be ended in its place. */
const endAll = (child: ChildProcess, signal: NodeJS.Signals) => own || (child.exitCode === null && child.signalCode === null) ? endTree(child.pid,signal) : Promise.resolve();
/** Addresses may carry a login. Git for Windows repeats one of a file without `file:`. */
export const redact = (value: string) => value.replace(/(\/\/)[^\s/@]*@/g,"$1");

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
/** Work that blocked this process can let the time run out although Git has long finished. Then its end is heard first. */
const afterTime = (time: number, late: () => void) => {
    let timer = setTimeout(() => { timer = setTimeout(late,250); },time);
    return () => clearTimeout(timer);
};
/**
 * Runs Git and gives back its output. It takes no optional lock and contacts nobody, unless the caller names the
 * protocols. Rejects only if Git cannot be started.
 */
export function ask(args: Args, {cwd,env,config = [],input,limit = 4 * 1024 * 1024,timeout = 20000,signal,onData}: Question): Promise<Answer> {
    const base = ["--no-pager",...settings([...never,"core.untrackedCache=false","log.showSignature=false","core.hooksPath=" + devNull,"gc.auto=0","maintenance.auto=false",...config])];
    const all = environment({LC_ALL:"C",GIT_OPTIONAL_LOCKS:"0",GIT_ALLOW_PROTOCOL:"",GIT_NO_LAZY_FETCH:"1",...env}), instead = insteadOfGit(cwd,all,args);
    if (instead) return Promise.resolve(instead.list === undefined ? {code:128,out:Buffer.alloc(0),err:awayText(instead.away)} : {code:0,out:Buffer.from(instead.list),err:""});
    return new Promise((ok,fail) => {
        // Its own session: ssh cannot reach the terminal of the server, and Ctrl+C there does not break a clone in half.
        const child = spawn(hostProgram("git"),[...base,...given(args)],{cwd,shell:false,windowsHide:true,detached:own,stdio:["pipe","pipe","pipe"],env:startedIn(cwd,all)});
        const chunks: Buffer[] = [];
        let size = 0, err = "", stopped: Answer["stopped"];
        const stop = (reason: Answer["stopped"]) => {
            if (stopped) return;
            stopped = reason;
            // A program that got away from that may keep the output open. Nobody waits for it.
            void endAll(child,"SIGKILL").then(() => setTimeout(() => { child.stdout?.destroy(); child.stderr?.destroy(); },2000).unref());
        };
        const finished = afterTime(timeout,() => stop("time")), cancel = () => stop("cancelled");
        signal?.addEventListener("abort",cancel,{once:true});
        if (signal?.aborted) cancel();
        const done = () => { finished(); signal?.removeEventListener("abort",cancel); };
        child.once("error",error => { done(); fail(error); });
        // Without a free file descriptor there are no streams, only the "error" event.
        const {stdin,stdout,stderr} = child as ChildProcess;
        stdin?.on("error",() => { /* Git may finish before it has read everything */ });
        stdin?.end(input);
        stdout?.on("data",(chunk: Buffer) => {
            if (stopped) return;
            const part = chunk.length > limit - size ? chunk.subarray(0,limit - size) : chunk;
            size += part.length;
            if (onData) onData(part); else chunks.push(part);
            if (part.length < chunk.length) stop("size");
        });
        stderr?.setEncoding("utf8").on("data",(chunk: string) => { err = (err + chunk).slice(-8192); });
        child.once("close",code => { done(); ok({code,out:Buffer.concat(chunks),err:redact(err),...(stopped ? {stopped} : {})}); });
    });
}
export const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

export interface WriteOptions { input?: string | Buffer; env?: NodeJS.ProcessEnv; timeout?: number; config?: string[];
    /** Ends a command that prints nothing for this long, however long it works otherwise. Only for commands that report progress. */
    idle?: number; signal?: AbortSignal;
    /** The folder that this change deletes. */
    removes?: string;
    /** Hears the number of the process, which can outlive this server. */
    started?(pid: number): void;
    /** Hears about every two seconds what Git and its hooks have printed since. */
    heard?(words: string): void;
    /** Also gives back what Git itself printed. Hooks and everything they start only reach the other stream. */
    answer?: true }
export interface Written { code: number | null; output: string; timedOut: boolean; cancelled: boolean;
    /** The beginning of it, if it was asked for. */
    answer?: string;
    /** The file with which another Git kept this one out. One that was killed never takes it away. */
    lock?: string }
/** Set while the lock of a repository is held. Git outlives this server, so a later one must be able to find it. */
export const recorder = new AsyncLocalStorage<{begin(cwd: string, pid: number, removes?: string): void; end(): void}>();
const outputLimit = 64 * 1024, diskLimit = 64 * 1024 * 1024;

/** A file for output that already has no name. */
function sink() {
    const path = join(tmpdir(),"ccc-git-" + randomUUID()), file = openSync(path,"wx+",0o600);
    if (own) rmSync(path);
    const size = () => fstatSync(file).size;
    let known = 0;
    return {file,size,
        /** What was added since the last question. */
        news() {
            const buffer = Buffer.alloc(Math.min(size() - known,outputLimit)), read = readSync(file,buffer,0,buffer.length,known);
            known += read;
            return buffer.toString("latin1",0,read);
        },
        read(start: number) {
            const buffer = Buffer.alloc(Math.min(size() - start,outputLimit));
            readSync(file,buffer,0,buffer.length,start);
            return buffer.toString("utf8");
        },
        close() {
            closeSync(file);
            // A virus scanner may still have it open. The change is over all the same.
            if (!own) rm(path,{force:true,maxRetries:5,retryDelay:200},() => { /* then it stays in the temporary folder */ });
        }};
}

/**
 * Runs a change with the user's own hooks, signing, helpers and settings. Its output goes to a file that already
 * has no name, so the change is not broken off when this server ends. Never throws for a failed change.
 * `closed`: in an existing repository somebody has just looked for links through which Git would write elsewhere.
 */
export function change(cwd: string, args: New, options?: WriteOptions): Promise<Written>;
export function change(cwd: string, args: Args, options: WriteOptions & {closed: Closed}): Promise<Written>;
export function change(cwd: string, args: Args, options: WriteOptions = {}): Promise<Written> {
    const {input,env = {},idle = Infinity,timeout = idle === Infinity ? 15 * 60000 : 24 * 3600000,config = [],signal} = options, record = recorder.getStore();
    const all = environment(env), away = insteadOfGit(cwd,all,args)?.away;
    if (away) return Promise.resolve({code:128,output:awayText(away),timedOut:false,cancelled:false});
    const output = sink(), answer = options.answer ? sink() : undefined;
    const release = () => { output.close(); answer?.close(); };
    return new Promise((ok,fail) => {
        const stdio: StdioOptions = ["pipe",(answer ?? output).file,output.file];
        // Automatic cleanup would drop registrations of working copies that only containers can see.
        // Global options and configuration given here reach the hooks too, so there are as few as possible.
        // It would also open every copy, so there is none if one lies on another computer.
        const cleanup = ["gc.worktreePruneExpire=never",...(hasCopiesAway(cwd,all) ? ["gc.auto=0","maintenance.auto=false"] : [])];
        const child = spawn(hostProgram("git"),["--no-pager",...settings([...cleanup,...never,...config]),...given(args)],
            {cwd,shell:false,windowsHide:true,detached:own,stdio,env:startedIn(cwd,all)});
        if (child.pid) { record?.begin(cwd,child.pid,options.removes); options.started?.(child.pid); }
        let timedOut = false, cancelled = false, size = 0, last = performance.now(), stopping: Promise<void> | undefined;
        // Windows knows only one way to end a program.
        const stop = () => {
            if (stopping) return;
            stopping = endAll(child,"SIGTERM");
            if (own) setTimeout(() => void endAll(child,"SIGKILL"),3000).unref();
        };
        const end = () => { timedOut = true; stop(); }, cancel = () => { cancelled = true; stop(); };
        const finished = afterTime(timeout,end), watch = setInterval(() => {
            const now = output.size() + (answer?.size() ?? 0);
            if (now !== size) { size = now; last = performance.now(); }
            for (const sink of options.heard ? [answer,output] : []) {
                const words = sink?.news();
                if (words) options.heard?.(words);
            }
            if (size > diskLimit || performance.now() - last > idle) end();
        },Math.min(2000,idle));
        if (signal?.aborted) cancel(); else signal?.addEventListener("abort",cancel,{once:true});
        const done = () => { finished(); clearInterval(watch); signal?.removeEventListener("abort",cancel); record?.end(); };
        child.once("error",error => { done(); release(); fail(error); });
        // As above.
        child.stdin?.on("error",() => { /* a hook may refuse before the input was read */ });
        child.stdin?.end(input);
        child.once("exit",async code => {
            finished();
            // Until everything of it has ended, nobody else may change the repository.
            await stopping;
            done();
            const said = answer?.read(0), printed = output.read(Math.max(0,output.size() - outputLimit)) + (said ?? "");
            release();
            // Many tools of a hook write colors into a file as well, on Windows most of them. Of a progress line only its last state is worth reading.
            ok({code,timedOut,cancelled,output:redact(stripVTControlCharacters(printed)).replace(/(?<![^\n])[^\n]*\r(?!\n)/g,"").trim(),...(said === undefined ? {} : {answer:said})});
        });
    });
}
