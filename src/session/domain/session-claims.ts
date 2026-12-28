export function sessionClaimPrefix(projectId: string, profile?: string): string {
    return profile ? `${projectId}--p--${profile}` : projectId;
}

export function sessionClaimName(prefix: string, sessionId: string): string {
    return `${prefix}--${sessionId}.lock`;
}

export type SessionClaimOwnershipKind = "direct" | "monitored";

/** Every CCC, also an earlier one, compares the start of a Windows process with the ticks since the year 1.
 *  Whoever claims for another process knows it as a date with the same precision. */
export function claimToken(token: string | null): string | null {
    const date = typeof token === "string" ? /^windows:(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)\.(\d{7})Z$/.exec(token) : null;
    return date ? `windows:${BigInt(Date.parse(date[1] + "Z")) * 10_000n + BigInt(date[2]) + 621_355_968_000_000_000n}` : token;
}

export function encodeSessionClaim(pid: number, start: string | null, ownershipKind?: SessionClaimOwnershipKind): string {
    const startToken = claimToken(start);
    if (ownershipKind !== undefined) {
        if ((ownershipKind !== "direct" && ownershipKind !== "monitored") || !Number.isSafeInteger(pid) || pid <= 0
            || (startToken !== null && (typeof startToken !== "string" || !startToken.length || startToken.length > 256))) {
            throw new TypeError("Invalid session claim owner.");
        }
        return JSON.stringify({ version: 3, pid, startToken, ownershipKind });
    }
    return startToken ? JSON.stringify({ version: 2, pid, startToken }) : String(pid);
}

export function sessionLockClaimsForContainer(entries: string[], containerPrefix: string): string[] {
    const isProfilePrefix = containerPrefix.includes("--p--");
    return entries.filter((name) => {
        if (!name.endsWith(".lock")) return false;
        if (name.startsWith(`${containerPrefix}--`)) {
            if (isProfilePrefix) {
                const sessionId = name.slice(containerPrefix.length + 2, -".lock".length);
                return sessionId.length > 0 && !sessionId.includes("--");
            }
            return !name.slice(containerPrefix.length + 2).startsWith("p--");
        }
        if (!isProfilePrefix && name.startsWith(`${containerPrefix}-`)) {
            return !name.slice(containerPrefix.length + 1).startsWith("-");
        }
        return false;
    });
}

export function sessionLockClaimsForProjectFamily(entries: string[], projectId: string): string[] {
    return entries.filter((name) => name.endsWith(".lock") && name.startsWith(`${projectId}--`));
}

/** Tool name of the claim that keeps a prepared container running for the page. */
export const keeper = "environment";
/** Tool name of the claim that stops the container after a shell of the page. The shell has a claim of its own. */
export const pageShell = "page-shell";
/** Claims of CCC itself. They are no sessions of the user. */
export const internal = (tool?: string) => tool === keeper || tool === pageShell;

const incompleteResponsibility = "session-cleanup-responsibility-incomplete";
/** Somebody else may still have to clean up, so this claim stays. `detail` is the message without its code. */
export class CleanupResponsibilityIncomplete extends Error {
    readonly code = incompleteResponsibility;
    override name = "CleanupResponsibilityIncomplete";
    constructor(readonly detail: string, cause?: unknown) { super(incompleteResponsibility + ": " + detail, { cause }); }
}
