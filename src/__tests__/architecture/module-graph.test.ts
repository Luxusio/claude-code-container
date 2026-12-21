import { readdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url));
const core = /^(?!__tests__)([^/]+)\/(domain|ports|application)\//;

function assertAcyclic(edges: Map<string, Set<string>>) {
    const done = new Set<string>();
    function visit(name: string, path: string[]) {
        if (done.has(name)) return;
        if (path.includes(name)) throw new Error([...path, name].join(" -> "));
        for (const target of edges.get(name) ?? []) visit(target, [...path, name]);
        done.add(name);
    }
    for (const name of edges.keys()) visit(name, []);
}

it("keeps feature cores acyclic, including type dependencies, and limits access to layer indexes", () => {
    const edges = new Map<string, Set<string>>();
    const files = readdirSync(root, { recursive: true, encoding: "utf8" }).map(file => file.split(sep).join("/"));
    expect(files.filter(file => file.endsWith(".ts") && /^(domain|ports|application|adapters|composition|presentation)\//.test(file))).toEqual([]);
    for (const file of files.filter(name => core.test(name) && name.endsWith(".ts"))) {
        const source = file.split("/")[0];
        const path = resolve(root, file);
        const imports = ts.preProcessFile(readFileSync(path, "utf8"), true, true).importedFiles;
        for (const { fileName } of imports) {
            if (!fileName.startsWith(".")) continue;
            const target = relative(root, resolve(dirname(path), fileName)).split(sep).join("/");
            const feature = core.exec(target)?.[1];
            if (!feature || feature === source) continue;
            expect(target, file).toMatch(/^[^/]+\/(domain|ports|application)\/index\.js$/);
            if (!edges.has(source)) edges.set(source, new Set());
            edges.get(source)!.add(feature);
        }
    }
    expect(edges.get("container")?.has("session")).toBe(true);
    assertAcyclic(edges);
});

it("reports the full cycle when a dependency points back to the caller", () => {
    expect(() => assertAcyclic(new Map([["a", new Set(["b"])], ["b", new Set(["a"])]]))).toThrow("a -> b -> a");
});
