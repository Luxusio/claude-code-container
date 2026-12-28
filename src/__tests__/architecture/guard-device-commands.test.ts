import ts from "typescript";
import { expect, it } from "vitest";
import { hold, nodes, parse, sources, type Found } from "./guard.js";

/** A command that is run without `await`: the broker answers nobody until it ends. */
function* blocking(tree: ts.SourceFile): Generator<Found> {
    for (const node of nodes(tree)) if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "commandRunner") yield { symbol: "commandRunner", node };
}

// Listed: recordings, physical devices and the service query still run this way. The others are the two runners themselves, commands
// that do nothing (`noop`), and starting a program that goes on by itself.
it("runs device commands without stopping the broker", () => hold("device-commands", {
    rule: "One broker serves every project of the computer. Run a command with `await runBudgetedProviderCommand(...)`, never with `commandRunner(...)`.",
    files: sources("packages/device-lab/src"),
    find: blocking,
}));

it("sees a blocking command", () => {
    const found = (text: string) => [...blocking(parse("x.ts", text))].length;
    expect(found("options.commandRunner(command, {})")).toBe(1);
    expect(found("await runBudgetedProviderCommand(options, command, {})")).toBe(0);
});
