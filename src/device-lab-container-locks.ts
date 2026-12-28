import { randomBytes } from "crypto";
import { readdirSync, readFileSync, renameSync, unlinkSync } from "fs";
import { hostname } from "os";
import { join } from "path";
import { spawnSync } from "child_process";
import { hostProgram } from "@ccc/device-lab/program-search.js";
import { getRuntimeInfo, runtimeSpawnSync } from "./container-runtime.js";

const LIST_TIMEOUT_MS = 10_000;

/** Whether a container of this name runs in an engine of this computer. An engine that does not answer leaves it unknown. */
export function containerRuns(name: string): boolean | "unknown" {
    const args = ["ps", "-q", "--filter", `name=^${name}`];
    const options = { encoding: "utf-8", timeout: LIST_TIMEOUT_MS, killSignal: "SIGKILL" } as const;
    try {
        const selected = getRuntimeInfo().runtime;
        const answers = [runtimeSpawnSync(args, options)];
        // It may have been started while the other engine was chosen.
        for (const other of ["docker", "podman"]) {
            if (other === selected) continue;
            const answer = spawnSync(hostProgram(other) || other, args, options);
            const missing = (answer.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
            if (!missing) answers.push(answer);
        }
        if (answers.some(answer => answer.status === 0 && String(answer.stdout).trim())) return true;
        return answers.every(answer => answer.status === 0 && !answer.error) ? false : "unknown";
    } catch { return "unknown"; }
}

function lockOwner(file: string): { token: string; host: string } | null {
    try {
        const lock = JSON.parse(readFileSync(file, "utf8")) as { token?: unknown; host?: unknown } | null;
        return typeof lock?.token === "string" && typeof lock.host === "string" ? { token: lock.token, host: lock.host } : null;
    } catch { return null; }
}

function locksBelow(ownerDirectory: string): string[] {
    const files = (folder: string) => { try { return readdirSync(folder); } catch { return []; } };
    return files(ownerDirectory).flatMap(kind => [
        join(ownerDirectory, kind, "devices.mutation.lock"),
        ...files(join(ownerDirectory, kind, "operations")).filter(name => name.endsWith(".lock")).map(name => join(ownerDirectory, kind, "operations", name)),
    ]);
}

/** A program inside a container cannot be looked at from here, so the lock it held when its container was ended would stay for
 *  ever. Every program of a container ends with it: such a lock is taken away once no engine runs that container any more. */
export function releaseLocksOfEndedContainers(ownerDirectory: string, runs: (name: string) => boolean | "unknown" = containerRuns): string[] {
    const known = new Map<string, boolean | "unknown">();
    return locksBelow(ownerDirectory).filter(file => {
        const lock = lockOwner(file);
        // The host name of a container is its name. Locks of other computers stay.
        if (!lock || lock.host === hostname() || !/^ccc-[a-z0-9._-]+$/i.test(lock.host)) return false;
        if (!known.has(lock.host)) known.set(lock.host, runs(lock.host));
        if (known.get(lock.host) !== false) return false;
        // Under this name whoever takes the lock next still respects a claim that was moved by mistake.
        const moved = `${file}.${randomBytes(8).toString("hex")}.stale`;
        try {
            renameSync(file, moved);
            if (lockOwner(moved)?.token !== lock.token) return false;
            unlinkSync(moved);
            return true;
        } catch { return false; }
    });
}
