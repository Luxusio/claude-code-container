import type { z } from "zod";
import { identityOf, newIdentity, type Identity } from "../../computer/adapters/certificate.js";
import { computers, noComputers, ownKey } from "../../computer/adapters/records.js";
import { jsonStore } from "../adapters/json-store.js";

export const computerStore = () => jsonStore({file:"computer/computers.json",version:1,schema:computers,initial:noComputers});
export const identityStore = () => jsonStore({file:"computer/identity.json",version:1,schema:ownKey,initial:(): z.infer<typeof ownKey> => ({at:{}}),secrets:({own,at}) => [...(own ? [own.key] : []),...Object.values(at).map(k => k.key)]});
export interface Keys { own(): Identity; at(host: string): Identity | undefined; /** Without `identity` it is forgotten. */ keep(host: string, identity?: Identity): void }
export function computerKeys(): Keys {
    const store = identityStore(), of = (saved: {key: string; certificate: string} | undefined) => saved && identityOf(saved.key,saved.certificate);
    return {
        /** Made once. With another key every computer that uses this one would have to be connected again. */
        own:() => of(store.read().own ?? store.update(state => state.own ??= bare(newIdentity())))!,
        at:host => of(store.read().at[host]),
        keep(host,identity) { store.update(state => { if (identity) state.at[host] = bare(identity); else delete state.at[host]; }); },
    };
}
const bare = ({key,certificate}: Identity) => ({key,certificate});
export type ComputerStore = Pick<ReturnType<typeof computerStore>,"read" | "look" | "update">;
