/** Why an account cannot serve a session now. `login`: nobody is signed in in that profile. `changed`: another account is signed in there. */
export const blockedReasons = ["login","changed","limit"] as const;
export type BlockedReason = typeof blockedReasons[number];
/** The one form of this fact: in the list of accounts, in a refused start (code `account-<reason>`, the rest in its details) and where work waits. */
export interface Blocked {
    reason: BlockedReason;
    /** The reset of a limit. */
    retryAt?: number;
}
const isReason = (value: string): value is BlockedReason => (blockedReasons as readonly string[]).includes(value);
/** Reads the fact from a refused start. Undefined for a refusal that is not about an account. */
export function blockedBy(code: string | undefined, details?: unknown): Blocked | undefined {
    const reason = code?.startsWith("account-") ? code.slice("account-".length) : "";
    if (!isReason(reason)) return undefined;
    const {retryAt} = (details ?? {}) as Record<string,unknown>;
    return {reason,...(typeof retryAt === "number" ? {retryAt} : {})};
}

/** What is wrong and what helps, in one place for every screen, notice and waiting run. `whose` ends with "계정". */
export function blockedText({reason}: Blocked, whose = "계정"): string {
    switch (reason) {
        case "login": return whose + "이 로그인되어 있지 않습니다. 다시 로그인하세요.";
        case "changed": return whose + "의 로그인 자리에 지금 다른 계정이 로그인되어 있습니다. 원래 계정으로 다시 로그인하세요.";
        case "limit": return whose + "의 한도를 모두 사용했습니다. 초기화된 뒤 다시 쓸 수 있습니다.";
    }
}
