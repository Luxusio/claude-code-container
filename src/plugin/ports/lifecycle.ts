import type { CccError } from "../../failure/domain/index.js";
import type { Described, Plugin, SettingValue, SourceFile, State, Version } from "../domain/index.js";
import type { Host, HostEvents, Stored } from "./host.js";

export interface Copies {
    /** Stores a private copy named by its content. */
    save(plugin: string, files: SourceFile[]): Promise<string>;
    /** Without a revision: all copies and the data of the plugin. */
    remove(plugin: string, revision?: string): Promise<void>;
}
export interface Registration { kind: string; id: string; value: unknown }
export interface LifecyclePorts {
    store: {read(): State; update<R>(change: (state: State) => R): R};
    secrets: {read(plugin: string): Record<string,string>; update(plugin: string, change: Record<string,string | null>): void; remove(plugin: string): void};
    copies: Copies;
    parse(files: SourceFile[]): Plugin;
    open(plugin: string, version: Version, settings: Stored, events: HostEvents): Host;
    /** Turns descriptions into objects that call the host. */
    bind(plugin: string, version: Version, items: Described[], host: Host): Registration[];
    /** Another version is active, or none, or its settings or projects changed. Resolves when servers of the one before are gone. */
    settle(plugin: string): Promise<void>;
    /** Follow a connected folder. Undefined stops it. */
    follow(plugin: string, path: string | undefined): void;
    /** Where a connected folder is now, if it came with an earlier CCC. */
    located(plugin: string, path: string): string;
    /** Whether a container has or had this folder, so that programs in it could change the files. Undefined: nobody knows, now or for the
     *  time since `from`. */
    contained(path: string, from: number): Promise<boolean | undefined>;
    /** Ends all of them for good. */
    unfollow(): void;
    now(): number;
    /** Waits before a version that the user confirmed is started again after its start failed. */
    restart: readonly number[];
    later(ms: number, run: () => void): void;
    changed(plugin: string): void;
    report(error: unknown): void;
    /** The known cause of an exception that arose in CCC itself, such as a full disk. */
    foreseen(error: unknown): CccError | undefined;
}
export type Values = Record<string,SettingValue>;
