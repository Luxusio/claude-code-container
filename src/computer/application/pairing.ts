import { codeLivesMs, newCode } from "../domain/index.js";

export interface PairingPorts {
    now(): number;
    pick(below: number): number;
    /** Resolves whether `proof` was made with this code by the computer `guest`, and what answers it. Slow on purpose. */
    check(code: string, guest: string, proof: string): Promise<string | undefined>;
}
/** So many tries wait at once: in all, and of one place. */
const mostWaiting = 64, mostOfPlace = 4;
interface Try { place: string; go(turn: boolean): void }
/** Whoever has one IPv6 address has a whole network of them. */
export function placeOf(address: string) {
    const [plain] = address.split("%"), [,four] = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(plain) ?? [];
    if (four || !plain.includes(":")) return four ?? plain;
    const [start,end] = plain.split("::"), first = start ? start.split(":") : [], last = end ? end.split(":") : [];
    const all = end === undefined ? first : [...first,...Array.from({length:Math.max(0,8 - first.length - last.length)},() => "0"),...last];
    return all.slice(0,4).map(part => parseInt(part,16).toString(16)).join(":");
}
/** The one code that lets another computer in. It exists only after the user asked for it on this computer, for one computer and a short time. */
export function createPairing({now,pick,check}: PairingPorts) {
    // Numbers go on after a new start of CCC. A page that is still open then knows that its code is over.
    let current: {code: string; number: number; until: number} | undefined, made = now(), checking = false;
    const valid = () => current && current.until > now() ? current : undefined;
    /** One try after the other. So few fit into the life of a code that nobody finds one of 31^8, and no wrong one has to end a code: then anybody in
     *  the network could keep the user from connecting. For the same reason chance decides who is next and who has to ask again, first between the
     *  places and then within one: whoever sends many tries does not get in front of the user. */
    let waiting: Try[] = [];
    const any = <T>(list: T[]) => list[pick(list.length)];
    const without = (one: Try) => { waiting = waiting.filter(t => t !== one); };
    function next() {
        if (checking || !waiting.length) return;
        const place = any([...new Set(waiting.map(t => t.place))]), one = any(waiting.filter(t => t.place === place));
        without(one);
        checking = true;
        one.go(true);
    }
    const turn = (place: string, gone?: AbortSignal) => new Promise<boolean>(go => {
        const one: Try = {place,go}, same = waiting.filter(t => t.place === place);
        const instead = same.length >= mostOfPlace ? any(same) : waiting.length >= mostWaiting ? any(waiting) : undefined;
        if (instead) { without(instead); instead.go(false); }
        waiting.push(one);
        gone?.addEventListener("abort",() => { without(one); go(false); },{once:true});
        next();
    });
    return {
        /** The code that counts now, or a new one. */
        code() {
            const {code,until,number} = current = valid() ?? {code:newCode(pick),number:++made,until:now() + codeLivesMs};
            return {code,until,number};
        },
        /** The number of the last code that no longer counts. */
        over:() => valid() ? made - 1 : made,
        close() { current = undefined; },
        /** Undefined: no code counts now. `answer` is missing for a wrong one. `busy`: too many try, and this one may ask again. `from`: the address where
         *  the question comes from. `gone`: nobody waits for the answer any more, so it must not use up the code. */
        async enter(guest: string, proof: string, from: string, gone?: AbortSignal): Promise<{answer?: string} | "busy" | undefined> {
            if (!valid() || gone?.aborted) return undefined;
            if (!await turn(placeOf(from),gone)) return "busy";
            try {
                const asked = valid();
                if (!asked || gone?.aborted) return undefined;
                const answer = await check(asked.code,guest,proof);
                // It may have been closed meanwhile.
                if (answer === undefined || current !== asked || gone?.aborted) return {};
                current = undefined;
                return {answer};
            } finally { checking = false; next(); }
        },
    };
}
