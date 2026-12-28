import ts from "typescript";
import { expect, it } from "vitest";
import { hold, nodes, parse, sources, type Found } from "./guard.js";

const place = "packages/device-lab/providers/adapters/state/file-identity.mjs";
/** Every comparison of the number of a file. */
function* compares(tree: ts.SourceFile): Generator<Found> {
    for (const node of nodes(tree)) if (ts.isBinaryExpression(node)
        && [ts.SyntaxKind.EqualsEqualsEqualsToken,ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(node.operatorToken.kind)
        && [node.left,node.right].some(side => ts.isPropertyAccessExpression(side) && side.name.text === "ino")) yield {symbol:"ino",node};
}

// Listed: files that read the numbers with `bigint` themselves.
it("compares the numbers of files in one place",() => hold("file-numbers",{
    rule:"Compare files with `sameFile`, `sameOpenedFile` or `sameDirectory` (" + place + "). An ordinary number loses digits of a file number of Windows, and another file then looks like the same one.",
    files:sources("packages/device-lab/src","packages/device-lab/providers","device-lab-mcp/src").filter(file => file !== place),
    find:compares,
}));

it("sees a comparison on either side",() => {
    const found = (text: string) => [...compares(parse("x.ts",text))].length;
    expect(found("a.ino === b.ino")).toBe(1); expect(found("x !== b.ino")).toBe(1); expect(found("({ino:a.ino})")).toBe(0);
});
