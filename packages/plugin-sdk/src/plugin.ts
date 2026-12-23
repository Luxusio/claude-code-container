import type { Provided } from "./contributions.js";
import type { CoreCall } from "./operations.js";

/** What CCC does for the `main` of a plugin. The code itself runs with the rights of the user. */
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

/** What `activate` gets. */
export interface PluginContext {
    readonly plugin: {name: string; version: string};
    /** The `settings` of `plugin.json` with their present values, defaults and secrets. Read them when needed: they can change. */
    readonly settings: Readonly<Record<string, unknown>>;
    onSettings(listener: (settings: Readonly<Record<string, unknown>>) => void): () => void;
    /** Only kinds named in `provides`. Returns the removal. Everything is removed when the plugin is turned off. */
    register<K extends keyof Provided>(kind: K, contribution: Provided[K]): () => void;
    /** Requests to CCC. The server checks the granted permissions on each call. */
    readonly call: CoreCall;
    /** Aborted when this version ends. */
    readonly signal: AbortSignal;
}
/** Exports of `main`. */
export interface PluginModule {
    activate(context: PluginContext): void | Promise<void>;
    deactivate?(): void | Promise<void>;
}
