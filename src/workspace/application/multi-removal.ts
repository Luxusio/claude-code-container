import type { RemoveResult } from "../domain/removal-result.js";
import type { MultiRemovalPorts, MultiRemovalRequest } from "../ports/multi-removal.js";

export type { RemoveResult } from "../domain/removal-result.js";
export type { MultiRemovalPorts, MultiRemovalRequest } from "../ports/multi-removal.js";

export function createMultiWorkspaceRemoval<WorkspaceIdentity, EntryIdentity, Registration>(
    ports: MultiRemovalPorts<WorkspaceIdentity, EntryIdentity, Registration>,
): (request: MultiRemovalRequest, workspaceIdentity: WorkspaceIdentity) => RemoveResult {
    for (const name of [
        "scanSource", "destinationPath", "pathExists", "assertWorkspaceIdentity",
        "worktreeMatches", "unmanagedPathRefusal", "captureWorktreeIdentity",
        "captureRegistration", "repositoryRefusal", "removeRegisteredEntry", "scanWorkspace",
        "copiedEntryDiffers", "captureCopiedIdentity", "quarantineCopiedEntry", "remainingNames",
        "quarantineWorkspace", "relayEntryError",
    ] as const) {
        if (typeof ports?.[name] !== "function") {
            throw new TypeError(`Multi workspace removal requires a callable ${name} port.`);
        }
    }

    return (request, workspaceIdentity) => {
        const errors: string[] = [];

        const sourceEntries = ports.scanSource(request);
        const deleted = new Set<string>();
        /** In the order of the source, whatever was deleted first. */
        const removed = () => sourceEntries.map(({ name }) => name).filter((name) => deleted.has(name));

        // Everything is checked before anything is deleted, so that a refusal leaves the workspace whole.
        for (const entry of sourceEntries) {
            if (!entry.isGitRepo) continue;
            const wsEntryPath = ports.destinationPath(request, entry.name);
            if (!ports.pathExists(wsEntryPath)) continue;
            const refusal = ports.repositoryRefusal(request, entry.path, wsEntryPath);
            if (refusal !== null) errors.push(`${entry.name}: ${refusal}`);
        }

        // Nothing else has the edits that somebody made in these files.
        const copiedEntries = sourceEntries.filter((entry) => !entry.isGitRepo);
        if (copiedEntries.length > 0 && request.options?.force !== true) {
            for (const entry of copiedEntries) {
                const copied = ports.destinationPath(request, entry.name);
                if (!ports.pathExists(copied)) continue;
                if (ports.copiedEntryDiffers(entry.path, copied)) {
                    errors.push(`${entry.name}: differs from ${entry.path}. Copy what you want to keep, or use -f to delete it.`);
                }
            }
        }

        // Nor what somebody added beside the repositories.
        const sourceNames = new Set(sourceEntries.map(({ name }) => name));
        const added = ports.remainingNames(request).filter((name) => !sourceNames.has(name));
        // Its commits may exist nowhere else, so `force` does not cover it either.
        const own = new Set(added.length > 0 ? ports.scanWorkspace(request).filter(({ isGitRepo }) => isGitRepo).map(({ name }) => name) : []);
        for (const name of added) {
            if (own.has(name)) {
                errors.push(`${name}: is a Git repository that ccc did not make, so it does not delete it, also not with -f.`
                    + ` Move ${ports.destinationPath(request, name)} elsewhere to keep it, or delete it yourself. Then run this command again.`);
            } else if (request.options?.force !== true) {
                errors.push(`${name}: is not in ${request.repositoryPath}. Copy what you want to keep, or use -f to delete it.`);
            }
        }
        if (errors.length > 0) return { removed: removed(), errors };

        // The worktrees go last: they prove whose folder this is, so a removal that is stopped by one of the files can be finished later.
        for (const name of [...copiedEntries.map((entry) => entry.name), ...added]) {
            const wsEntryPath = ports.destinationPath(request, name);
            if (!ports.pathExists(wsEntryPath)) continue;
            try {
                ports.assertWorkspaceIdentity(request, workspaceIdentity);
                if (ports.scanWorkspace(request).find((candidate) => candidate.name === name)?.isGitRepo) {
                    errors.push(`${name}: became a Git repository before deletion`);
                    continue;
                }
                ports.quarantineCopiedEntry(request, wsEntryPath, ports.captureCopiedIdentity(wsEntryPath));
                if (ports.pathExists(wsEntryPath)) {
                    errors.push(`${name}: path was recreated during deletion`);
                    continue;
                }
                if (sourceNames.has(name)) deleted.add(name);
            } catch (error) {
                errors.push(ports.relayEntryError(name, wsEntryPath, error));
            }
        }
        if (errors.length > 0) return { removed: removed(), errors };

        for (const entry of sourceEntries) {
            if (!entry.isGitRepo) continue;
            const wsEntryPath = ports.destinationPath(request, entry.name);
            if (!ports.pathExists(wsEntryPath)) continue;
            ports.assertWorkspaceIdentity(request, workspaceIdentity);
            if (!ports.worktreeMatches(entry.path, wsEntryPath)) {
                // Not reachable today: `assertWorkspaceOwnership` refuses such a repository on both sides of the flag
                // before this runs. A test pins that.
                if (request.options?.force !== true) {
                    errors.push(ports.unmanagedPathRefusal(wsEntryPath));
                }
                continue;
            }
            const entryIdentity = ports.captureWorktreeIdentity(wsEntryPath);
            try {
                const registrationFence = ports.captureRegistration(
                    request,
                    entry.path,
                    wsEntryPath,
                    entryIdentity,
                );
                ports.removeRegisteredEntry(
                    request,
                    entry.path,
                    wsEntryPath,
                    entryIdentity,
                    registrationFence,
                    request.options?.force === true,
                );
                deleted.add(entry.name);
            } catch (error) {
                errors.push(ports.relayEntryError(entry.name, wsEntryPath, error));
            }
        }

        // Try to remove the workspace directory itself
        try {
            if (ports.pathExists(request.destinationPath)) {
                ports.assertWorkspaceIdentity(request, workspaceIdentity);
                if (errors.length > 0) return { removed: removed(), errors };
                const remaining = ports.remainingNames(request);
                if (remaining.length === 0) {
                    ports.quarantineWorkspace(request, workspaceIdentity);
                } else if (request.options?.force) {
                    const remainingRepositories = ports.scanWorkspace(request)
                        .filter((entry) => entry.isGitRepo);
                    if (remainingRepositories.length > 0) {
                        errors.push(
                            `Workspace ownership changed before deletion (${remainingRepositories.map(({ name }) => name).join(", ")}).`,
                        );
                        return { removed: removed(), errors };
                    }
                    ports.quarantineWorkspace(request, workspaceIdentity);
                } else {
                    errors.push(
                        `Workspace directory not empty (${remaining.length} items remaining). Use -f to force.`,
                    );
                }
            }
        } catch (e) {
            errors.push(
                `Failed to remove workspace directory: ${(e as Error).message}`,
            );
        }

        return { removed: removed(), errors };
    };
}
