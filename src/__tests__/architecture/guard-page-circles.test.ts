import { posix } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import { nodes, parse, sources } from "./guard.js";

/** Both only use each other inside of functions. The list only gets shorter. */
const known = ["web/ui/atoms/tip.ts","web/ui/element.ts"];

/** What a file takes from others while it is loaded. Types are gone by then, and `import()` comes later. */
function* taken(file: string, all: ReadonlySet<string>) {
    for (const node of nodes(parse(file))) {
        if (!(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) || !node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier)) continue;
        const clause = ts.isImportDeclaration(node) ? node.importClause : undefined, names = clause?.namedBindings;
        if (ts.isExportDeclaration(node) ? node.isTypeOnly : clause?.isTypeOnly) continue;
        if (clause && !clause.name && names && ts.isNamedImports(names) && names.elements.every(e => e.isTypeOnly)) continue;
        const path = posix.join(posix.dirname(file),node.moduleSpecifier.text.replace(/\.js$/,""));
        const found = [path + ".ts",path + "/index.ts"].find(p => all.has(p));
        if (found) yield found;
    }
}
it.each([["the page","web",known],["the Git panel","src/git",[]]])("has no files of %s that need each other to be loaded",(_,folder,expected) => {
    const files = sources(folder), all = new Set(files), graph = new Map(files.map(file => [file,[...taken(file,all)]]));
    const circles = files.filter(file => {
        const seen = new Set<string>(), left = [...graph.get(file)!];
        for (let next = left.pop(); next !== undefined; next = left.pop()) if (!seen.has(next)) { seen.add(next); left.push(...graph.get(next)!); }
        return seen.has(file);
    });
    expect(circles,"Move what both need into a file of its own, or pass it in.").toEqual(expected);
});
