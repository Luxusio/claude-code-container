import { kindOf } from "../../failure/domain/index.js";
import { isAutomatic } from "../domain/automatic.js";
import type { Picture, TerminalSize } from "../domain/screen.js";
import type { TerminalState } from "../domain/session.js";

export interface Reading {
    data: string;
    cursor: number;
    /** Something before `data` is no longer kept. */
    gap: boolean;
    picture?: Picture;
    /** Whether this window holds the input. */
    owner: boolean;
    lease?: number;
    sequence?: number;
    exited: boolean;
}
/** One session, as the process that holds its terminal offers it to this view. */
export interface HeldSession {
    read(after: number): Promise<Reading>;
    claim(): Promise<{lease: number}>;
    input(data: string, lease: number, sequence: number): Promise<unknown>;
    /** What became of an input without an answer. See `fence` of the terminal owner. */
    fence(lease: number, sequence: number): Promise<{lease?: number; arrived?: boolean}>;
    resize(size: TerminalSize, lease: number): Promise<unknown>;
    /** How it ended. */
    result(): Promise<{state: TerminalState; exitCode?: number}>;
}
/** The window of the user. */
export interface Window {
    size(): TerminalSize;
    /** Resolves when more may follow. */
    write(output: string): Promise<void>;
    pause(milliseconds: number): Promise<void>;
}
/** `ended`: by itself. `stopped`: somebody ended it elsewhere. `lost`: nobody holds its terminal any more. `left`: only this window went away. */
export type Outcome = {kind: "ended"; code: number} | {kind: "stopped"} | {kind: "lost"; error?: unknown} | {kind: "left"};

const largest = 16000, patience = 50, retryMs = 200;
const codeOf = (error: unknown) => (error as {code?: string} | undefined)?.code ?? "";
/** The first part of a text, without cutting a character in two. */
function partOf(text: string) {
    if (text.length <= largest) return text;
    return text.slice(0,/[\uD800-\uDBFF]/.test(text[largest - 1]) ? largest - 1 : largest);
}

/** Shows a session in a window that is not the only one. Whoever types has the input and decides the size, as the page does it. */
export function attached(session: HeldSession, view: Window) {
    /** Input of this window counts while it has a lease. The start of the session gave it the first one. */
    let lease: number | undefined = 1, sequence = 0, waiting = "", over = false, sending = false;
    let leave!: () => void;
    const left = new Promise<Outcome>(done => { leave = () => done({kind:"left"}); });

    async function take() {
        ({lease} = await session.claim());
        sequence = 0;
        await session.resize(view.size(),lease);
    }
    async function deliver(part: string) {
        const now = lease!;
        try {
            await session.input(part,now,++sequence);
            return true;
        } catch (error) {
            if (kindOf(codeOf(error)) === "unsure") {
                const {lease:next,arrived} = await session.fence(now,sequence);
                lease = next;
                sequence = 0;
                // Without an answer nobody knows, and typing it twice would be worse.
                return next === undefined || arrived === true;
            }
            lease = undefined;
            // Another window was faster. The user typed here, so it comes back.
            if (["not-owner","stale-lease"].includes(codeOf(error))) return false;
            throw error;
        }
    }
    async function send() {
        if (sending) return;
        sending = true;
        try {
            while (waiting && !over) {
                if (lease === undefined) {
                    // An answer of this terminal takes nothing from anyone.
                    if (isAutomatic(waiting)) { waiting = ""; break; }
                    await take();
                }
                const part = partOf(waiting);
                if (await deliver(part)) waiting = waiting.slice(part.length);
            }
        } catch {
            // The program ended, or its terminal is gone. The next reading says which.
            waiting = "";
        } finally { sending = false; }
    }
    async function follow(): Promise<Outcome> {
        for (let cursor = 0, failed = 0;;) {
            let reading: Reading;
            try { reading = await session.read(cursor); }
            catch (error) {
                // Reading again repeats nothing.
                if (["owner-absent","not-found"].includes(codeOf(error)) || ++failed > patience) return {kind:"lost",error};
                await view.pause(retryMs);
                continue;
            }
            if (over) return {kind:"left"};
            failed = 0;
            ({cursor} = reading);
            // While something is being sent, this answer may be older than the claim for it.
            if (!sending) {
                lease = reading.owner ? reading.lease : undefined;
                sequence = reading.sequence ?? 0;
            }
            const {picture,data,exited} = reading;
            if (picture) await view.write("\x1b[0m\x1b[H\x1b[2J" + picture.output);
            if (data) await view.write(data);
            if (!exited) continue;
            const {state,exitCode} = await session.result().catch(() => ({state:"lost" as const,exitCode:undefined}));
            if (state !== "exited") return {kind:"lost"};
            return exitCode === undefined ? {kind:"stopped"} : {kind:"ended",code:exitCode};
        }
    }
    return {
        type(data: string) {
            if (lease === undefined && !sending && isAutomatic(data)) return;
            waiting += data;
            void send();
        },
        resized() {
            if (lease !== undefined) void session.resize(view.size(),lease).catch(() => undefined);
        },
        /** This window goes away. The session goes on. */
        leave() {
            over = true;
            leave();
        },
        outcome:Promise.race([follow(),left]).finally(() => { over = true; }),
    };
}
export type Attached = ReturnType<typeof attached>;
