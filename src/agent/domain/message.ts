/** `queued`: CCC holds it. `received`: the runtime took it, which says nothing about the model.
 *  `processed` and `failed` exist only because the receiver said so. */
export type MessageState = "queued" | "received" | "processed" | "failed" | "undeliverable";
export type Undeliverable = "ended" | "unlinked" | "expired" | "lost";

export interface Message {
    /** Chosen by the sender, so a repeated send is recognised. */
    id: string;
    /** A session, or `operator` for the user. */
    from: string;
    to: string;
    state: MessageState;
    reason?: Undeliverable;
    at: number;
    changed: number;
    /** Tells a repetition from a different message under the same ID, once the text is gone. */
    meaning: string;
    /** Given to the runtime at least once without a confirmation. */
    handed?: boolean;
    /** In memory only. The queue file holds it just while the message is queued. */
    text?: string;
}
export type SavedMessage = Omit<Message, "text">;

export const maximumText = 8192;
export const maximumWaiting = 32;
/** All texts that wait in one project. */
export const maximumStored = 262144;
/** Finished ones beyond this are forgotten, and with them the protection against a repetition. */
export const maximumRecords = 500;
/** Long enough for a weekend. */
export const lifetime = 3 * 24 * 60 * 60 * 1000;
export const validId = (id: string) => /^[\w.:-]{1,128}$/.test(id);

/** Recognises an accidental mismatch. Not a secret and not a signature. */
export function fingerprint(...parts: string[]) {
    let a = 0xdeadbeef, b = 0x41c6ce57;
    for (const char of JSON.stringify(parts)) {
        const code = char.codePointAt(0)!;
        a = Math.imul(a ^ code,2654435761);
        b = Math.imul(b ^ code,1597334677);
    }
    a = Math.imul(a ^ a >>> 16,2246822507) ^ Math.imul(b ^ b >>> 13,3266489909);
    b = Math.imul(b ^ b >>> 16,2246822507) ^ Math.imul(a ^ a >>> 13,3266489909);
    return (b >>> 0).toString(16).padStart(8,"0") + (a >>> 0).toString(16).padStart(8,"0");
}
