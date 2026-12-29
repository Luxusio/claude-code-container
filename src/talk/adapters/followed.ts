import type { KeptPlace, KeptTalk } from "../domain/entry.js";

/** How often a conversation is read anew while its agent writes. */
const rest = 1000;
interface Followed { stamp: string; at: number; said: string; version: number; talk?: KeptTalk; going?: Promise<KeptTalk | undefined> }
/** Conversations that somebody looks at, of tools whose files CCC reads as a whole each time. */
export function followed(kept: {stamp(place: KeptPlace, id: string): Promise<string>; read(place: KeptPlace, id: string): Promise<KeptTalk | undefined>}, now = Date.now, most = 12) {
    const open = new Map<string,Followed>();
    return {
        async read(place: KeptPlace, id: string): Promise<(Omit<KeptTalk,"unanswered"> & {version: number}) | undefined> {
            const key = [place.runtime,place.environment,place.profile,id].join(" "), known = open.get(key) ?? {stamp:"",at:-Infinity,said:"",version:0};
            open.delete(key);
            open.set(key,known);
            for (const old of open.keys()) { if (open.size <= most) break; open.delete(old); }
            if (now() - known.at >= rest) {
                const stamp = await kept.stamp(place,id);
                if (stamp !== known.stamp) {
                    known.at = now();
                    // What is written while it is read changes the stamp once more.
                    known.going ??= kept.read(place,id).finally(() => { known.going = undefined; });
                    const talk = await known.going, said = JSON.stringify(talk ?? null);
                    known.stamp = stamp;
                    if (said !== known.said) { known.said = said; known.version++; known.talk = talk; }
                }
            }
            return known.talk && {entries:known.talk.entries,more:known.talk.more,missed:known.talk.missed,version:known.version};
        },
    };
}
