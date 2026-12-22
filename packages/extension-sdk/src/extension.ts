import type { Contributions, Setting } from "./contributions.js";
import type { CoreCall } from "./operations.js";

/** The minor version grows with additions, the major version with breaking changes. */
export const sdkVersion = "1.0";
export const manifestFile = "ccc-extension.json";

/** What the core lets an extension do for it. The code itself runs with the rights of the user. */
export type Permission =
    /** `projects.list` */
    | "project.read"
    /** `sessions.list` */
    | "session.read"
    /** Session listeners for `session.*` */
    | "session.events"
    /** `sessions.start`, also with a first input for Claude or Codex in `prompt`, and further folders in `checkouts` */
    | "session.start"
    /** Runtimes and environments */
    | "session.provide"
    /** `git.summary` and listeners for `git.*` */
    | "git.read"
    /** `notices.raise` */
    | "notice.write"
    /** `automations.start` */
    | "automation.start";

/** Content of `ccc-extension.json`. */
export interface ExtensionManifest {
    manifest: 1;
    /** Lower case with dots or dashes, for example `example.issue-notes`. */
    id: string;
    name: string;
    description?: string;
    version: string;
    /** Lowest SDK version it needs, such as `1.0`. */
    sdk: string;
    /** ES module inside the extension folder. It is loaded in its own process. */
    main: string;
    /** Only these kinds can be registered. */
    capabilities: (keyof Contributions)[];
    permissions: Permission[];
    /** Read operations of the core that pages of this extension may use, for example `sessions.list`. */
    queries?: string[];
    platforms?: ("darwin" | "linux" | "win32")[];
}

export interface ExtensionContext {
    readonly extension: {id: string; version: string};
    /** Current values with defaults and secrets, of settings that are registered. Read them when needed: they can change. */
    readonly settings: Readonly<Record<string, unknown>>;
    onSettings(listener: (settings: Readonly<Record<string, unknown>>) => void): () => void;
    /** Returns the removal. Everything is removed when the extension is disabled. The `key` of a setting is its ID. */
    register<K extends keyof Contributions>(kind: K, contribution: K extends "settings" ? Setting : Contributions[K]): () => void;
    /** Core operations. The server checks the granted permissions on each call. */
    readonly call: CoreCall;
    /** Aborted when this version ends. */
    readonly signal: AbortSignal;
}
/** Exports of the main module. */
export interface ExtensionModule {
    activate(context: ExtensionContext): void | Promise<void>;
    deactivate?(): void | Promise<void>;
}
