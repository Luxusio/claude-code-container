import type { Permission } from "./manifest.js";

/** Everything an extension can ask the core for. Pages may only use the read operations. */
export const operations: Record<string,{permission: Permission; effect: "read" | "write"}> = {
    "projects.list":{permission:"project.read",effect:"read"},
    "sessions.list":{permission:"session.read",effect:"read"},
    "git.summary":{permission:"git.read",effect:"read"},
    "sessions.start":{permission:"session.start",effect:"write"},
    "notices.raise":{permission:"notice.write",effect:"write"},
    "automations.start":{permission:"automation.start",effect:"write"},
};
export const readOperations = Object.keys(operations).filter(name => operations[name].effect === "read");
