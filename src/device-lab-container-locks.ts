import { randomBytes } from "crypto";
import { hostname } from "os";
import { join } from "path";
import { spawnSync } from "child_process";
import { listIn, readBelow, readFileNow, removeBelow, renameBelow, within } from "@ccc/safe-files";
import { hostProgram } from "@ccc/device-lab/program-search.js";
import { getRuntimeInfo, runtimeSpawnSync } from "./container-runtime.js";

const LIST_TIMEOUT_MS = 10_000;

type Answer = "runs" | "stopped" | "none" | "unknown";
function said(answer: { status: number | null; error?: Error; stdout?: unknown }): Answer {
    if (answer.status !== 0 || answer.error) return "unknown";
    const states = String(answer.stdout).trim().split(/\s+/).filter(Boolean);
    return states.length === 0 ? "none" : states.every(state => ["exited", "dead", "created", "stopped"].includes(state)) ? "stopped" : "runs";
}

/** Linux computers can share a home folder. One that never had this container cannot tell whether it runs on another. */
function otherComputer(bootId: string | null): boolean {
    if (process.platform !== "linux") return false;
    try { return bootId !== readFileNow("/proc/sys/kernel/random/boot_id", 1024).toString("utf8").trim(); } catch { return true; }
}

/** Whether a container of this name runs in an engine of this computer. An engine that does not answer leaves it unknown. */
export function containerRuns(name: string, bootId: string | null = null): boolean | "unknown" {
    const args = ["ps", "-a", "--format", "{{.State}}", "--filter", `name=^${name}`];
    const options = { encoding: "utf-8", timeout: LIST_TIMEOUT_MS, killSignal: "SIGKILL" } as const;
    try {
        const selected = getRuntimeInfo().runtime;
        const answers = [said(runtimeSpawnSync(args, options))];
        // It may have been started while the other engine was chosen.
        for (const other of ["docker", "podman"]) {
            if (other === selected) continue;
            const answer = spawnSync(hostProgram(other) || other, args, options);
            const missing = (answer.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
            if (!missing) answers.push(said(answer));
        }
        // Docker can also have been used with another of its contexts.
        const docker = hostProgram("docker");
        const contexts = docker ? spawnSync(docker, ["context", "ls", "--format", "{{.Name}}"], options) : null;
        for (const context of contexts?.status === 0 ? contexts.stdout.trim().split(/\r?\n/).filter(Boolean) : []) {
            answers.push(said(spawnSync(docker!, ["--context", context, ...args], options)));
        }
        if (answers.includes("runs")) return true;
        // It is there and stopped: then it is the one, whatever an engine out of reach may hold.
        if (answers.includes("stopped")) return false;
        return answers.includes("unknown") || otherComputer(bootId) ? "unknown" : false;
    } catch { return "unknown"; }
}

/** A lock is a few words. A container can write anything in its place, and as much of it as it likes. */
const LOCK_BYTES = 16 * 1024, MOST_FOLDERS = 100, MOST_LOCKS = 1000;
/** Every question can take as long as an engine that does not answer. The next clean-up asks for the others. */
const MOST_CONTAINERS = 8, ASKING_LIMIT_MS = 30_000;

function lockOwner(ownerDirectory: string, file: string): { token: string; host: string; bootId: string | null } | null {
    try {
        const lock = JSON.parse(readBelow(ownerDirectory, file, LOCK_BYTES).toString("utf8")) as { token?: unknown; host?: unknown; bootId?: unknown } | null;
        return typeof lock?.token === "string" && typeof lock.host === "string" ? { token: lock.token, host: lock.host, bootId: typeof lock.bootId === "string" ? lock.bootId : null } : null;
    } catch { return null; }
}

function locksBelow(ownerDirectory: string): string[] {
    const names = (folder: string, most: number) => { try { return within(ownerDirectory, folder, held => listIn(held, most)).map(entry => entry.name); } catch { return []; } };
    return names("", MOST_FOLDERS).flatMap(kind => [
        `${kind}/devices.mutation.lock`,
        ...names(`${kind}/operations`, MOST_LOCKS).filter(name => name.endsWith(".lock")).map(name => `${kind}/operations/${name}`),
    ]).slice(0, MOST_LOCKS);
}

/** A program inside a container cannot be looked at from here, so the lock it held when its container was ended would stay for
 *  ever. Every program of a container ends with it: such a lock is taken away once no engine runs that container any more. */
export function releaseLocksOfEndedContainers(ownerDirectory: string, runs: (name: string, bootId: string | null) => boolean | "unknown" = containerRuns): string[] {
    const known = new Map<string, boolean | "unknown">(), until = performance.now() + ASKING_LIMIT_MS;
    const stillRuns = ({ host, bootId }: { host: string; bootId: string | null }) => {
        const asked = `${host} ${bootId}`;
        if (!known.has(asked)) {
            if (known.size >= MOST_CONTAINERS || performance.now() >= until) return "unknown";
            known.set(asked, runs(host, bootId));
        }
        return known.get(asked);
    };
    return locksBelow(ownerDirectory).filter(file => {
        const lock = lockOwner(ownerDirectory, file);
        // The host name of a container is its name. Locks of other computers stay.
        if (!lock || lock.host === hostname() || !/^ccc-[a-z0-9._-]{1,200}$/i.test(lock.host)) return false;
        if (stillRuns(lock) !== false) return false;
        // Under this name whoever takes the lock next still respects a claim that was moved by mistake.
        const moved = `${file}.${randomBytes(8).toString("hex")}.stale`;
        try {
            renameBelow(ownerDirectory, file, moved.slice(moved.lastIndexOf("/") + 1));
            if (lockOwner(ownerDirectory, moved)?.token !== lock.token) return false;
            removeBelow(ownerDirectory, moved);
            return true;
        } catch { return false; }
    }).map(file => join(ownerDirectory, ...file.split("/")));
}
