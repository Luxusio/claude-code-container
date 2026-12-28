import ts from "typescript";
import { expect, it } from "vitest";
import { hold, nodes, parse, sources, type Found } from "./guard.js";

const LARGEST = new Set([300_000, 600_000, 1_200_000]);

/** One of the largest limits, written down again instead of asked for. */
function* repeated(tree: ts.SourceFile): Generator<Found> {
    for (const node of nodes(tree)) if (ts.isNumericLiteral(node) && LARGEST.has(Number(node.text))) yield { symbol: node.text, node };
}

// Listed: limits of the installation of Appium, of an image's clone, and of the recordings, which have their own owner.
it("takes the time a device operation may need from one table", () => hold("operation-limits", {
    rule: "Two layers with their own number cut each other off. Ask `providers/domain/operation-limits.mjs`: `operationLimitMs`, `operationProcessLimitMs`, `operationRequestLimitMs`, `bootLimitMs`.",
    files: sources("packages/device-lab/src", "packages/device-lab/providers", "device-lab-mcp/src").filter(file => !file.endsWith("/domain/operation-limits.mjs")),
    find: repeated,
}));

it("sees a repeated limit", () => {
    const found = (text: string) => [...repeated(parse("x.ts", text))].map(item => item.symbol);
    expect(found("Math.min(300_000, asked)")).toEqual(["300000"]);
    expect(found("operationLimitMs(asked)")).toEqual([]);
});
