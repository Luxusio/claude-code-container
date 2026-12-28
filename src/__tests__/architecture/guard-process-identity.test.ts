import ts from "typescript";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { hold, nodes, repository, sources, type Found } from "./guard.js";

const home = new Set([
    "packages/device-lab/providers/state/process-identity.mjs",
    "packages/device-lab/src/device-lab-process-identity.ts",
]);
/** Programs that try CCC on a real computer. They only ask about processes that they started. */
const trials = /^scripts\/(?:real-tests|daily)\//;
const files = sources("src", "packages", "device-lab-mcp", "desktop", "scripts")
    .filter(file => !home.has(file) && !trials.test(file));

/** `process.kill(pid,0)`, also as `kill(pid,0)` of a given function. */
function* liveness(tree: ts.SourceFile): Generator<Found> {
    for (const node of nodes(tree)) {
        if (!ts.isCallExpression(node) || node.arguments.length !== 2 || node.arguments[1].getText(tree) !== "0") continue;
        if (/(^|\.)kill$/.test(node.expression.getText(tree))) yield { symbol: "kill(pid,0)", node };
    }
}

/** A start token compared as text. One start can be written in more than one way. */
function* comparedTokens(tree: ts.SourceFile): Generator<Found> {
    const token = (node: ts.Expression) => /(^|[.\s])\w*[sS]tartToken$/.test(node.getText(tree));
    for (const node of nodes(tree)) {
        if (ts.isBinaryExpression(node) && /^[!=]==?$/.test(node.operatorToken.getText(tree)) && token(node.left) && token(node.right)) yield { symbol: "startToken ===", node };
    }
}

function* abandonedLocks(tree: ts.SourceFile): Generator<Found> {
    for (const node of nodes(tree)) {
        if (ts.isPropertyAssignment(node) && node.name.getText(tree) === "reclaimStale" && node.initializer.kind === ts.SyntaxKind.FalseKeyword) yield { symbol: "reclaimStale: false", node };
    }
}

it("asks one place whether a process still runs", () => {
    hold("process-identity", {
        rule: "Whether a process runs, ended or cannot be told is answered in one place, because no permission does not mean ended and a number can belong to another program by now. "
            + "Use probeDeviceRuntimeProcessLiveness, recordedDeviceRuntimeStartEnded or deviceRuntimeStartTokenAgrees of @ccc/device-lab/device-lab-process-identity.js, in .mjs files those of providers/state/process-identity.mjs. "
            + "A shared lock always takes over what an ended process left.",
        files,
        *find(tree) { yield* liveness(tree); yield* comparedTokens(tree); yield* abandonedLocks(tree); },
    });
});

it("lets PowerShell read only the modules of the system before it looks at a process", () => {
    // The others are not asked while something waits: the window of Windows Sandbox, the installer and measurements.
    const others = /windows-sandbox\.mjs$|^desktop\/|^scripts\/durability\//;
    const asking = [...home, ...files].filter(file => !others.test(file) && !/__tests__|\.test\./.test(file)
        && /Get-CimInstance Win32_Process|Get-Process -Id \$\{/.test(readFileSync(join(repository, file), "utf8")));
    expect(asking.length).toBeGreaterThan(5);
    expect(asking.filter(file => !/windowsSystemModulesOnly|\$env:PSModulePath = /.test(readFileSync(join(repository, file), "utf8")))).toEqual([]);
});

it("reads the command line of the program at a port in letters that a path can be compared with", () => {
    // PowerShell answers a hidden caller in the code page of the system otherwise, and `ps` in the language of whoever started CCC.
    for (const file of ["packages/device-lab/src/device-lab-broker.ts", "device-lab-mcp/src/broker.mjs"]) {
        const text = readFileSync(join(repository, file), "utf8");
        expect(text, file).toMatch(/windowsSystemModulesOnly,\s*"\[Console\]::OutputEncoding = \[Text\.UTF8Encoding\]::new\(\$false\)",\s*`\$p = Get-CimInstance Win32_Process -Filter "ProcessId=/);
        expect(text, file).toMatch(/env: (\{ \.\.\.process\.env, \.\.\.)?readablePsEnvironment\(/);
    }
});
