import { existsSync, rmdirSync } from "node:fs";
import { dirname, posix } from "node:path";
import type { BoundNativeSpawnSync, RuntimeName } from "../../container-runtime.js";
import { formatContainerLifecycleCommandHint } from "../../container-restart-guidance.js";
import { containerChanges } from "../../container/adapters/container-changes.js";
import { standInForAgent } from "../../container/adapters/ssh-agent-link.js";
import { windowsDriveSource } from "../../runtime/domain/windows-source.js";
import { emptyContainer, leftOut } from "./session-folder.js";
import { CccError } from "../../failure/domain/index.js";

interface Mount { Destination: string; Source: string; Type?: string }
/** The container itself knows best what it was created with. Settings and the current folder can be different by now. */
function inspect<T>(spawnSync: BoundNativeSpawnSync, container: string, field: ".Mounts" | ".Config.Labels"): T | undefined {
    try {
        const {error, status, stdout} = spawnSync(["container", "inspect", "--format", `{{json ${field}}}`, container],
            { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000, killSignal: "SIGKILL" });
        return error || status !== 0 ? undefined : JSON.parse(stdout) as T ?? undefined;
    } catch { return undefined; }
}
/** How the user removes exactly this container. `ccc rm` takes its container from the current folder and profile, and `ccc clean`
 *  runs anywhere. So the command names both. Without them, or if the folder is gone, only the engine can name the container. */
function removal(spawnSync: BoundNativeSpawnSync, container: string, runtime: RuntimeName): string {
    const labels = inspect<Record<string, string>>(spawnSync, container, ".Config.Labels");
    const workspacePath = labels?.["ccc.project.path"], profile = labels?.["ccc.profile"];
    if (!workspacePath || profile === undefined || !existsSync(workspacePath)) return `remove it with \`${runtime} rm ${container}\`.`;
    return `run in ${formatContainerLifecycleCommandHint({ workspacePath, runtime, profile, operation: "rm", force: true })}`;
}
/** An engine in a virtual machine can name a folder of this computer in its own way. */
const onThisComputer = (source: string) => process.platform === "darwin" ? source.replace(/^\/host_mnt(?=\/)/, "")
    : process.platform === "win32" ? windowsDriveSource(source) ?? source : source;
/** Folders of this computer that the container mounts but nobody has any more, inner ones first. Docker creates them when it starts. */
function goneFolders(mounts: Mount[]): string[] {
    const gone = new Set<string>();
    for (const { Type, Source } of mounts) {
        if (Type !== "bind") continue;
        for (let folder = onThisComputer(Source); !existsSync(folder) && folder !== dirname(folder); folder = dirname(folder)) gone.add(folder);
    }
    return [...gone].sort((a, b) => b.length - a.length);
}
/** Starts a container also after the login that it was made in, whose SSH agent is gone. */
function startWithoutAgent(start: () => boolean, mounts: Mount[]): boolean {
    const agent = mounts.find(({ Destination }) => Destination === "/tmp/ssh-agent.sock")?.Source;
    const takeAway = process.platform === "linux" && agent && !existsSync(agent) ? standInForAgent(agent, null) : undefined;
    try { return start(); } finally { takeAway?.(); }
}
/** Undefined: only the container has this folder. */
function hostPlace(folder: string, mounts: Mount[]): string | undefined {
    const mount = mounts.filter(({Destination}) => folder.startsWith(Destination + "/"))
        .sort((a, b) => b.Destination.length - a.Destination.length)[0];
    if (!mount) return undefined;
    return onThisComputer(mount.Source) + folder.slice(mount.Destination.length);
}

/** The names come from the container. They are only shown. */
function byFolder(paths: string[]) {
    const folders = new Map<string, string[]>();
    for (const line of paths.filter(line => line.startsWith("/"))) {
        const path = line.replace(/[^\w.@+ /-]/g, "?"), folder = posix.dirname(path);
        folders.set(folder, [...folders.get(folder) ?? [], path.slice(folder.length + 1).slice(0, 80)]);
    }
    return folders;
}
const short = (names: string[]) => names.slice(0, 5).join(", ") + (names.length > 5 ? ` and ${names.length - 5} more` : "");

