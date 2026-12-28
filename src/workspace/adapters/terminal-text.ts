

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

// Everything interpolated into the NOTE is repository-controlled: submodule names arrive
// from `git ls-files -z`, which is unquoted by design, and the recorded path is the content
// of a file. Printed raw, an ESC sequence in a submodule name rewrites the operator's
// screen and U+202E reverses the path they are reading — the decision this NOTE exists to
// inform. Git quotes such paths itself (core.quotePath); this line has to as well.
// Quoted by JSON.stringify first, then the characters it leaves raw are escaped. Escaping
// alone was not enough on either count: it did not escape the quote, so a submodule named
// `api": names "C:/innocent` closed the field and forged a second one; and it did not escape
// the backslash, so a directory literally named `svc\u001b[31m` rendered identically to a
// real ESC that had been escaped. JSON.stringify escapes quote, backslash, C0 and lone
// surrogates, and leaves everything below.
//
// The class is written as the four categories rather than as the characters I could name.
// Twice now — here and in the Hyper-V log redaction — enumerating remembered characters
// missed U+2028 and U+2029, which are Zl and Zp: not control characters, not format
// characters, and line terminators to a terminal all the same. Cc and Cf carry the ESC and
// BEL and the bidi overrides; Zl and Zp carry the two that keep being forgotten.
const TERMINAL_UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

// A separate, non-global copy. `RegExp.test` on a `g` regex carries `lastIndex` between calls,
// and here that happens to cancel out — a true leads straight into `terminalSafe`, whose
// `replace` resets `lastIndex` to 0, and a false resets it itself. Measured: reusing the `g`
// regex passes every test. It is still not what this should read, because the property that
// saves it belongs to a different function and nothing states it there.
const TERMINAL_UNSAFE_PROBE = new RegExp(TERMINAL_UNSAFE.source, "u");

/**
 * The form to print inside a command the operator is meant to paste: unchanged when there is
 * nothing to escape, which is every ordinary path including a Windows one — JSON-quoting
 * `C:\Users\x` doubles its separators and what they paste is no longer the path. When the
 * value does carry something a terminal would act on, the quoted and escaped form is printed
 * instead: a command that cannot be pasted safely is better shown as data than emitted raw.
 */
export function terminalSafeLiteral(value: string): string {
    return TERMINAL_UNSAFE_PROBE.test(value) ? terminalSafe(value) : value;
}

// The bare-word set. `\` is NOT in it, which is a reversal: it was put there so an ordinary
// Windows path would stay unquoted, and that was measured backwards. Bare, a shell eats the
// separators — `C:\dev\proj` reaches git as `C:devproj`, and `C:\dev\proj\ worktree` escapes
// the SPACE, so git gets `-C "C:devproj worktree"` and runs `git prune`, the object-database
// GC, instead of `git worktree prune`. The only reason the suite ever passed is that every
// Windows path in its table happened to contain a space, so it took the quoted branch and the
// bare exception it was written for was never exercised. `%` IS in the set, after being taken
// out and put back: it went out for cmd's `%VAR%`, but that expands inside double quotes in
// cmd exactly as it does bare, so the removal changed which quotes are emitted and nothing
// else — measured in sh and bash, bare and quoted, all four readings identical. cmd is beyond
// the reach of every quoting form here, which is a fact about cmd rather than something this
// function can do anything about.
const SHELL_SAFE_BARE = /^[A-Za-z0-9_@%+=:,./-]+$/u;

// Double quotes are the form all three shells read alike, and they tame a space, `;`, `|`, `&`
// and `#` — measured. They do not tame everything, and this is the exact boundary, measured in
// bash: inside double quotes a backslash is still special before `$`, a backtick, `"` and
// another backslash, and at the end of the value it escapes the closing quote itself.
//   "C:\dev\proj"          -> C:\dev\proj          (fine — the ordinary Windows path)
//   "\\server\share\repo"  -> \server\share\repo   (one separator eaten — a UNC path)
//   "C:\dev\proj\"         -> unexpected EOF       (the whole pasted line fails to parse)
// So: an expander, a doubled backslash, or a trailing backslash means single quotes, where
// nothing is special at all. That costs cmd, which has no single-quote form, and the trade is
// deliberate: a path that does not run in cmd beats a path that runs something else in bash,
// or that silently becomes a different git subcommand.
const SHELL_NEEDS_SINGLE_QUOTES = /["$`]|\\{2}|\\$/u;

/**
 * One argument of a command the operator is meant to paste.
 *
 * A path with a space in it — `C:\Users\Kyeong Jae\catchy`, which is most Windows hosts —
 * printed bare produces `fatal: cannot change to '...Kyeong': No such file or directory`,
 * measured. That is the same defect as naming a command that does nothing: a remedy the
 * operator cannot run.
 *
 * Three forms, because no single one is right for all of it:
 *  - bare, for an ordinary path, which is nearly all of them;
 *  - double quotes for the rest, the one form bash, cmd and PowerShell read the same way;
 *  - single quotes when the value carries `$`, a backtick or a `"`, or ends in a backslash, because those are inert
 *    inside single quotes in bash, zsh and PowerShell. It costs cmd, which has no single-quote
 *    form — a trade taken deliberately: a path that does not run in cmd beats a path that runs
 *    something else in bash. These values reach us from a registry `gitdir` file, which is to
 *    say from the other side of the container boundary.
 *
 * What it does NOT do, stated because the previous comment here claimed otherwise: it cannot
 * make a value carrying a control character into a runnable command. Those get the escaped
 * display form, and that form is data — the caller must not present it as something to paste.
 */
export function pasteableArgument(value: string): string {
    if (TERMINAL_UNSAFE_PROBE.test(value)) return terminalSafe(value);
    if (SHELL_SAFE_BARE.test(value)) return value;
    // `'\''`: close the quote, an escaped literal quote, reopen. POSIX only — PowerShell wants
    // `''` for an embedded quote and reads this one as three fragments and a stray backslash.
    // The single-quote FORM is inert in PowerShell; this ESCAPE inside it is not, and saying
    // otherwise was a comment asserting a property the code does not have. Reachable only for a
    // value carrying a single quote AND an expander or a doubled backslash, so it is stated
    // rather than fixed: one emitted line cannot be correct in both shells at once, and POSIX
    // is where a pasted `git -C` line most often lands.
    if (SHELL_NEEDS_SINGLE_QUOTES.test(value)) {
        return `'${value.replace(/'/g, "'\\''")}'`;
    }
    return `"${value}"`;
}

export function terminalSafe(value: string): string {
    return JSON.stringify(value).replace(TERMINAL_UNSAFE, (character) => {
        const code = character.codePointAt(0)!;
        // Astral code points need six digits and `\u{...}`; `\u` plus five digits is not an
        // escape any reader, human or machine, can parse back.
        return code > 0xffff
            ? `\\u{${code.toString(16)}}`
            : `\\u${code.toString(16).padStart(4, "0")}`;
    });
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
