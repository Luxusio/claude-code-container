

// Which line of git's stderr is the reason. Exported because the choice is the thing that
// was wrong twice, and a NOTE-level test cannot enumerate git's error shapes.
//
// `fatal:` first. Git's "missing but already registered worktree" error is two lines and
// the path is on the FIRST, so taking the last one printed the remedy list and dropped the
// only noun in the message.
//
// Then `error:`, because the last line can be a SUCCESS sentence. This is also fed
// `git checkout --force`'s stderr, and a partial checkout exits 1 like this:
//
//     error: unable to read sha1 file of a.txt (78981922…)
//     error: invalid object 100644 78981922… for 'a.txt'
//     Already on 'feature-x'
//
// so the last line told the operator the repair failed and that git's reason was
// "Already on 'feature-x'", discarding both lines naming the cause. That is the defect
// this NOTE exists to fix, one error shape over.
//
// The trailing semicolon goes because git's two-line message continues below it, and
// keeping it made the quoted sentence read as truncated output.
export function gitFailureReason(gitStderr: string): string | undefined {
    const lines = gitStderr
        .trim()
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    return (
        lines.find((line) => line.startsWith("fatal:"))
        ?? lines.find((line) => line.startsWith("error:"))
        ?? lines.pop()
    )?.replace(/;$/, "");
}

// One traversal, two questions. Nothing else in the repository walks `cause`, so there is
// no existing helper to reuse; the `seen` guard is cheap insurance rather than a response
// to a chain that can actually cycle today.
export function* errorChain(error: unknown): Generator<Record<string, unknown>> {
    const seen = new Set<unknown>();
    let current: unknown = error;
    while (current && typeof current === "object" && !seen.has(current)) {
        seen.add(current);
        yield current as Record<string, unknown>;
        current = (current as { cause?: unknown }).cause;
    }
}

export { pasteableArgument, terminalSafe, terminalSafeLiteral } from "../../typed-command.js";
