import { codeLivesMs, codeTries, newCode } from "../domain/index.js";

export interface PairingPorts {
    now(): number;
    pick(below: number): number;
    /** Resolves whether `proof` was made with this code by the computer `guest`, and what answers it. */
    check(code: string, guest: string, proof: string): Promise<string | undefined>;
}
/** The one code that lets another computer in. It exists only after the user asked for it on this computer, for one computer and a short time. */
export function createPairing({now,pick,check}: PairingPorts) {
    let current: {code: string; until: number; tries: number} | undefined;
    const valid = () => current && current.until > now() && current.tries < codeTries ? current : undefined;
    return {
        /** The code that counts now, or a new one. */
        code() {
            const {code,until} = current = valid() ?? {code:newCode(pick),until:now() + codeLivesMs,tries:0};
            return {code,until};
        },
        close() { current = undefined; },
        /** Undefined: no code counts now. `answer` is missing for a wrong one. */
        async enter(guest: string, proof: string): Promise<{answer?: string} | undefined> {
            const asked = valid();
            if (!asked) return undefined;
            // Counted before the slow part, so that many at once are not more tries.
            asked.tries++;
            const answer = await check(asked.code,guest,proof);
            // Another computer may have used it meanwhile.
            if (answer === undefined || current !== asked) return {};
            current = undefined;
            return {answer};
        },
    };
}
