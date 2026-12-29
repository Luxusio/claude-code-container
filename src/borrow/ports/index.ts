import type { Browser, Note, Planned, Step } from "../domain/index.js";

export interface View { address: string; title: string; /** Every place with its ref. */ text: string; picture?: Buffer; /** JPEG if nothing is said. */ pictureType?: string; /** The page waits for this answer and shows nothing else. */ dialog?: string; /** Of all that are open. */ tabs?: string[] }
/** Steps that belong to the page as it is now. */
export interface Plan { steps: Planned[]; /** Nothing of the user is where they happen, so nobody is asked. */ isFree?: boolean; pictures: Buffer[]; /** Of every picture. */ size: {width: number; height: number}; address: string;
    /** Carries them out. Stops at the first one whose place is not what it was. */
    run(): Promise<{done: number; stopped?: string}> }
/** Whether the user agreed to this place of a device: the site in a browser. Everything that shows or does something there asks it. */
export type May = (place: string) => boolean;
/** A browser that runs. */
export interface Running {
    open(address: string): Promise<void>;
    /** Whether the page in front is of this site, or only a part of it. */
    shows(site: string): "front" | "part" | undefined;
    see(tab?: number): Promise<View>;
    /** Throws `Unfit` with words for the agent if a step has no place on the page. */
    plan(steps: Step[]): Promise<Plan>;
    log(): string[] | Promise<string[]>;
    /** Of a copy of a file of the project. Only where apps can be installed. */
    install?(path: string): Promise<{app: string; started: boolean}>;
    close(): Promise<void>;
}
/** One sort of device with the user's accounts: how its places are called, and what the agent reads about it. */
export interface Kind {
    /** As the agent calls it. */
    name: string;
    /** What the user agrees to, written in one way. */
    exact(address: string): string;
    /** Undefined for an address that nobody can agree to. */
    placeOf(address: string): string | undefined;
    /** What to ask for so that this place is shown. */
    addressOf(place: string): string;
    wrongAddress: string;
    /** There is none yet. What the agent tells the user. */
    missing: string;
    /** The user has it open themselves. */
    inUse: string;
}
/** The agent can do something about it. */
export class Unfit extends Error {}
/** The device shows a place that the user has not agreed to. Only its name may be told. */
export class Elsewhere extends Unfit { constructor(readonly place: string, readonly tabs?: string[], first = "") { super(first + "It is now at " + place + ", which the user has not agreed to. Nothing of it is shown."); } }

/** Something of the user that can be lent. */
export type Lendable = Pick<Browser,"id" | "name" | "agreed"> & {address?: string};
/** Beyond the one address: every address of its site in this loan, or this address in every loan of the project. */
export type Keep = "site" | "project";
export interface LoanPorts {
    browsers(): Lendable[];
    agree(browser: string, project: string, address: string): void;
    /** Whether a window has its folder open, such as the one in which the user signs in. */
    inUse(browser: string): Promise<boolean>;
    /** `gone`: the user closed it, or it ended by itself. */
    start(browser: string, may: May, gone: () => void): Promise<Running>;
    /** Shows a card in the session. False: nobody can be asked now. */
    ask(of: Holder, id: string, tool: string, about: Record<string,string>, decided: (allow: boolean, keep?: Keep) => void): boolean;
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

export interface Screen { /** The app in front. */ app: string; text: string; picture: Buffer }
/** A clean device that is thrown away afterwards, so an agent may do anything with it. */
export interface Device {
    see(): Promise<Screen>;
    act(steps: Step[]): Promise<{done: number; stopped?: string}>;
    /** Of a file on this computer. Starts the app too. */
    install(path: string): Promise<{app: string; started: boolean}>;
    log(): Promise<string[]>;
    /** In the shell of the device. */
    run(command: string): Promise<string>;
    close(): Promise<void>;
}
export interface CleanPorts {
    /** `gone`: it ended by itself. `left`: nobody wants it any more. A start that fails or was left has nothing running afterwards. */
    start(gone: () => void, left: AbortSignal): Promise<Device>;
    /** What went wrong, and what the agent can tell the user to do about it. */
    explain(error: unknown): {why: string; next?: string};
    tell(of: Holder, text: string): void;
    note(note: Note): void;
    forget(session: string): void;
    changed(project: string): void;
    patience(signal: AbortSignal): Promise<void>;
    /** Runs `over` when nobody did anything for a long time. Returns how to call that off. */
    rest(over: () => void): () => void;
    report(error: unknown): void;
}