/** Tells which files of an Antigravity home were not copied to this computer. */
function reportLeftOut(paths: string[]) {
    for (const [folder, names] of byFolder(paths)) console.error(`[ccc] ${short(names)} of an earlier session can hold logins, so CCC did not `
        + `copy them to this computer. They are in ${folder} of the container until it is removed.`);
}

/** Tells where work is that has no name of its own in the profile.
 *  `removed`: the container goes away, so a place inside it is none where work is kept. */
export function reportKept(lines: string[], whose: string, spawnSync: BoundNativeSpawnSync, container: string, removed = false) {
    const folders = byFolder(lines);
    if (!folders.size) return;
    const mounts = inspect<Mount[]>(spawnSync, container, ".Mounts") ?? [];
    for (const [folder, names] of folders) {
        const place = hostPlace(folder, mounts);
        if (removed && !place) continue;
        console.error(`[ccc] ${short(names)} of ${whose} did not get its own name in the profile. It is kept in ${place ?? `${folder} in the container`}.`);
    }
}

/** Folders that can hold the only copy of what a session wrote. A mounted folder is never among the changes of a container,
 *  so `ccc-kept` below a profile folder is listed only if the container does not have the one of this computer. */
const own = /^[AC] (\/home\/ccc\/(?:\.ccc-session-[^/\n]+|\.ccc-mac-[^/\n]+|\.ccc-hidden-[^/\n]+|(?:\.(?:claude|codex|gemini|gemini\/antigravity-cli)\/)?ccc-kept))$/gm;

/** Moves the work of sessions out of a stopped container that is about to be removed. Nothing but its own files tells whether
 *  it has any. Throws if some would be lost, unless the user asked to remove the container in any case. */
export function rescueWork(spawnSync: BoundNativeSpawnSync, container: string, runtime: RuntimeName, force = false): void {
    const run = (args: string[], timeout = 30_000) => {
        const {error, status, stdout} = spawnSync(args,
            { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout, killSignal: "SIGKILL", maxBuffer: 64 * 1024 * 1024 });
        return { ok: !error && status === 0, output: String(stdout ?? "") };
    };
    const left = () => {
        const changes = containerChanges(spawnSync, container);
        return changes === undefined ? undefined : [...changes.matchAll(own)].map(([, path]) => path);
    };
    let paths = left();
    // Without an answer, a container that will be removed in any case may still have work.
    const worthMoving = paths ? paths.length > 0 : force;
    const mounts = worthMoving ? inspect<Mount[]>(spawnSync, container, ".Mounts") ?? [] : [];
    const gone = goneFolders(mounts);
    if (worthMoving && startWithoutAgent(() => run(["start", container]).ok, mounts)) {
        const day = new Date().toISOString().slice(0, 10);
        const moved = run(["exec", container, "/bin/sh", "-c", emptyContainer, "ccc-login", `${day}-${container.slice(0, 12)}`], 600_000);
        const stopped = run(["stop", container]);
        const lines = moved.output.split("\n");
        reportKept(lines.filter(line => line.startsWith("/home/")), "an earlier session", spawnSync, container, true);
        reportLeftOut(lines.filter(line => line.startsWith(leftOut)).map(line => line.slice(leftOut.length)));
        paths = stopped.ok ? left() : undefined;
    }
    for (const folder of gone) {
        try { rmdirSync(folder); }
        catch { /* It is not there, or somebody put something in it. */ }
    }
    if (paths?.length === 0) return;
    const hidden = paths?.filter(path => path.includes("/.ccc-hidden-")) ?? [];
    // They can hold logins, so only the user decides about them. `reportLeftOut` named them.
    const onlyHidden = paths !== undefined && hidden.length === paths.length;
    const found = onlyHidden ? `Hidden files of earlier sessions are only in the container, in ${hidden.slice(0, 3).join(", ")}. `
        : paths ? `The container still has work of earlier sessions in ${paths.slice(0, 3).join(", ")}. `
        : "CCC could not check whether the container still has work of earlier sessions. ";
    if (!force) throw new CccError("confirm", found + "It was not removed. Copy what you need out of it, then " + removal(spawnSync, container, runtime));
    console.error(`[ccc] ${found}${onlyHidden ? "They are" : paths ? "This work is" : "If it has any, this work is"} removed with the container.`);
}
