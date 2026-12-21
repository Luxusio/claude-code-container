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

/** What the agents of one hosted project report, and how an answer of the user reaches them. */
export interface AgentReports { project: string; registry: Pick<Registry, "list" | "notifications" | "restore" | "respond" | "result"> }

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
    /** Address of this server for webhooks of this computer, without the private page key. */
    origin(): string;
    /** Reports a background problem without failing the server. */
    report(error: unknown): void;
}
export interface Feature {
    /** Action names start with the feature's own prefix, for example `gitCommit`. */
    actions?: Record<string,Action>;
    /** Called once all features exist. Recover saved work here. */
    start?(): Promise<void> | void;
    /** This server ends. Sessions and external work continue. */
    stop?(): Promise<void> | void;
}
export type FeatureFactory = (context: FeatureContext) => Feature;
