import { resolve } from "node:path";
import { pathExistsStrict } from "../adapters/file-identity.js";
import { noteCreation } from "../adapters/moves.js";

export const notedWorkspaces = new Map<string, ReturnType<typeof noteCreation>>();

/** Writes down that a workspace is being made, repaired or removed, so that the next command completes it if this one is killed. */
export function noted<T>(purpose: "make" | "repair" | "remove", sourcePath: string, workspacePath: string, branch: string, work: () => T): T {
    const workspace = resolve(workspacePath);
    // A part of something that is noted already, a folder that somebody else made, or nothing to do.
    if (notedWorkspaces.has(workspace) || (purpose === "make") === pathExistsStrict(workspace)) return work();
    const note = noteCreation({ purpose, workspace, source: resolve(sourcePath), branch });
    notedWorkspaces.set(workspace, note);
    try {
        const result = work();
        note.forget();
        return result;
    } catch (error) {
        // What could not be undone is completed by the next command.
        if (purpose === "remove" || purpose === "make" && !pathExistsStrict(workspace)) note.forget();
        throw error;
    } finally { notedWorkspaces.delete(workspace); }
}
