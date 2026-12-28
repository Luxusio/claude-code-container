import type { Browser, Note, Planned, Step } from "../domain/index.js";

export interface View { address: string; title: string; /** Every place with its ref. */ text: string; picture?: Buffer; /** The page waits for this answer and shows nothing else. */ dialog?: string; /** Of the open tabs, this one first. */ tabs?: string[] }
/** Steps that belong to the page as it is now. */
export interface Plan { steps: Planned[]; pictures: Buffer[]; /** Of every picture. */ size: {width: number; height: number}; address: string;
    /** Carries them out. Stops at the first one whose place is not what it was. */
    run(): Promise<{done: number; stopped?: string}> }
/** A browser that runs. */
export interface Running {
    open(address: string): Promise<void>;
    see(tab?: number): Promise<View>;
    /** Throws `Unfit` with words for the agent if a step has no place on the page. */
    plan(steps: Step[]): Promise<Plan>;
    log(): string[];
    close(): Promise<void>;
}
/** The agent can do something about it. */
export class Unfit extends Error {}

export interface LoanPorts {
    browsers(): Browser[];
    agree(browser: string, project: string, site: string): void;
    /** Whether a window has its folder open, such as the one in which the user signs in. */
    inUse(browser: string): Promise<boolean>;
    /** `gone`: the user closed it, or it ended by itself. */
    start(browser: string, gone: () => void): Promise<Running>;
    /** Shows a card in the session. False: nobody can be asked now. */
    ask(of: Holder, id: string, tool: string, about: Record<string,string>, decided: (allow: boolean, keep: boolean) => void): boolean;
    withdraw(of: Holder, id: string): void;
    tell(of: Holder, text: string, id: string): void;
    note(note: Note): void;
    forget(session: string): void;
    changed(project: string): void;
    id(): string;
    /** How long an agent waits for the user before it goes on without the answer. */
    patience(signal: AbortSignal): Promise<void>;
    report(error: unknown): void;
}
/** `local`: it runs on the computer without a container, so it could also use the browser without CCC. */
export interface Holder { project: string; session: string; local: boolean }
