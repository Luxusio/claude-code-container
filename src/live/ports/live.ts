import type { LiveScreen, NoScreens } from "../domain/live.js";

/** What the connection to a screen reports. */
export interface LiveSignals {
    event(event: Record<string,unknown> & {type: string}): void;
    picture(number: number, picture: Record<string,unknown>, data: Buffer): void;
    /** The connection is gone. Nothing follows. */
    closed(): void;
}
export interface LiveLink { send(request: object): void; close(): void }
export interface LivePorts<Place> {
    /** The place where a running session of this project works. Nothing if it runs without a container. Throws if there is no such session. */
    place(project: string, session: string): Promise<Place | undefined>;
    list(place: Place): Promise<LiveScreen[] | NoScreens>;
    connect(place: Place, screen: string, signals: LiveSignals): LiveLink;
    /** Names one screen everywhere, so that only one person uses it at a time. */
    name(place: Place, screen: string): string;
    id(): string;
    later(milliseconds: number, run: () => void): () => void;
    refuse(code: "ended" | "not-found" | "timeout", message: string): Error;
}
