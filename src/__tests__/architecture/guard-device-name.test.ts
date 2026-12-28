import ts from "typescript";
import { it } from "vitest";
import { hold, nodes, sources } from "./guard.js";

// Listed: earlier snapshot names, the folder part of a project's id, names of Hyper-V machines and words of its error messages.
it("makes the id of a device from its name in one place", () => hold("device-name", {
    rule: "An id is made from a name with `deviceNameSlug` (packages/device-lab/providers/domain/device-name.mjs): leaving out letters by hand gives two devices the same id.",
    files: sources("packages/device-lab/providers", "packages/device-lab/src", "device-lab-mcp/src", "src/device-admin"),
    *find(tree) {
        for (const node of nodes(tree)) {
            if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text.startsWith("replace")
                && node.arguments[0] && ts.isRegularExpressionLiteral(node.arguments[0]) && /^\/\[\^(?:a-z|A-Z)/.test(node.arguments[0].text)) yield { symbol: "replace", node };
        }
    },
}));
