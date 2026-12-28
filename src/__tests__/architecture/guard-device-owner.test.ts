import ts from "typescript";
import { expect, it } from "vitest";
import { hold, nodes, parse, sources, type Found } from "./guard.js";

function* texts(tree: ts.SourceFile, wanted: RegExp, symbol: string): Generator<Found> {
    for (const node of nodes(tree)) {
        if ((ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && wanted.test(node.text)) yield { symbol, node };
    }
}
const places = (tree: ts.SourceFile) => texts(tree, /devices\/owners|own-devices|container-devices/, "device-records");
const options = (tree: ts.SourceFile) => texts(tree, /StrictHostKeyChecking|IdentityAgent|IdentitiesOnly/, "ssh-options");

it("asks one module where the records of devices are", () => hold("device-owner-places", {
    rule: "The records of the host are only read in a container. Use `ownerStateDir` and `ownerStateFile` (packages/device-lab/providers/state/device-store.mjs), which know both places.",
    files: sources("packages/device-lab/providers", "device-lab-mcp/src"),
    find: places,
}));

it("starts ssh for a VM with the options of one function", () => hold("device-owner-ssh", {
    rule: "Which key, address and settings ssh gets for a macOS VM is decided by `sshBridge` and `sshBaseArgs` (packages/device-lab/providers/backends/macos-vm.mjs).",
    files: sources("packages/device-lab/providers/backends").filter(file => file.includes("macos")),
    find: options,
}));

it("sees a second place", () => {
    const tree = parse("x.ts", "join(home, `.ccc/devices/owners/${id}`); args.push('-o', 'StrictHostKeyChecking=no')");
    expect([...places(tree)].length).toBe(1);
    expect([...options(tree)].length).toBe(1);
});
