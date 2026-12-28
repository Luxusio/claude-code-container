/** What `context.call` offers, with its input and answer. Each one needs the permission named in `Permission`.
 *  IDs of projects, checkouts and sessions are UUIDs that other operations and events provide. */
export interface Operations {
    "projects.list": {input: Record<string, never>; output: {id: string; name: string; checkouts: {id: string; state: "ready" | "missing" | "replaced" | "away"}[]}[]};
    /** Sessions of one project. `state` is `running`, `exited`, `lost` or `unknown`. */
    "sessions.list": {input: {project: string}; output: {id: string; title: string; state: string; runtime: string; parent?: string}[]};
    "git.summary": {
        input: {project: string; checkout: string};
        output: {head: string; branch?: string; dirty: boolean; operation?: "merge" | "rebase" | "cherry-pick" | "revert"};
    };
    "sessions.start": {
        input: {
            project: string;
            /** Working folder. Default: the first one of the project. */
            checkout?: string;
            /** Further folders of the project that an agent may use. */
            checkouts?: string[];
            /** `<plugin>/<id>` for one of a plugin. */
            environment: "local" | "docker" | `${string}/${string}`;
            runtime: "shell" | "claude" | "codex" | "antigravity" | `${string}/${string}`;
            profile?: string;
            parent?: string;
            /** First input of Claude or Codex, up to 20,000 characters. */
            prompt?: string;
            /** A UUID, for example `crypto.randomUUID()`. The same one never starts a second session. */
            requestId: string;
        };
        output: {id: string};
    };
    /** The same `key` updates an open notice of this plugin instead of adding one. */
    "notices.raise": {
        input: {key: string; kind: "completed" | "failed"; title: string; text?: string; project?: string; session?: string};
        output: {id: string};
    };
    /** Calls a tool of the MCP server of the same plugin, in the data of this project. The plugin must be on in the project. A lost answer
     *  of a tool without `readOnlyHint` fails with `unconfirmed`. */
    "tools.call": {
        input: {project: string; tool: string; input?: Record<string, unknown>};
        output: {content: {type: string; text?: string}[]; structuredContent?: Record<string, unknown>; isError?: boolean};
    };
    /** `requestId` is any text of 1 to 200 characters. The same one returns the same run. */
    "automations.start": {input: {rule: string; requestId: string; input?: unknown}; output: {run: string}};
}
/** Rejects with an error that has a `code`, for example `permission-denied` or `invalid`. */
export type CoreCall = <K extends keyof Operations>(operation: K,
    ...input: Record<string, never> extends Operations[K]["input"] ? [input?: Operations[K]["input"]] : [input: Operations[K]["input"]]
) => Promise<Operations[K]["output"]>;
