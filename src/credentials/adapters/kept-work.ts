import { dirname } from "node:path";
import type { BoundNativeSpawnSync } from "../../container-runtime.js";
import { profileClaudeDir, profileCodexDir } from "../../home-layout.js";
import { emptyContainer } from "./session-folder.js";

export function reportUnsaved(whose: string) {
    console.error(`[ccc] Files of ${whose} could not be copied into the profile. Check the free disk space and the permissions of the profile folder. `
        + "They are still in the container, and the next session with an account of its own tries again.");
}

/** Tells where work is that could not get its own name. The names come from the container. They are only shown.
 *  `profile`: the one whose folders the container mounts. Without it only the place in the container is known. */
export function reportKept(lines: string[], whose: string, profile?: string) {
    const folders = new Map<string, string[]>();
    for (const line of lines.filter(line => line.startsWith("/"))) {
        const path = line.replace(/[^\w.@+ /-]/g, "?"), folder = dirname(path);
        folders.set(folder, [...folders.get(folder) ?? [], path.slice(folder.length + 1).slice(0, 80)]);
    }
    for (const [folder, names] of folders) {
        const shown = names.slice(0, 5).join(", ") + (names.length > 5 ? ` and ${names.length - 5} more` : "");
        console.error(`[ccc] ${shown} of ${whose} could not get its own name, because something else has it. It is kept in ${hostPlace(folder, profile)}.`);
    }
}
function hostPlace(folder: string, profile?: string): string {
    const mounts = profile ? [["/home/ccc/.claude/", profileClaudeDir(profile)], ["/home/ccc/.codex/", profileCodexDir(profile)]] : [];
    const mount = mounts.find(([inside]) => folder.startsWith(inside));
    return mount ? `${mount[1]}/${folder.slice(mount[0].length)}` : `${folder} in the container`;
}

/** Folders in a container that can hold the only copy of what a session wrote. */
const own = /^[AC] (\/home\/ccc\/(?:\.ccc-session-[^/]+|\.ccc-mac-[^/]+|ccc-kept))$/gm;

/** Moves the work of sessions out of a stopped container that is about to be removed. Nothing but its own files tells whether
 *  it has any. Throws if some would be lost, unless the user asked to remove the container in any case. */
export function rescueWork(spawnSync: BoundNativeSpawnSync, container: string, profile: string, force = false): void {
    const run = (args: string[], timeout = 60_000) => {
        const {error, status, stdout} = spawnSync(args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout, killSignal: "SIGKILL" });
        return { ok: !error && status === 0, output: String(stdout ?? "") };
    };
    const left = () => {
        const changes = run(["diff", container]);
        return changes.ok ? [...changes.output.matchAll(own)].map(([, path]) => path) : undefined;
    };
    let paths = left();
    if (paths?.length && run(["start", container]).ok) {
        const day = new Date().toISOString().slice(0, 10);
        const moved = run(["exec", container, "/bin/sh", "-c", emptyContainer, "ccc-login", `${day}-${container.slice(0, 12)}`], 600_000);
        const stopped = run(["stop", container]);
        reportKept(moved.output.split("\n").filter(line => line.startsWith("/home/")), "an earlier session", profile);
        paths = stopped.ok ? left() : undefined;
    }
    if (force || paths?.length === 0) return;
    throw new Error((paths ? `The container still has work of earlier sessions in ${paths.slice(0, 3).join(", ")}. ` : "CCC could not check whether the container still has work of earlier sessions. ")
        + "It was not removed. Copy what you need out of it, then remove it with `ccc rm --force`.");
}
