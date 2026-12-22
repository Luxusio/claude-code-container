/** Why an account cannot serve a session now. `login`: every place of its login answered, and nobody is signed in there. `changed`: another
 *  account is signed in there. `unread`: the Keychain gave no answer. `missing`: the folder of a profile with its login is not there.
 *  `renewal`: the login is there, but could not be renewed. */
export const blockedReasons = ["login","changed","unread","missing","renewal","limit"] as const;
export type BlockedReason = typeof blockedReasons[number];
/** The one form of this fact: in the list of accounts, in a refused start (code `account-<reason>`, the rest in its details) and where work waits. */
export interface Blocked {
    reason: BlockedReason;
    /** The reset of a limit, or when another try makes sense. */
    retryAt?: number;
    /** For `missing`: the profiles without a folder. */
    profiles?: string[];
}
const isReason = (value: string): value is BlockedReason => (blockedReasons as readonly string[]).includes(value);
/** Reads the fact from a refused start. Undefined for a refusal that is not about an account. */
export function blockedBy(code: string | undefined, details?: unknown): Blocked | undefined {
    const reason = code?.startsWith("account-") ? code.slice("account-".length) : "";
    if (!isReason(reason)) return undefined;
    const {retryAt,profiles} = (details ?? {}) as Record<string,unknown>;
    return {reason,...(typeof retryAt === "number" ? {retryAt} : {}),
        ...(Array.isArray(profiles) ? {profiles:profiles.filter(name => typeof name === "string")} : {})};
}
/** It can pass without a new sign-in, so whoever waits looks again. */
export const canPass = ({reason}: Pick<Blocked,"reason">) => reason === "unread" || reason === "missing" || reason === "renewal";

/** What is wrong and what helps, in one place for every screen, notice and waiting run. `whose` ends with "계정". */
export function blockedText({reason,profiles = []}: Blocked, whose = "계정"): string {
    switch (reason) {
        case "login": return whose + "이 로그인되어 있지 않습니다. 다시 로그인하세요.";
        case "changed": return whose + "의 로그인 자리에 지금 다른 계정이 로그인되어 있습니다. 원래 계정으로 다시 로그인하세요.";
        case "unread": return "이 컴퓨터의 키체인이 응답하지 않아 " + whose + "의 로그인을 읽지 못했습니다. 키체인 잠금을 푸세요.";
        case "missing": return whose + "의 로그인이 있는 프로필" + (profiles.length ? " " + profiles.join(", ") : "") + "의 폴더를 찾을 수 없습니다."
            + " 폴더를 되돌려 놓거나 폴더가 있는 디스크를 연결하세요."
            + (profiles.length ? " 더 쓰지 않는 프로필이면 터미널에서 " + profiles.map(name => "ccc profile rm " + name).join(", ") + " 명령으로 제거하세요." : "");
        case "renewal": return whose + "의 로그인을 지금 갱신하지 못했습니다. 네트워크를 확인하세요. 계속 실패하면 다시 로그인하세요.";
        case "limit": return whose + "의 한도를 모두 사용했습니다. 초기화된 뒤 다시 쓸 수 있습니다.";
    }
}
