import type { IncomingHttpHeaders } from "node:http";
import type { ZodType } from "zod";
import type { Registry } from "../../agent/application/registry.js";
import type { Projects } from "../../project/application/projects.js";
import type { OwnerClient } from "../../terminal/adapters/owner-client.js";
import type { Events } from "../application/events.js";
import type { Operations } from "../application/operations.js";
import type { Sessions } from "../composition/sessions.js";
import type { Services } from "./services.js";

/** One request of the web page. Its input is validated before `run` is called. */
export interface Action { input: ZodType; run(input: never): unknown }
export const action = <T>(input: ZodType<T>, run: (input: T) => unknown): Action => ({input,run:run as Action["run"]});

/** This server process. Only src/system ends or replaces it. */
export interface ServerControl {
    id: string;
    release: string;
    startedAt: number;
    /** Path of the ccc command that runs. */
    entry: string;
    /** Ends this server and starts the installed one. Sessions continue. */
    replace(): void;
    /** Ends this server. Sessions continue. */
    end(): void;
}
/** What the agents of one hosted project report, and how an answer of the user reaches them. */
export interface AgentReports { project: string; registry: Pick<Registry, "list" | "notifications" | "restore" | "respond" | "result" | "watch" | "exchanges" | "delivery"> }

/** Everything a feature may use. No keys, no database, no process handles. */
export interface FeatureContext {
    projects: Projects;
    owner: OwnerClient;
    sessions: Sessions;
    /** Projects whose agents this server coordinates. Projects of an earlier CCC server are missing. */
    agents?(): AgentReports[];
    events: Events;
    operations: Operations;
    /** Other features. Read a service when you need it, not while your feature is created. */
    services: Services;
    server: ServerControl;
    /** Asks every feature before a folder is taken from a project. Throws the first refusal. Disconnects nothing. */
    beforeDisconnect?(project: string, checkout: string): Promise<void>;
    /** Keeps sessions from starting in a folder that is about to be removed, until the returned function is called. Throws
     *  while one is starting. Look at the list of sessions afterwards: it then shows every session of this folder. */
    holdFolder?(project: string, checkout: string): () => void;
    /** Address of this server for webhooks of this computer, without the private page key. */
    origin(): string;
    /** Reports a background problem without failing the server. */
    report(error: unknown): void;
}
/** A request of a program, not of the page. The feature checks who sent it. */
export interface HookRequest { path: string; headers: IncomingHttpHeaders; body: Buffer }
export interface Feature {
    /** Action names start with the feature's own prefix, for example `gitCommit`. */
    actions?: Record<string,Action>;
    /** Answers `POST <origin>/hooks/<name>/<path>`. Requests of a browser never get here. */
    hooks?: Record<string,(request: HookRequest) => Promise<{status: number; body: unknown}>>;
    /** The user disconnects a folder from its project. Throw to refuse while something of this feature still runs there. */
    beforeDisconnect?(project: string, checkout: string): Promise<void>;
    /** Called once all features exist. Recover saved work here. */
    start?(): Promise<void> | void;
    /** This server ends. Sessions and external work continue. */
    stop?(): Promise<void> | void;
}
/** One rule for every way to take a folder from a project: the page, a removed working copy, a removed worktree. */
export async function askBeforeDisconnect(features: Feature[], project: string, checkout: string) {
    for (const feature of features) await feature.beforeDisconnect?.(project,checkout);
}
export type FeatureFactory = (context: FeatureContext) => Feature;
