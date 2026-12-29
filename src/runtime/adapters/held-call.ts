import { spawnSync, type SpawnSyncOptions, type SpawnSyncReturns } from "node:child_process";
import { ContainerEngineUnavailableError, type RuntimeName } from "../domain/container-runtime.js";

/** For a call that has no limit of its own. None of these loads or builds anything. */
const LIMIT_MS = 30_000;
/** A call with at most this limit goes on to its end after Ctrl+C, such as the start or the stop of a container. A longer one is given up. */
const SHORT_MS = 30_000;
/** An engine that works finishes most calls in this time after Ctrl+C. Then it stays known whether there is a container and whether it runs. */
const GRACE_MS = 8000;

/** When the user pressed Ctrl+C, if a call noticed it and the handler of this process has not run yet: it waits until the event loop turns. */
let stoppedAt: number | undefined;
/** The handler has run. What this process still calls ends it properly, so pressing once more cuts nothing off. */
let isEnding = false;
function noteStop(signal: string, at: number): void {
    if (isEnding || stoppedAt !== undefined) return;
    stoppedAt = at;
    process.prependOnceListener(signal as NodeJS.Signals, () => { stoppedAt = undefined; isEnding = true; });
}
/** The answer of a call that ended because of Ctrl+C. The engine may still be at it, unless `pid` is 0: then nothing was started. */
const givenUp = <T extends object>(result: T) => ({ ...result, error: Object.assign(new Error("Stopped with Ctrl+C."), { code: "ECANCELED" }) });

/** Waits for the engine client, which is in a session of its own. SIGTERM comes from the limit, the others from the terminal, and are told on the fourth channel.
 *  One of those that ends this program came before it was ready, and then there is no client yet. */
const holder = `
const {spawn} = require("node:child_process"), [,program,...args] = process.argv;
let client, isAsked = false;
const end = () => { client.kill("SIGKILL"); };
for (const signal of ["SIGINT","SIGHUP"]) process.on(signal,() => {
    if (isAsked) return;
    isAsked = true;
    setTimeout(end,${GRACE_MS});
    require("node:fs").writeSync(3,signal + " " + Date.now());
});
process.on("SIGTERM",end);
client = spawn(program,args,{stdio:"inherit",detached:true});
client.on("error",error => { console.error(error.message); process.exit(127); });
client.on("exit",code => { if (code !== null) process.exit(code); process.kill(process.pid,"SIGKILL"); });`;

/** Undefined if Ctrl+C came before the client was started. */
function held(executable: string, args: string[], options: SpawnSyncOptions) {
    const { stdio = "pipe" } = options, own = Array.isArray(stdio) ? [0, 1, 2].map(n => stdio[n] ?? "pipe") : [stdio, stdio, stdio];
    const result = spawnSync(process.execPath, ["--no-warnings", "-e", holder, executable, ...args], { ...options, stdio: [...own, "pipe"] as SpawnSyncOptions["stdio"], killSignal: "SIGTERM" });
    if (result.signal === "SIGINT" || result.signal === "SIGHUP") {
        noteStop(result.signal, Date.now());
        return undefined;
    }
    const [signal, at] = String(result.output?.[3] ?? "").split(" ");
    if (!signal) return result;
    noteStop(signal, Number(at));
    return result.signal === "SIGKILL" ? givenUp(result) : result;
}

/** Ctrl+C holds for every call until the handler of this process has run. All of them together get the time that one gets, so an engine that works still answers. */
function afterStop(executable: string, args: string[], options: SpawnSyncOptions, left: number) {
    if (left <= 0) {
        const none = options.encoding && options.encoding !== "buffer" ? "" : Buffer.alloc(0);
        return givenUp({ pid: 0, output: [null, none, none], stdout: none, stderr: none, status: null, signal: "SIGKILL" as const }) as SpawnSyncReturns<string | Buffer>;
    }
    const timeout = Math.min(left, options.timeout ?? left), shortly: SpawnSyncOptions & { detached: true } = { ...options, timeout, killSignal: "SIGKILL", detached: true };
    const result = spawnSync(executable, args, shortly);
    return (result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT" && timeout === left ? givenUp(result) : result;
}

/** Whether the user sees what the call does, such as a download. */
function showsProgress({ stdio }: SpawnSyncOptions): boolean {
    const output = Array.isArray(stdio) ? stdio[1] : stdio;
    return output === "inherit" || typeof output === "number";
}

/** Ctrl+C in the terminal ends a call that shows its progress. It does not reach any other while this process has something to end itself: a client
 *  of Docker that it cuts off can end as if it had succeeded, with nothing said, and leaves open whether there is a container and whether it runs.
 *  This process takes the signal right after the call, so no call may hold it for long, also if the engine hangs. */
export function callEngine(runtime: RuntimeName, executable: string, args: string[], options: SpawnSyncOptions): SpawnSyncReturns<string | Buffer> {
    if (stoppedAt === undefined && showsProgress(options)) return spawnSync(executable, args, options);
    const isLimited = options.timeout !== undefined;
    const silent: SpawnSyncOptions = isLimited ? options : { ...options, timeout: LIMIT_MS, killSignal: "SIGKILL" };
    // The types of Node do not know `detached` here, but Node does.
    const shortly: SpawnSyncOptions & { detached: true } = { ...silent, detached: true };
    const isApart = process.platform !== "win32" && process.listenerCount("SIGINT") > 0;
    const result = stoppedAt !== undefined ? afterStop(executable, args, silent, Math.min(GRACE_MS, stoppedAt + GRACE_MS - Date.now())) : !isApart ? spawnSync(executable, args, silent)
        : isLimited && silent.timeout! <= SHORT_MS ? spawnSync(executable, args, shortly)
            : held(executable, args, silent) ?? callEngine(runtime, executable, args, options);
    // Whoever set no limit takes any answer for one of the engine, such as "there is no container".
    if (!isLimited && (["ETIMEDOUT", "ECANCELED"].includes((result?.error as NodeJS.ErrnoException | undefined)?.code ?? "") || isApart && result?.signal)) {
        const name = runtime === "podman" ? "Podman" : "Docker";
        throw new ContainerEngineUnavailableError(`${name} does not answer. Your project files are safe. Check it with: ${runtime} ps. If that does not answer either, restart ${name}. Then run the same command again.`);
    }
    return result;
}
