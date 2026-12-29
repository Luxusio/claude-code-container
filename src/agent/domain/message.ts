/** `queued`: CCC holds it. `received`: the runtime took it, which says nothing about the model.
 *  `processed` and `failed` exist only because the receiver said so. `undeliverable`: it was never handed over.
 *  `unconfirmed`: the runtime fetched it without a confirmation, and now nobody will ask again. */
export type MessageState = "queued" | "received" | "processed" | "failed" | "undeliverable" | "unconfirmed";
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
/** What a receiver gets to see. */
export interface Delivered { id: string; from: string; /** Of a sender that works in another project. */ project?: string; text: string; repeated?: true }

/** The sender that stands for the user. Session IDs are UUIDs, so no session can be called this. */
export const operator = "operator";
/** The user's main agent. What it writes is a task, but not the word of the user. */
export const mainAgent = "main-agent";
/** With these words CCC begins a turn of an idle session, because messages wait there. They are no words of the user. */
export const wakingWords = "CCC delivered a message to this session. It came with this prompt. Act on it.";
/** CCC itself, when it tells the main session of a project what its threads did. */
export const reporter = "ccc";
/** CCC's own notice that a child ended. Its ID is that of the child, so the same end is told once. Senders cannot choose such an ID. */
export const endOf = (child: string) => "ended:" + child;
export const isEnd = (id: string) => id.startsWith("ended:");
/** The user's answer to a question. The agent knows the ID of its question, so that alone must not be the ID of the answer. Reserved like the above. */
export const answerTo = (question: string) => "answer:" + question;
export const isAnswer = (id: string) => id.startsWith("answer:");
export const isReserved = (id: string) => isEnd(id) || isAnswer(id);

export const maximumText = 8192;
/** First input of a session or of work that another part of CCC starts. */
export const maximumPrompt = 32768;
/** A question to other AIs, with room for what CCC adds. The user may hand on several pages of requirements. */
export const maximumQuestion = 30_000;
/** Windows takes about 32,000 characters for a program with everything it is given, and less where the way leads into a container. */
export const maximumQuestionOnWindows = 20_000;
/** Waiting for one receiver. The user has the same room again, which no session can take. */
export const maximumWaiting = 32;
/** Waiting from one session for one receiver. */
export const maximumFromOne = 8;
/** Texts of one session that wait anywhere, also in other projects. */
export const maximumSent = 65536;
/** Texts of all sessions that wait for sessions of one project. The user has the same room again. */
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
