import { it } from "vitest";
import { hold, imported, sources } from "./guard.js";

it("never lets a program hold up the clipboard server",() => {
    hold("clipboard",{
        rule:"While a synchronous program runs, the server answers no session. Use src/clipboard/adapters/host-programs.ts.",
        files:sources("src").filter(f => /^src\/(clipboard|codex-clipboard)/.test(f)),
        *find(tree) { for (const found of imported(tree,"child_process")) if (/Sync$|^\*$/.test(found.symbol)) yield found; },
    });
});
