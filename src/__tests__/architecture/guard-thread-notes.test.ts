import { it } from "vitest";
import { changes } from "./guard-fields.js";
import { hold, sources } from "./guard.js";

// Whether a message about work arrives once hangs on these fields together. One that is set alone loses or repeats it.
it("lets only one file change what is noted about threads",() => hold("thread-notes",{
    rule:"What was given to a thread and what the main session heard of it changes only in src/thread/domain/notes.ts. Use one of its functions.",
    files:sources("src/thread").filter(file => file !== "src/thread/domain/notes.ts"),
    find:tree => changes(tree,["notes","byMain","request","work","order","before","told","news","moved","rested","old"]),
}));

it("lets only one file change the state of a message",() => hold("message-state",{
    rule:"Whether a message was handed over, taken or lost changes only in src/agent/application/messages.ts. Use one of its functions.",
    files:sources("src/agent").filter(file => file !== "src/agent/application/messages.ts"),
    find:tree => changes(tree,["handed","meaning"]),
}));

it("lets only one file change the state of a notice",() => hold("notice-state",{
    rule:"Whether a question is answered, and whether its answer was delivered, changes only in src/inbox/application/inbox.ts.",
    files:sources("src/inbox").filter(file => file !== "src/inbox/application/inbox.ts"),
    find:tree => changes(tree,["state","answer","revision"]),
}));
