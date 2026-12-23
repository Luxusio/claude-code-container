import type { CccError } from "../../failure/domain/index.js";
import type { Described, Manifest, SettingValue, SourceFile, State, Version } from "../domain/index.js";
import type { Host, HostEvents, Stored } from "./host.js";

export interface Copies {
    /** Stores a private copy named by its content. */
    save(extension: string, files: SourceFile[]): Promise<string>;
    /** Without a revision: all copies and the data of the extension. */
    remove(extension: string, revision?: string): Promise<void>;
}
export interface Registration { kind: string; id: string; value: unknown }
export interface LifecyclePorts {
    store: {read(): State; update<R>(change: (state: State) => R): R};
    secrets: {read(extension: string): Record<string,string>; update(extension: string, change: Record<string,string | null>): void; remove(extension: string): void};
    copies: Copies;
    parse(files: SourceFile[]): Manifest;
    open(extension: string, version: Version, settings: Stored, events: HostEvents): Host;
    /** Turns descriptions into objects that call the host. */
    bind(extension: string, version: Version, items: Described[], host: Host): Registration[];
    /** Follow a connected folder. Undefined stops it. */
    follow(extension: string, path: string | undefined): void;
    /** Ends all of them for good. */
    unfollow(): void;
    now(): number;
    changed(extension: string): void;
    report(error: unknown): void;
    /** The known cause of an exception that arose in CCC itself, such as a full disk. */
    foreseen(error: unknown): CccError | undefined;
}
export type Values = Record<string,SettingValue>;
