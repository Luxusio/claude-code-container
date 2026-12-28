import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { probeDeviceRuntimeProcessLiveness, readStableProcessStartAsync } from "@ccc/device-lab/device-lab-process-identity.js";
import { lessMemory, nodeProgram } from "./installation.js";

/** Exit code of a server that wants its successor started. */
export const replaceCode = 75;

/** Tells whether the process that started this one still lives. Call it early: Windows goes on naming a parent that is gone, and later another
 *  process can have its number. */
export function parentWatch(parent: number | undefined, windows = process.platform === "win32", startOf = readStableProcessStartAsync, exists = probeDeviceRuntimeProcessLiveness) {
    if (parent === undefined || !windows) return () => Promise.resolve(process.ppid === parent);
    const ask = () => startOf(parent).catch(() => null), first = ask();
    return async () => {
        if (process.ppid !== parent || exists(parent) === "exited") return false;
        const [before,now] = await Promise.all([first,ask()]);
        // If Windows did not say when it started, its number has to do.
        return before === now || before === null || now === null;
    };
}
interface Replaced {
    stop(): Promise<void>;
    stopped(): boolean;
    /** This process only watches its successor from now on, so it must no longer end by itself. */
    watching?(): void;
}
/** Ends this server and has its successor started. Resolves with the exit code of this process.
 *  `parent` was told to start the next one. If it is gone, this process takes its place. */
export async function replaceServer(own: Replaced, script: string | (() => string), parent?: number, loader?: string[], hasParent = parentWatch(parent)): Promise<number> {
    await own.stop();
    // Ctrl+C or a stop from the page may arrive after the restart was accepted.
    if (own.stopped()) return 0;
    const watched = await hasParent();
    if (own.stopped()) return 0;
    if (watched) return replaceCode;
    own.watching?.();
    return superviseServers(script,loader);
}

/** `script`: asked anew for every successor, since each update can bring another one.
 *  The first server stays as a small parent of its successors. The terminal, login service or
 *  script that started it keeps one process to watch and to stop. Resolves with the last exit code. */
export async function superviseServers(script: string | (() => string), loader: string[] = []): Promise<number> {
    let child: ReturnType<typeof spawn> | undefined, stopping = false;
    const pass = () => { stopping = true; child?.kill("SIGTERM"); };
    // Ctrl+C and a closed terminal usually reach the child directly: it is in the same process group.
    const wait = () => { stopping = true; setTimeout(pass,2000).unref(); };
    process.on("SIGINT",wait).on("SIGHUP",wait).on("SIGTERM",pass);
    for (;;) {
        const code = await new Promise<number>(done => {
            child = spawn(nodeProgram(),[lessMemory,...loader,typeof script === "string" ? script : script(),"serve",String(process.pid)],{cwd:homedir(),stdio:"inherit",windowsHide:true});
            child.once("error",error => { console.error("The CCC server could not be started: " + error.message); done(1); });
            child.once("exit",code => done(code ?? 1));
        });
        if (code !== replaceCode || stopping) return code === replaceCode ? 0 : code;
    }
}
