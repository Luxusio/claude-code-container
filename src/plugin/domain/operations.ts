import type { Permission } from "./kinds.js";

/** Everything the `main` of a plugin can ask CCC for. */
export const operations: Record<string,{/** Missing: a plugin may always do it, because it concerns only itself. */ permission?: Permission; effect: "read" | "write"}> = {
    "projects.list":{permission:"project.read",effect:"read"},
    "sessions.list":{permission:"session.read",effect:"read"},
    "git.summary":{permission:"git.read",effect:"read"},
    "sessions.start":{permission:"session.start",effect:"write"},
    "notices.raise":{permission:"notice.write",effect:"write"},
    "tools.call":{effect:"write"},
    "automations.start":{permission:"automation.start",effect:"write"},
};
