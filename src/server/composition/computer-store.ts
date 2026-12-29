import type { z } from "zod";
import { identityOf, newIdentity, type Identity } from "../../computer/adapters/certificate.js";
import { computers, noComputers, ownKey, type SavedHost, type SavedLeaving } from "../../computer/adapters/records.js";
import { jsonStore } from "../adapters/json-store.js";

/** Only fields that may be missing were added since then. */
const added = (content: unknown) => content;
export const computerStore = () => jsonStore({file:"computer/computers.json",version:2,migrate:added,schema:computers,initial:noComputers});
export const identityStore = () => jsonStore({file:"computer/identity.json",version:2,migrate:added,schema:ownKey,initial:(): z.infer<typeof ownKey> => ({at:{},leaving:[]}),secrets:({own,at,leaving}) => [...(own ? [own.key] : []),...Object.values(at).map(k => k.key),...leaving.map(k => k.key)]});
export interface Keys { own(): Identity; at(host: string): Identity | undefined; keep(host: string, identity: Identity): void;
    /** It is not used any more, and only kept to say so to that computer, which was last seen there. */
    leave(host: string, at: Pick<SavedHost,"address" | "machine">): void;
    leaving(): SavedLeaving[]; /** That computer knows it now, or nobody waits for that any more. */ left(key: string): void }
export function computerKeys(): Keys {
    const store = identityStore(), of = (saved: {key: string; certificate: string} | undefined) => saved && identityOf(saved.key,saved.certificate);
    return {
        /** Made once. With another key every computer that uses this one would have to be connected again. */
        own:() => of(store.read().own ?? store.update(state => state.own ??= bare(newIdentity())))!,
        at:host => of(store.read().at[host]),
        keep(host,identity) { store.update(state => { state.at[host] = bare(identity); }); },
        leave(host,{address,machine}) { store.update(state => {
            const {[host]:own,...others} = state.at;
            state.at = others;
            if (own) state.leaving = [...state.leaving.slice(-99),{...own,host,address,...(machine === undefined ? {} : {machine}),since:Date.now()}];
        }); },
        leaving:() => store.read().leaving,
        left(key) { store.update(state => { state.leaving = state.leaving.filter(l => l.key !== key); }); },
    };
}
const bare = ({key,certificate}: Identity) => ({key,certificate});
export type ComputerStore = Pick<ReturnType<typeof computerStore>,"read" | "look" | "update">;
