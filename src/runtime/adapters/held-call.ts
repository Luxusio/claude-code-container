import { spawnSync, type SpawnSyncOptions, type SpawnSyncReturns } from "node:child_process";
import { ContainerEngineUnavailableError, type RuntimeName } from "../domain/container-runtime.js";

/** For a call that has no limit of its own. None of these loads or builds anything. */
const LIMIT_MS = 30_000;
/** A call with at most this limit goes on to its end after Ctrl+C, such as the start or the stop of a container. A longer one is given up. */
const SHORT_MS = 30_000;
/** An engine that works finishes most calls in this time after Ctrl+C. Then it stays known whether there is a container and whether it runs. */
const GRACE_MS = 8000;

/** Waits for the engine client, which is in a session of its own. SIGTERM comes from the limit, the others from the terminal.
 *  One of those that ends this program came before it was ready, and then there is no client yet. */
const holder = `
const {spawn} = require("node:child_process"), [,program,...args] = process.argv;
let client, isAsked = false;
const end = () => { client.kill("SIGKILL"); };
for (const signal of ["SIGINT","SIGHUP"]) process.on(signal,() => { if (!isAsked) setTimeout(end,${GRACE_MS}); isAsked = true; });
client = spawn(program,args,{stdio:"inherit",detached:true});
process.on("SIGTERM",end);
client.on("error",error => { console.error(error.message); process.exit(127); });
client.on("exit",code => { if (code !== null) process.exit(code); process.kill(process.pid,"SIGKILL"); });`;

function held(executable: string, args: string[], options: SpawnSyncOptions) {
    for (;;) {
        const result = spawnSync(process.execPath, ["--no-warnings", "-e", holder, executable, ...args], { ...options, killSignal: "SIGTERM" });
        if (result.signal !== "SIGINT" && result.signal !== "SIGHUP") return result;
    }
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
    if (showsProgress(options)) return spawnSync(executable, args, options);
    const isLimited = options.timeout !== undefined;
    const silent: SpawnSyncOptions = isLimited ? options : { ...options, timeout: LIMIT_MS, killSignal: "SIGKILL" };
    // The types of Node do not know `detached` here, but Node does.
    const shortly: SpawnSyncOptions & { detached: true } = { ...silent, detached: true };
    const isApart = process.platform !== "win32" && process.listenerCount("SIGINT") > 0;
    const result = !isApart ? spawnSync(executable, args, silent)
        : isLimited && silent.timeout! <= SHORT_MS ? spawnSync(executable, args, shortly)
            : held(executable, args, silent);
    // Whoever set no limit takes any answer for one of the engine, such as "there is no container".
    if (!isLimited && ((result?.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT" || isApart && result?.signal)) {
        const name = runtime === "podman" ? "Podman" : "Docker";
        throw new ContainerEngineUnavailableError(`${name} does not answer. Your project files are safe. Check it with: ${runtime} ps. If that does not answer either, restart ${name}. Then run the same command again.`);
    }
    return result;
}
