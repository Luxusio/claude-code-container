import type { z } from "zod";
import { identityOf, newIdentity, type Identity } from "../../computer/adapters/certificate.js";
import { computers, noComputers, ownKey } from "../../computer/adapters/records.js";
import { jsonStore } from "../adapters/json-store.js";

export const computerStore = () => jsonStore({file:"computer/computers.json",version:1,schema:computers,initial:noComputers});
export const identityStore = () => jsonStore({file:"computer/identity.json",version:1,schema:ownKey,initial:(): z.infer<typeof ownKey> => ({}),secrets:({own}) => own ? [own.key] : []});
/** Made once. With another key every connected computer would have to be connected again. */
export function ownIdentity(): Identity {
    const store = identityStore();
    const {key,certificate} = store.read().own ?? store.update(state => state.own ??= newIdentity());
    return identityOf(key,certificate);
}
export type ComputerStore = Pick<ReturnType<typeof computerStore>,"read" | "look" | "update">;
