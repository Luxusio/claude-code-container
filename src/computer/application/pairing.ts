import { codeLivesMs, newCode } from "../domain/index.js";

export interface PairingPorts {
    now(): number;
    pick(below: number): number;
    /** Resolves whether `proof` was made with this code by the computer `guest`, and what answers it. Slow on purpose. */
    check(code: string, guest: string, proof: string): Promise<string | undefined>;
}
/** The one code that lets another computer in. It exists only after the user asked for it on this computer, for one computer and a short time. */
export function createPairing({now,pick,check}: PairingPorts) {
    let current: {code: string; number: number; until: number} | undefined, made = 0;
    const valid = () => current && current.until > now() ? current : undefined;
    /** One try after the other, and one of each address. So few tries fit into the life of a code that nobody finds one of 31^8, and no wrong
     *  one has to end a code: then anybody in the network could keep the user from connecting. */
    const trying = new Set<string>();
    let last: Promise<unknown> = Promise.resolve();
    return {
        /** The code that counts now, or a new one. */
        code() {
            const {code,until,number} = current = valid() ?? {code:newCode(pick),number:++made,until:now() + codeLivesMs};
            return {code,until,number};
        },
        /** The number of the last code that no longer counts. */
        over:() => valid() ? made - 1 : made,
        close() { current = undefined; },
        /** Undefined: no code counts now. `answer` is missing for a wrong one. `from`: the address where the question comes from. */
        async enter(guest: string, proof: string, from: string): Promise<{answer?: string} | "busy" | undefined> {
            if (!valid()) return undefined;
            if (trying.has(from)) return "busy";
            trying.add(from);
            const before = last;
            let done = () => { /* set below */ };
            last = new Promise<void>(resolve => { done = resolve; });
            try {
                await before;
                const asked = valid();
                if (!asked) return undefined;
                const answer = await check(asked.code,guest,proof);
                // It may have been closed meanwhile.
                if (answer === undefined || current !== asked) return {};
                current = undefined;
                return {answer};
            } finally { trying.delete(from); done(); }
        },
    };
}
