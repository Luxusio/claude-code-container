import { spawn, type StdioOptions } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ServerError } from "../../server/adapters/errors.js";

export interface Result { code: number | null; out: Buffer; truncated: boolean; timedOut: boolean }
export interface ReadOptions { limit?: number; timeout?: number; input?: string | Buffer; env?: NodeJS.ProcessEnv; codes?: number[]; onData?: (chunk: Buffer) => void }

// Variables that would point Git at another repository, index or configuration of a calling Git process.
const local = ["GIT_ALTERNATE_OBJECT_DIRECTORIES","GIT_CONFIG","GIT_CONFIG_PARAMETERS","GIT_CONFIG_COUNT","GIT_OBJECT_DIRECTORY","GIT_DIR","GIT_WORK_TREE",
    "GIT_IMPLICIT_WORK_TREE","GIT_GRAFT_FILE","GIT_INDEX_FILE","GIT_NO_REPLACE_OBJECTS","GIT_REPLACE_REF_BASE","GIT_PREFIX","GIT_SHALLOW_FILE","GIT_COMMON_DIR",
    "GIT_NAMESPACE","GIT_LITERAL_PATHSPECS","GIT_GLOB_PATHSPECS","GIT_NOGLOB_PATHSPECS","GIT_ICASE_PATHSPECS","GIT_EXTERNAL_DIFF","GIT_ASKPASS","SSH_ASKPASS","GIT_TRACE"];
function environment(extra: NodeJS.ProcessEnv) {
    const env = {...process.env};
    for (const name of local) delete env[name];
    // Without a terminal, askpass program or editor nothing can wait for an answer that nobody sees.
    return {...env,GIT_TERMINAL_PROMPT:"0",SSH_ASKPASS_REQUIRE:"never",GIT_EDITOR:"true",GIT_SEQUENCE_EDITOR:"true",GIT_PAGER:"cat",...extra};
}
const reading = ["--no-optional-locks","--no-pager","--literal-pathspecs","-c","core.quotePath=false","-c","core.fsmonitor=false","-c","core.untrackedCache=false"];

/** Settings that reading a folder must go without. Passed by environment, because names of filters may contain "=". */
const disarmed = new Map<string,NodeJS.ProcessEnv>();
export function disarm(cwd: string, settings: [string,string][]) {
    if (!settings.length) return void disarmed.delete(cwd);
    disarmed.set(cwd,Object.assign({GIT_CONFIG_COUNT:String(settings.length)},...settings.map(([key,value],i) => ({["GIT_CONFIG_KEY_" + i]:key,["GIT_CONFIG_VALUE_" + i]:value}))) as NodeJS.ProcessEnv);
}

/** Kills the whole group: hooks and helpers of Git must not outlive it. */
function kill(pid: number | undefined, signal: NodeJS.Signals) {
    if (!pid) return;
    try { process.kill(process.platform === "win32" ? pid : -pid,signal); } catch { /* already gone */ }
}

/** A question. Writes nothing in the repository, contacts nobody, and has limited output and time. */
export function read(cwd: string, args: string[], options: ReadOptions = {}): Promise<Result> {
    const {limit = 4 * 1024 * 1024,timeout = 20000,input,env = {},codes = [0],onData} = options;
    return new Promise((ok,fail) => {
        const child = spawn("git",[...reading,...args],{cwd,shell:false,windowsHide:true,detached:process.platform !== "win32",stdio:["pipe","pipe","ignore"],
            env:environment({GIT_CEILING_DIRECTORIES:dirname(cwd),LC_ALL:"C",GIT_OPTIONAL_LOCKS:"0",GIT_ALLOW_PROTOCOL:"",GIT_NO_LAZY_FETCH:"1",...disarmed.get(cwd),...env})});
        const chunks: Buffer[] = [];
        let size = 0, truncated = false, timedOut = false;
        const timer = setTimeout(() => { timedOut = true; kill(child.pid,"SIGKILL"); },timeout);
        child.stdin!.on("error",() => { /* Git may finish before it has read everything */ });
        child.stdin!.end(input);
        child.stdout!.on("data",(chunk: Buffer) => {
            if (truncated) return;
            const part = chunk.length > limit - size ? chunk.subarray(0,limit - size) : chunk;
            size += part.length;
            if (onData) onData(part); else chunks.push(part);
            if (part.length < chunk.length) { truncated = true; kill(child.pid,"SIGKILL"); }
        });
        child.once("error",error => { clearTimeout(timer); fail((error as NodeJS.ErrnoException).code === "ENOENT" ? new ServerError("git-missing","Git을 설치한 뒤 CCC를 다시 시작하세요.") : error); });
        child.once("close",code => {
            clearTimeout(timer);
            if (timedOut) return fail(new ServerError("git-slow","Git 응답이 너무 늦습니다. 다시 시도하세요."));
            if (!truncated && !codes.includes(code ?? -1)) return fail(new ServerError("git-failed","Git이 저장소를 읽지 못했습니다."));
            ok({code,out:Buffer.concat(chunks),truncated,timedOut});
        });
    });
}
export const text = async (cwd: string, args: string[], options?: ReadOptions) => (await read(cwd,args,options)).out.toString("utf8");
/** Undefined if Git answers with exit code 1 or 128, for example because a name does not exist. */
export async function maybe(cwd: string, args: string[], options?: ReadOptions) {
    const {code,out} = await read(cwd,args,{...options,codes:[0,1,128]});
    return code === 0 ? out.toString("utf8").trimEnd() : undefined;
}

export interface WriteOptions { input?: string | Buffer; env?: NodeJS.ProcessEnv; timeout?: number; config?: string[];
    /** Ends a command that prints nothing for this long. Only for commands that report progress. */
    idle?: number; signal?: AbortSignal }
export interface Written { code: number | null; output: string; timedOut: boolean; cancelled: boolean }
/** Set while the lock of a repository is held. Git outlives this server, so a later one must be able to find it. */
export const recorder = new AsyncLocalStorage<{begin(cwd: string, pid: number): void; end(): void}>();
const outputLimit = 64 * 1024, diskLimit = 64 * 1024 * 1024;
/** Addresses may carry credentials. */
export const redact = (value: string) => value.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi,"$1");

/**
 * Runs a change with the user's own hooks, signing, helpers and settings. Its output goes to a file that already
 * has no name, so the change is not broken off when this server ends. Never throws for a failed change.
 */
export function write(cwd: string, args: string[], options: WriteOptions = {}): Promise<Written> {
    const {input,env = {},timeout = 15 * 60000,config = [],idle = Infinity,signal} = options, record = recorder.getStore();
    const file = join(tmpdir(),"ccc-git-" + randomUUID()), output = openSync(file,"wx+",0o600);
    const unnamed = process.platform !== "win32";
    if (unnamed) rmSync(file);
    const release = () => { closeSync(output); if (!unnamed) rmSync(file,{force:true}); };
    return new Promise((ok,fail) => {
        const stdio: StdioOptions = ["pipe",output,output];
        // Automatic cleanup would drop registrations of working copies that only containers can see.
        // Global options and configuration given here reach the hooks too, so there are as few as possible.
        const child = spawn("git",["--no-pager","-c","gc.worktreePruneExpire=never",...config.flatMap(c => ["-c",c]),...args],{cwd,shell:false,windowsHide:true,detached:unnamed,stdio,env:environment(env)});
        if (child.pid) record?.begin(cwd,child.pid);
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
