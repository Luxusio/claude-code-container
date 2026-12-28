import ts from "typescript";
import { it } from "vitest";
import { hold, imported, nodes, sources } from "./guard.js";

it("starts the servers of plugins only with their owner",() => {
    hold("plugin-servers",{
        rule:"src/plugin/adapters/server-process.ts starts servers of plugins. It ends all their programs too and keeps what they print. Do not start one with the transport of the SDK.",
        files:sources("src").filter(f => f !== "src/plugin/adapters/server-process.ts"),
        *find(tree) {
            for (const found of imported(tree,"@modelcontextprotocol/sdk/client/stdio.js")) if (/^(StdioClientTransport|\*)$/.test(found.symbol)) yield found;
        },
    });
});

it("keeps Python in a container away from the files of the user",() => {
    hold("isolated-python",{
        rule:"Without -I Python takes modules from the current folder and from PYTHONPATH, where a project can put its own. Write \"python3\", \"-I\", \"-c\".",
        files:sources("src"),
        *find(tree) {
            for (const node of nodes(tree)) {
                if (!ts.isArrayLiteralExpression(node)) continue;
                const words = node.elements.map(e => ts.isStringLiteralLike(e) ? e.text : "");
                const at = words.findIndex(word => /(^|\/)python3$/.test(word));
                if (at < 0) continue;
                const code = words.findIndex((word,i) => i > at && (word === "-" || word === "-c"));
                if (code > at && !words.slice(at,code).includes("-I")) yield {symbol:"python3",node};
            }
        },
    });
});
