import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import { inspectDeviceRuntimeProcessIdentityAsync } from "@ccc/device-lab/device-lab-process-identity.js";
import { cccHome } from "../../home-layout.js";
import { terminalEnvironment } from "../../terminal/adapters/shell.js";
import type { Files, Job, Observation, Operation } from "../domain/environment.js";

const run = promisify(execFile);
/** How to start the process. Tests that run from TypeScript sources add a loader. */
export interface WorkerLauncher { command: string; args: string[] }
const defaultLauncher = (): WorkerLauncher => ({command:process.execPath,args:[fileURLToPath(new URL("../composition/environment-process.js",import.meta.url))]});

const count = z.int().nonnegative();
const observation: z.ZodType<Observation> = z.object({state:z.enum(["none","stopped","running","unavailable","unverified"]),reason:z.string().optional(),
    id:z.string().regex(/^[a-f0-9]{64}$/).optional(),outdated:z.boolean().optional(),socket:z.boolean().optional(),kept:z.boolean().optional(),
    claims:z.array(z.object({key:z.string(),pid:z.int().optional(),tool:z.string().optional(),session:z.string().optional()}))});
const files: z.ZodType<Files | null> = z.object({total:count,groups:z.array(z.object({path:z.string(),count}))}).nullable();

/** The container code of CCC waits synchronously, so it never runs inside the server. */
export function worker(launcher = defaultLauncher()) {
    const options = () => ({cwd:cccHome(),env:terminalEnvironment(cccHome()),windowsHide:true});
    async function read<T>(schema: z.ZodType<T>, args: string[]) {
        const {stdout} = await run(launcher.command,[...launcher.args,...args],{...options(),timeout:90000,killSignal:"SIGKILL",maxBuffer:4 * 1024 * 1024});
        return schema.parse(JSON.parse(stdout));
    }
    return {
        observe: (root: string, profile: string) => read(observation,["observe",root,profile]),
        files: async (container: string) => await read(files,["files",container]) ?? undefined,
        launch(job: Job, failed: (error: Error) => void) {
            const child = spawn(launcher.command,[...launcher.args,"run",JSON.stringify(job)],{...options(),detached:true,stdio:"ignore"});
            child.once("error",failed);
            child.unref();
        },
        async ended(process: NonNullable<Operation["process"]>) {
            const {status} = await inspectDeviceRuntimeProcessIdentityAsync(process,process.pid);
            return status === "exited" || status === "mismatch";
        },
    };
}

/** Only looks. The file is never trusted, installed from or executed here. */
export const miseFile = (root: string) => ["mise.toml",".mise.toml","mise/config.toml",".config/mise.toml",".config/mise/config.toml",".tool-versions"]
    .find(name => existsSync(join(root,name)));
