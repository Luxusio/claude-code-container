// What CCC tells a person to type. Every command with a value in it is made here, because the value has to arrive in
// the shell that the person has: a POSIX shell, or on Windows PowerShell and cmd, and Git Bash as far as those two allow.
// Only container-restart-guidance.ts quotes for itself: its command sets a variable and is for PowerShell alone.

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

/** A path in a sentence. Windows has no path with a quote in it, so nothing there needs doubled backslashes. */
export function shownPath(path: string, platform: NodeJS.Platform = process.platform): string {
    return platform === "win32" ? terminalSafe(path).replaceAll("\\\\", "\\") : terminalSafe(path);
}

/** Double quotes keep a backslash before these, and history of an interactive shell still reads `!` in them. A backslash at the end would take the closing quote. */
const POSIX_SINGLE = /["$`!]|\\{2}|\\$/u;
/** PowerShell reads these inside double quotes, and takes the curly ones for quotes. */
const POWERSHELL_READS = /\$[\w{(:$?^]|[`"\u201C-\u201E]/u;

/**
 * One argument of a command that a person is meant to copy.
 *
 * A value with a character that a terminal acts on is printed as data. It is no command then.
 *
 * On Windows PowerShell drops a bare `@name`, takes `a,b` apart, and Git Bash eats bare backslashes, so all of these are in
 * double quotes, which every shell there knows. Two backslashes, or one at the end, are read differently by each of them,
 * and Git takes slashes as well. What PowerShell would read inside double quotes stands in its single quotes, which cmd
 * does not know. Nothing keeps cmd from reading `%NAME%`.
 */
export function pasteableArgument(value: string, platform: NodeJS.Platform = process.platform): string {
    if (TERMINAL_UNSAFE_PROBE.test(value)) return terminalSafe(value);
    if (platform === "win32") {
        const said = /\\{2}|\\$/u.test(value) ? value.replaceAll("\\", "/") : value;
        if (/^[A-Za-z0-9_%+=:./-]+$/u.test(said)) return said;
        return POWERSHELL_READS.test(said) ? `'${said.replace(/['\u2018-\u201B]/gu, "$&$&")}'` : `"${said}"`;
    }
    if (/^[A-Za-z0-9_@%+=:,./-]+$/u.test(value)) return value;
    return POSIX_SINGLE.test(value) ? `'${value.replaceAll("'", "'\\''")}'` : `"${value}"`;
}

/** The mark of a workspace. Bare in PowerShell, `ccc @feature rm` would become `ccc rm` and mean the container of the current folder.
 *  `<branch>` stands for a name that the person has to put there. */
export function workspaceMark(branch: string, platform: NodeJS.Platform = process.platform): string {
    return branch === "<branch>" ? platform === "win32" ? `"@${branch}"` : `@${branch}` : pasteableArgument("@" + branch, platform);
}
