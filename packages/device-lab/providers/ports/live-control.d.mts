import type { LiveInput } from '../domain/live-control.mjs';

export interface LiveSize { width: number; height: number }
/** One changed area of the screen, in the pixels that input uses. The picture itself can have more or fewer pixels. */
export interface LiveFrame {
    x: number;
    y: number;
    width: number;
    height: number;
    screen: LiveSize;
    mime: 'image/png' | 'image/jpeg';
    data: Uint8Array;
}
/** What is at a spot, for telling the agent about it. Its text comes from the app and is not an instruction. */
export interface LiveSpot { role: string; name: string; address: string }
/** A question that the app shows outside of its picture and that stops it until somebody answers. */
export interface LiveQuestion { kind: 'alert' | 'confirm' | 'prompt' | 'beforeunload'; message: string; value: string }
export interface LiveSignals {
    /** The picture differs from the last capture. */
    changed(): void;
    /** The app asks something, or null when the question is gone. */
    asks(question: LiveQuestion | null): void;
    /** The source ended by itself. */
    ended(reason: string): void;
}
/**
 * One kind of screen: the display of a container, a browser, a simulator or another computer.
 * A source holds no policy. Order, held keys and the rate of pictures belong to the application.
 */
export interface LiveSource {
    readonly kind: string;
    start(signals: LiveSignals): Promise<LiveSize>;
    /** Returns what changed since the last call, or null when nothing did. */
    capture(): Promise<LiveFrame | null>;
    /** Resolves when the screen has taken the input, or when the input led to a question. */
    input(input: LiveInput): Promise<void>;
    /** Only for a source that asks questions. */
    answer?(accept: boolean, text: string): Promise<void>;
    /** Only for a source that can change the size of its screen. */
    resize?(size: LiveSize): Promise<void>;
    /** Only for a source that knows its elements. */
    inspect?(x: number, y: number): Promise<LiveSpot | null>;
    stop(): Promise<void>;
}
export type LiveEvent =
    | { type: 'ready'; kind: string; width: number; height: number; resize: boolean; inspect: boolean }
    | { type: 'refused'; reason: 'invalid' | 'unsupported' | 'outside' | 'busy' | 'failed'; request: string }
    | { type: 'question'; question: LiveQuestion | null }
    | { type: 'spot'; id: number; spot: LiveSpot | null }
    | { type: 'ended'; reason: string };
export interface LiveViewer {
    event(event: LiveEvent): void;
    frame(number: number, frame: LiveFrame): void;
}
export interface LiveControl {
    start(): Promise<void>;
    receive(value: unknown): void;
    /** Lets go of every held key and button, then stops the source. */
    stop(reason: string): Promise<void>;
}
