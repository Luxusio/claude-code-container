import ts from "typescript";
import { expect, it } from "vitest";
import { hold, nodes, parse, sources, type Found } from "./guard.js";

/** Every place that asks another program where a program is. */
function* asks(tree: ts.SourceFile): Generator<Found> {
    for (const node of nodes(tree)) {
        if (ts.isStringLiteralLike(node) && /^(?:where|which)(?:\.exe)?$/i.test(node.text)) {
            const by = node.parent;
            // The name of the program to start, also as one side of a choice between systems.
            let called: ts.Node = node;
            while (ts.isConditionalExpression(called.parent) || ts.isParenthesizedExpression(called.parent)) called = called.parent;
            if (ts.isCallExpression(called.parent) && called.parent.arguments[0] === called || ts.isVariableDeclaration(called.parent)) yield {symbol:node.text,node:by};
        }
        // A whole command of this computer. Scripts that look for a program inside of a guest contain more than this.
        const text = ts.isStringLiteralLike(node) ? node.text : ts.isTemplateExpression(node) ? node.head.text : "";
        if (/^\s*command -v\s*(?:--\s*)?[\w.+-]*\s*$/.test(text)) yield {symbol:"command -v",node};
    }
}

// Listed: the files that other work holds for now.
it("finds the programs of this computer in one place",() => hold("program-search",{
    rule:"Programs are found with `programFile` or `deviceProgram` (packages/device-lab/src/program-search.ts). `where` answers in the code page of the console, which garbles names.",
    files:sources("src","packages/device-lab/src","packages/device-lab/providers","device-lab-mcp/src"),
    find:asks,
}));

it("sees every way to ask for a program",() => {
    const found = (text: string) => [...asks(parse("x.ts",text))].map(f => f.symbol);
    for (const text of ['spawnSync("where",[name])','run(win ? "where.exe" : "which",[name])','const finder = win ? "where" : "which"']) expect(found(text).length,text).toBeGreaterThan(0);
    expect(found('spawnSync("/bin/sh",["-c",`command -v ${name}`])')).toEqual(["command -v"]);
    for (const text of ['say("Tell me which one")','({where:1})','f({clause:"where"})','ssh("command -v nc >/dev/null || exit 1")']) expect(found(text),text).toEqual([]);
});
