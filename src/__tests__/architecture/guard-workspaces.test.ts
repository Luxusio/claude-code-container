import ts from "typescript";
import { expect, it } from "vitest";
import { called, hold, nodes, parse, sources, type Found } from "./guard.js";

/** `worktree add` and the like, wherever an argument list for Git says so. */
function* worktreeCommands(tree: ts.SourceFile): Generator<Found> {
    for (const node of nodes(tree)) if (ts.isArrayLiteralExpression(node)) for (const [i,part] of node.elements.entries()) {
        const next = node.elements[i + 1], verb = next && ts.isStringLiteralLike(next) ? next.text : "*";
        if (ts.isStringLiteralLike(part) && part.text === "worktree" && /^(add|list|lock|move|prune|remove|repair|unlock|\*)$/.test(verb)) yield {symbol:"worktree " + verb,node};
    }
}

it("moves and deletes files of a workspace in known places only",() => hold("workspace-files",{
    rule:"A stop at any moment must not hide files of the user. Move them with `removeDirectoryByQuarantine`, `removePathByQuarantine` or"
        + " `createPrivateQuarantine` (src/workspace/adapters/quarantine.ts), which note the move for the next command.",
    files:sources("src/workspace","src/repository").filter(file => !/^src\/workspace\/adapters\/(quarantine|moves)\.ts$/.test(file)),
    find:tree => called(tree,"renameSync","rmSync","rmdirSync","unlinkSync","rename","rm","rmdir","unlink"),
}));
it("makes, removes and lists worktrees in known places only",() => hold("worktree-commands",{
    rule:"Worktrees are listed by `listWorktrees` (src/workspace/adapters/git-queries.ts) or `worktreeList` (src/git/adapters/reading.ts), made by"
        + " `runPreparedWorktreeAdd` and removed by `removeRegisteredWorktree` for `ccc @branch`, and by src/repository for the page.",
    files:sources("src"),
    find:worktreeCommands,
}));
it("sees every argument list",() => {
    const found = (text: string) => [...worktreeCommands(parse("x.ts",text))].map(f => f.symbol);
    expect(found('git("git",["-C",x,"worktree","list"]); read(["worktree",verb]); const a = ["worktree"]; say("worktree");')).toEqual(["worktree list","worktree *","worktree *"]);
});
