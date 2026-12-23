import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { lessMemory, nodeProgram } from "./installation.js";

/** Exit code of a server that wants its successor started. */
export const replaceCode = 75;

/** Ends this server and has its successor started. Resolves with the exit code of this process.
 *  `parent` was told to start the next one. If it is gone, this process takes its place. */
export async function replaceServer(own: {stop(): Promise<void>; stopped(): boolean}, script: string, parent?: number, loader?: string[]): Promise<number> {
    await own.stop();
    // Ctrl+C or a stop from the page may arrive after the restart was accepted.
    if (own.stopped()) return 0;
    return process.ppid === parent ? replaceCode : superviseServers(script,loader);
}

/** The first server stays as a small parent of its successors. The terminal, login service or
 *  script that started it keeps one process to watch and to stop. Resolves with the last exit code. */
export async function superviseServers(script: string, loader: string[] = []): Promise<number> {
    let child: ReturnType<typeof spawn> | undefined, stopping = false;
    const pass = () => { stopping = true; child?.kill("SIGTERM"); };
    // Ctrl+C and a closed terminal usually reach the child directly: it is in the same process group.
    const wait = () => { stopping = true; setTimeout(pass,2000).unref(); };
    process.on("SIGINT",wait).on("SIGHUP",wait).on("SIGTERM",pass);
    for (;;) {
        const code = await new Promise<number>(done => {
            child = spawn(nodeProgram(),[lessMemory,...loader,script,"serve",String(process.pid)],{cwd:homedir(),stdio:"inherit",windowsHide:true});
            child.once("error",error => { console.error("The CCC server could not be started: " + error.message); done(1); });
            child.once("exit",code => done(code ?? 1));
        });
        if (code !== replaceCode || stopping) return code === replaceCode ? 0 : code;
    }
}
