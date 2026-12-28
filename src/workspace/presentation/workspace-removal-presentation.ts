import { workspaceMark } from "../adapters/workspace-command.js";
import { commandsToFreeBranch, type WorkspaceRemovalProgress, type WorkspaceStrandedRegistration } from "../domain/removal-result.js";

export function workspaceRemovalAdvice(
    force: boolean,
    removed: readonly string[] = [],
): string {
    // Partial removal takes precedence over force: -f can still leave a dismantled workspace.
    if (removed.length > 0) {
        return `Removed ${removed.length} item(s) before stopping — the workspace is partly`
            + " dismantled. See the errors above.";
    }
    if (force) return "Workspace removal did not complete.";
    return "Nothing was removed. See the errors above.";
}

export function strandedBranchNotice(
    branch: string,
    stranded: WorkspaceStrandedRegistration[],
    selectTerminalSafeLiteral: () => (text: string) => string,
    selectPasteableArgument: () => (text: string) => string,
): string {
    // Public callers must not receive a held-branch claim when no registration is stranded.
    if (stranded.length === 0) return "";
    const lines = [
        `\nBranch '${branch}' is still held by a worktree registration recorded at a path`
        + " that cannot be reached from here, in:",
    ];
    for (const { repository, held } of stranded) {
        lines.push(`  ${selectTerminalSafeLiteral()(repository)}`);
        for (const { path, locked } of held) {
            lines.push(`      ${locked ? "locked, " : ""}held by: ${selectTerminalSafeLiteral()(path)}`);
        }
    }
    lines.push(`Run these, or the next \`ccc ${workspaceMark(branch)}\` will refuse:`);
    for (const entry of stranded) lines.push(...commandsToFreeBranch(entry, selectPasteableArgument()).map((command) => `  ${command}`));
    return lines.join("\n");
}

export function workspaceRemovalFailureNote(error: unknown, force: boolean): string | null {
    const message = (error as Error)?.message ?? "";
    // Existing root and nested ownership errors share this wording. Keep their remedy
    // conservative: no layout claim, no suggestion that force bypasses ownership.
    if (!message.includes("not owned by")) return null;
    return "\nccc will not remove a workspace whose nested repository it cannot prove it owns"
        + `${force ? ", and -f does not lift this" : ""}.`
        + "\nMove what you want to keep out of the workspace, then delete the workspace"
        + " directory yourself."
        // Manual deletion leaves registrations. The next command takes over its own, and names the others.
        + `\nTo make the workspace again, run \`ccc ${workspaceMark("<branch>")}\` in the source folder. If Git still`
        + " holds the branch for a deleted folder, it names the commands that free it.";
}

export function renderWorkspaceRemovalProgress(
    event: WorkspaceRemovalProgress,
    force: boolean,
    log: (message: string) => undefined,
    error: (message: string) => undefined,
): undefined {
    switch (event.kind) {
        case "started":
            log(`Removing workspace @${event.branch}...`);
            break;
        case "containers-removed":
            for (const name of event.names) log(`Removed associated container ${name}.`);
            break;
        case "result":
            for (const name of event.removed) log(`  removed: ${name}`);
            for (const message of event.errors) error(`  error: ${message}`);
            break;
        case "incomplete":
            error(`\n${workspaceRemovalAdvice(force, event.removed)}`);
            break;
        case "removed":
            log("Workspace removed.");
            break;
    }
    return undefined;
}
