import type { ActivityState } from "../domain/activity.js";
import type { Field, Report, SkillCall } from "../domain/assignment.js";
import type { Message, SavedMessage } from "../domain/message.js";
import type { Beginning, Place, Provider, Session } from "../domain/session.js";

/** `undefined` means that nobody can tell whether the job finished. */
/** `conversation`: the one it had, as far as its CLI names it. */
export type Finish = (ok: boolean | undefined, result: string, conversation?: string) => void;

/** A child with a terminal of its own. */
export interface TerminalRequest { parent?: string; provider: Provider; environment?: string; task: string; requestId: string; origin: NonNullable<Beginning["origin"]>;
    /** Set for work of CCC itself. */ work?: WorkPlace }
/** Facts for the page. Never a text. */
export type AgentFact = {kind: "message"} & Pick<SavedMessage, "id" | "from" | "to" | "state"> | {kind: "session"; id: string}
    | {kind: "activity"; id: string; state: ActivityState};

/** Where work without a parent runs. */
export interface WorkPlace extends Place { account?: string; /** Only a name for the user. */ title?: string;
    /** What the agent has to report besides its answer. */ fields?: Field[];
    /** The task is the input of this skill. */ skill?: SkillCall;
    /** The ended session whose conversation goes on. */ continues?: string;
    /** The user wrote the task on the page. */ said?: boolean;
    /** Only an answer is wanted, whatever the CLI: it runs without a terminal, may change no files, and whoever asked shows its end. */ answers?: {/** Goes on in this conversation of its CLI. */ conversation?: string} }
export interface LaunchRequest { id?: string; work?: WorkPlace; origin: NonNullable<Beginning["origin"]> }

/** What the coordinator of one project does for those of the user's other projects. Each project keeps the messages to its own sessions
 *  and its own side of a link, so both sides have to name each other before anything goes through. */
export interface Gate {
    session(id: string): Readonly<Pick<Session, "id" | "provider" | "phase" | "peers" | "job">> | undefined;
    deliver(from: string, to: string, text: string, messageId: string): Message;
    /** What a session of another project sent to sessions of this one. */
    sentBy(from: string): Message[];
    /** Adds this side of a link. False: it is not stored yet. */
    join(id: string, peer: string): boolean;
    /** Removes this side. `withdraw`: also what the other session sent and this one has not read. False: that is not stored yet. */
    part(id: string, peer: string, withdraw: boolean): boolean;
}
export interface Neighbour { name(): string; gate: Gate }

export interface AgentHost {
    id(): string;
    now(): number;
    launch(id: string, provider: Provider, prompt: string, finish: Finish, parent?: string, environment?: string, request?: LaunchRequest): () => void;
    /** The environment of new work, for a parent whose place is not registered here, such as a shell. Throws if nobody knows where that works. */
    place?(parent?: string, wanted?: string): Promise<string>;
    /** Throws if the project takes no new work now. Asked before anything is registered, so every kind of child is refused alike. */
    checkProject?(): void;
    /** Follow a job that an earlier server launched. */
    resume?(id: string, provider: Provider, finish: Finish): () => void;
    /** Opens a terminal and returns its session, which is registered by then. */
    terminal?(request: TerminalRequest): Promise<string>;
    /** Tells the user that something waits. Never types into the terminal. */
    notify(id: string): void;
    /** Saves relations and message states. `false`: that failed and is tried again later, so whoever asked must not hear yet that something was kept. */
    changed?(): unknown;
    /** Replaces the stored texts by those that still wait. Throws if they could not be stored. */
    keep?(texts: {id: string; text: string}[]): void;
    fact?(fact: AgentFact): void;
    /** The coordinators of the user's other projects that can store something now. */
    others?(): Neighbour[];
    /** Ends the process of a session. Its end is heard like any other. */
    stop?(id: string): void;
    /** `keep` throws if the report could not be stored. `read` throws if it cannot be read. `give` and `given`: the input of a task, the same way, until its report. */
    reports?: {give(id: string, input: string): void; given(id: string): string | undefined; keep(id: string, report: Report): void; read(id: string): Report | undefined; drop(id: string): void};
}
