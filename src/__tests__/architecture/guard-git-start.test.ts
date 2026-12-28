import { it } from "vitest";
import { hold, imported, sources } from "./guard.js";

const places = ["./process.js","./git/adapters/process.js","../git/adapters/process.js","../adapters/process.js","../../git/adapters/process.js"];

it("starts Git only where settings, hooks and links have been looked at", () => {
    hold("git-start",{
        rule:"Do not call `ask` or `change` of src/git/adapters/process.ts from more places. For a question use `read`, `text` or `maybe`, for a change `write` or "
            + "`writeWithout` (src/git/adapters/run.ts), and for a repository that nobody has opened `view` (src/repository/adapters/safe-git.ts).",
        files:sources("src"),
        *find(tree) { for (const found of imported(tree,...places)) if (["ask","change","*"].includes(found.symbol)) yield found; },
    });
});
