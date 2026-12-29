import type { IncomingHttpHeaders } from "node:http";
import { z, type ZodType } from "zod";
import type { Registry } from "../../agent/application/registry.js";
import type { Projects } from "../../project/application/projects.js";
import type { LeavingFolder } from "../../project/domain/index.js";
import type { OwnerClient } from "../../terminal/adapters/owner-client.js";
import type { Events } from "../application/events.js";
import type { Operations } from "../application/operations.js";
import type { Sessions } from "../composition/sessions.js";
import type { ViewDomains } from "../../plugin/domain/index.js";
import type { Services } from "./services.js";

/** One request of the web page. Its input is validated before `run` is called. */
export interface Action {
    /** Refusing here means that the page is broken, except in fields that are `typed`. */
    input: ZodType;
    run(input: never): unknown;
    /** It changes nothing, so nobody has to look for effects after it failed. */
    reads?: true;
    /** Only for whoever sits at this computer: a page that another computer shows is refused. */
    here?: true;
}
export const action = <T>(input: ZodType<T>, run: (input: T) => unknown): Action => ({input,run:run as Action["run"]});
/** A field that the user fills in. What does not fit is told as a mistake of theirs, in the words of `rule`. Everything else that
 *  does not fit a schema was built by the page, and is an error of CCC. */
export const typed = <T>(schema: ZodType<T>, rule: string) => z.unknown().transform((value,context): T => {
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed.data;
    if (typeof value === "string") context.addIssue({code:"custom",message:rule,params:{typed:true}});
    else context.addIssue({code:"custom",message:"Not a text."});
    return z.NEVER;
});
export const reading = <T>(input: ZodType<T>, run: (input: T) => unknown): Action => ({...action(input,run),reads:true});

export const here = (made: Action): Action => ({...made,here:true});

/** This server process. Only src/system ends or replaces it. */
interface ServerControl {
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
export interface AgentReports { project: string; registry: Pick<Registry, "list" | "notifications" | "restore" | "respond" | "result" | "watch" | "exchanges" | "delivery" | "prompted" | "wrote"> }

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
    /** Asks every feature before a folder is deleted, whether a project still has it or not. Throws the first refusal. Deletes nothing. */
    beforeRemove?(folder: LeavingFolder): Promise<void>;
    /** Keeps sessions of every project from starting in a folder that is about to be removed, or below it, until the returned
     *  function is called. Throws while one is starting. Ask `sessionsIn` afterwards: it then finds every session there. */
    holdFolder?(path: string): () => void;
    /** Address of this server for webhooks of this computer, without the private page key. */
    origin(): string;
    /** All addresses it listens at, also those of earlier starts. */
    origins?(): string[];
    /** Address of an empty isolated frame for a view of a plugin, which may use these outside addresses only. */
    viewAddress?(domains: ViewDomains): string;
    /** Reports a background problem without failing the server. */
    report(error: unknown): void;
}
/** A request of a program, not of the page. The feature checks who sent it. */
export interface HookRequest { path: string; headers: IncomingHttpHeaders; body: Buffer }
export interface Feature {
    /** Action names start with the feature's own prefix, for example `gitCommit`. */
    actions?: Record<string,Action>;
    /** What a command of `ccc` on this computer asks a running server. */
    commands?: Record<string,() => Promise<object>>;
    /** Answers `POST <origin>/hooks/<name>/<path>`. Requests of a browser never get here. */
    hooks?: Record<string,(request: HookRequest) => Promise<{status: number; body: unknown}>>;
    /** A body over the limit of the server was refused. Nobody knows who sent it, so this may only tell the user. */
    hookTooLarge?: Record<string,(path: string) => void>;
    /** A folder is taken from its project, or it is deleted with everything below it. A deleted one may have been disconnected
     *  long before. Throw to refuse while something of this feature still runs there.
     *  If this cannot be found out, refuse too, unless the folder stays: what is only taken off a list must not depend on that.
     *  A folder may have been moved: recognise what is yours by its connections and earlier paths too, not only by its present path. */
    beforeDisconnect?(folder: LeavingFolder, folderStays: boolean): Promise<void>;
    /** The user still finds something open of this feature in the project, with or without a session. A project that CCC made for a
     *  session is then neither given again nor archived with its last session. True if this cannot be found out. */
    needs?(project: string): boolean;
    /** Called once all features exist. Recover saved work here. */
    start?(): Promise<void> | void;
    /** This server ends. Sessions and external work continue. */
    stop?(): Promise<void> | void;
}
/** One rule for every way to take a folder away: disconnected in the page, a removed working copy, a removed worktree. */
export async function askBeforeDisconnect(features: Feature[], folder: LeavingFolder, folderStays = false) {
    for (const feature of features) await feature.beforeDisconnect?.(folder,folderStays);
}
export type FeatureFactory = (context: FeatureContext) => Feature;
