import { execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import { inspectDeviceRuntimeProcessIdentityAsync } from "@ccc/device-lab/device-lab-process-identity.js";
import { cccHome } from "../../home-layout.js";
import { ServerError } from "../../server/adapters/errors.js";
import { requireHelper } from "../../system/adapters/helpers.js";
import { terminalEnvironment } from "../../terminal/adapters/shell.js";
import type { LeftContainer } from "../../repository/domain/index.js";
import type { Files, FolderChange, Job, Observation, Operation } from "../domain/environment.js";

const run = promisify(execFile);
/** How to start the process. Tests that run from TypeScript sources add a loader. */
export interface WorkerLauncher { command: string; args: string[] }
const defaultLauncher = (): WorkerLauncher => ({command:process.execPath,args:[fileURLToPath(new URL("../composition/environment-process.js",import.meta.url))]});

const count = z.int().nonnegative();
const observation: z.ZodType<Observation> = z.object({state:z.enum(["none","stopped","running","unavailable","unverified"]),reason:z.string().optional(),
    id:z.string().regex(/^[a-f0-9]{64}$/).optional(),empty:z.literal(true).optional(),outdated:z.boolean().optional(),socket:z.boolean().optional(),kept:z.boolean().optional(),
    claims:z.array(z.object({key:z.string(),pid:z.int().optional(),tool:z.string().optional(),session:z.string().optional()}))});
const files: z.ZodType<Files | null> = z.object({total:count,moved:z.boolean(),groups:z.array(z.object({path:z.string(),count}))}).nullable();

const left: z.ZodType<LeftContainer[]> = z.array(z.object({name:z.string(),why:z.enum(["used","runs","work","unverified","failed","unknown"])}));

/** The container code of CCC waits synchronously, so it never runs inside the server. */
export function worker(launcher = defaultLauncher()) {
    const options = () => ({cwd:cccHome(),env:terminalEnvironment(cccHome()),windowsHide:true});
    async function read<T>(schema: z.ZodType<T>, args: string[], timeout = 90000) {
        await requireHelper("environment");
        const {stdout} = await run(launcher.command,[...launcher.args,...args],{...options(),timeout,killSignal:"SIGKILL",maxBuffer:4 * 1024 * 1024});
        return schema.parse(JSON.parse(stdout));
    }
    const detached = (args: string[], failed: (error: Error) => void) => {
        const child = spawn(launcher.command,[...launcher.args,...args],{...options(),detached:true,stdio:"ignore",windowsHide:true});
        child.once("error",failed);
        child.unref();
    };
    return {
        observe: (root: string, profile: string, left = false) => read(observation,["observe",root,profile,...(left ? ["left"] : [])]),
        files: async (container: string) => await read(files,["files",container]) ?? undefined,
        /** Answers the containers that stay. Moving work out of one takes up to ten minutes. */
        discard: (root: string, names: string[]) => read(left,["discard",root,JSON.stringify(names)],12 * 60000),
        /** How many containers it was changed in. Throws with the reason if one did not take it. */
        async folder(change: FolderChange) {
            const {changed,problem,inUse} = await read(z.object({changed:count.optional(),problem:z.string().optional(),inUse:z.literal(true).optional()}),["folder",JSON.stringify(change)]);
            if (problem !== undefined) throw new ServerError(inUse ? "folder-in-use" : "folder-not-attached",problem);
            return changed;
        },
        launch: (job: Job, failed: (error: Error) => void) => detached(["run",JSON.stringify(job)],failed),
        /** `started` tells the process of the shell from a later one with the same number. */
        shell: (root: string, profile: string, pid: number, started: string | null, failed: (error: Error) => void) => detached(["shell",root,profile,String(pid),started ?? ""],failed),
        async ended(process: NonNullable<Operation["process"]>) {
            const {status} = await inspectDeviceRuntimeProcessIdentityAsync(process,process.pid);
            return status === "exited" || status === "mismatch";
        },
    };
}
