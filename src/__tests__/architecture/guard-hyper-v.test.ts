import ts from "typescript";
import { it } from "vitest";
import { hold, nodes, parse, sources, type Found } from "./guard.js";

const folder = "packages/device-lab/src/host-control/hyper-v";
const entrypoint = `${folder}/index.ts`;

/** The name of an export of this file, or null for any other node. */
function exportedName(node: ts.Node): ts.Identifier | null {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)
        && ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export) return node.name;
    if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name
        && ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export) return node.name;
    return null;
}

/** What production code reads: every name except where it is declared, imported or only passed on. */
function usedNames(): Set<string> {
    const used = new Set<string>();
    for (const file of sources("src", "packages/device-lab/src", "scripts")) {
        if (file === entrypoint) continue;
        for (const node of nodes(parse(file))) {
            if (!ts.isIdentifier(node) || ts.isImportSpecifier(node.parent) || ts.isExportSpecifier(node.parent)) continue;
            if (exportedName(node.parent) !== node) used.add(node.text);
        }
    }
    return used;
}

it("exports no Hyper-V program that production does not call", () => {
    const used = usedNames();
    hold("hyper-v", {
        rule: "Everything that host-control/hyper-v exports has a caller in production. Operations on a running host "
            + "belong to packages/hyper-v; a program that only tests call hides that the shipped one is untested.",
        files: sources(folder),
        *find(tree): Iterable<Found> {
            for (const node of nodes(tree)) {
                const name = exportedName(node);
                if (name && !used.has(name.text)) yield { symbol: name.text, node };
            }
        },
    });
});
