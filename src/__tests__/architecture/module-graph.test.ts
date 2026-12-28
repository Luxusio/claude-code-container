import { readdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";
import { holdPresent, type Present } from "./guard.js";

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

/** Every feature that can be reached from a feature. */
function reach(edges: Map<string, Map<string, string[]>>, from: string) {
    const seen = new Set<string>(), next = [from];
    for (let name = next.pop(); name; name = next.pop()) for (const target of edges.get(name)?.keys() ?? []) if (!seen.has(target)) { seen.add(target); next.push(target); }
    return seen;
}
it("lets no feature join a circle of features, in any layer", () => {
    const edges = new Map<string, Map<string, string[]>>();
    const files = readdirSync(root, { recursive: true, encoding: "utf8" }).map(file => file.split(sep).join("/"));
    for (const file of files.filter(name => /^(?!__tests__)[^/]+\/.*\.ts$/.test(name))) {
        const source = file.split("/")[0], path = resolve(root, file);
        for (const { fileName } of ts.preProcessFile(readFileSync(path, "utf8"), true, true).importedFiles) {
            const target = relative(root, resolve(dirname(path), fileName)).split(sep).join("/").split("/");
            if (!fileName.startsWith(".") || target.length < 2 || target[0] === ".." || target[0] === source) continue;
            if (!edges.has(source)) edges.set(source, new Map());
            const uses = edges.get(source)!;
            uses.set(target[0], [...uses.get(target[0]) ?? [], file]);
        }
    }
    const reached = new Map([...edges.keys()].map(name => [name, reach(edges, name)]));
    const present: Present = { counts: {}, places: {} };
    // One way of a circle is as good a place to cut as another, so every edge of a circle counts.
    for (const [source, targets] of edges) for (const [target, uses] of targets) if (reached.get(target)?.has(source)) {
        (present.counts[source] ??= {})[target] = 1;
        present.places[source + " " + target] = uses;
    }
    holdPresent("feature-circles", "These features need each other in a circle. Move what they share to a feature that needs neither, or hand it in from the composition.", present);
});
