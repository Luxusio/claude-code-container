import type { SavedMessage } from "../domain/message.js";
import type { Provider } from "../domain/session.js";

/** `undefined` means that nobody can tell whether the job finished. */
export type Finish = (ok: boolean | undefined, result: string) => void;

/** A child with a terminal of its own. */
export interface TerminalRequest { parent?: string; provider: Provider; environment?: string; task: string; requestId: string }
/** Facts for the page. Never a text. */
export type AgentFact = {kind: "message"} & Pick<SavedMessage, "id" | "from" | "to" | "state"> | {kind: "session"; id: string};

/** Where work without a parent runs. IDs and names only. */
export interface WorkPlace { checkout?: string; checkouts?: string[]; folder?: string; profile?: string; account?: string }
export interface LaunchRequest { id?: string; work?: WorkPlace }

export interface AgentHost {
    id(): string;
    now(): number;
    launch(id: string, provider: Provider, prompt: string, finish: Finish, parent?: string, environment?: string, request?: LaunchRequest): () => void;
    /** Where work without a stated environment runs, for a parent that is not registered here, such as a shell. */
    place?(parent?: string): Promise<string>;
    /** Follow a job that an earlier server launched. */
    resume?(id: string, provider: Provider, finish: Finish): () => void;
    /** Opens a terminal and returns its session, which is registered by then. */
    terminal?(request: TerminalRequest): Promise<string>;
    /** Tells the user that something waits. Never types into the terminal. */
    notify(id: string): void;
    /** Saves relations and message states. */
    changed?(): void;
    /** Replaces the stored texts by those that still wait. Throws if they could not be stored. */
    keep?(texts: {id: string; text: string}[]): void;
    fact?(fact: AgentFact): void;
}
