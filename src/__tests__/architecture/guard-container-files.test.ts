import { it } from "vitest";
import { hold, imported, sources } from "./guard.js";

/** Those that open, make, change or delete a file. To look for a name or for what stands there is no danger. */
const touching = /^(readFile|writeFile|appendFile|open|openAsBlob|createReadStream|createWriteStream|copyFile|cp|rename|rm|rmdir|unlink|truncate|link|symlink|mkdir|chmod|chown|promises|\*$)/;
const single = ["src/inbox/adapters/conflicts.ts","src/task/adapters/images.ts","src/mcp/adapters/mcp-forward.ts","src/mcp/adapters/claude-document.ts","src/plugin/adapters/copies.ts","src/plugin/adapters/skill-copies.ts","src/codex-clipboard-image.ts","src/device-lab-container-locks.ts",
    "src/scanner.ts","src/tooling/adapters/mise-config.ts"];

it("opens the files that a container can write only with @ccc/safe-files",() => {
    hold("container-files",{
        rule:"A container can put a link, a pipe or an endless file in the place of a file at any moment. Use @ccc/safe-files. Only for a folder that no container sees, add to the list and say why in the review.",
        files:[...sources("src/talk","src/files"),...sources("src/agent/adapters").filter(f => /\/(past[^/]*|claude-link)\.ts$/.test(f)),...single],
        *find(tree) {
            for (const found of imported(tree,"fs","fs/promises")) if (touching.test(found.symbol)) yield found;
            // Whoever made a database decides how long a question to it takes.
            yield* imported(tree,"sqlite");
        },
    });
});
