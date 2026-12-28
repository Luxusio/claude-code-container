#!/usr/bin/env node
// The lists of src/__tests__/architecture/guards only shrink. Usage, in the repository: node scripts/check-guards.mjs <base commit>
// A list may move an entry to another file. A list that the base does not have is new.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const base = process.argv[2], folder = "src/__tests__/architecture/guards";
if (!base) throw new Error("Usage: node scripts/check-guards.mjs <base commit>");
function git(...args) {
    const { status, stdout, stderr, error } = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, windowsHide: true });
    if (error || status !== 0) throw error ?? new Error("git " + args[0] + ": " + stderr);
    return stdout;
}
const totals = list => {
    const sums = {};
    for (const symbols of Object.values(list)) for (const [symbol, count] of Object.entries(symbols)) sums[symbol] = (sums[symbol] ?? 0) + count;
    return sums;
};
const commit = git("rev-parse", "--verify", base + "^{commit}").trim();
const before = git("ls-tree", "-z", "--name-only", commit, folder + "/").split("\0").filter(name => name.endsWith(".json"));
const wrong = [];
for (const file of before) {
    const name = file.slice(folder.length + 1, -5);
    if (!existsSync(file)) { wrong.push(name + ": the list is gone"); continue; }
    const was = totals(JSON.parse(git("show", commit + ":" + file)));
    for (const [symbol, count] of Object.entries(totals(JSON.parse(readFileSync(file, "utf8"))))) {
        if (count > (was[symbol] ?? 0)) wrong.push(name + ": " + symbol + " " + count + " instead of " + (was[symbol] ?? 0));
    }
}
if (wrong.length) {
    console.error("These lists may only shrink:\n  " + wrong.join("\n  "));
    process.exitCode = 1;
} else {
    const now = existsSync(folder) ? readdirSync(folder).filter(name => name.endsWith(".json")) : [];
    for (const name of now) {
        const sum = Object.values(totals(JSON.parse(readFileSync(join(folder, name), "utf8")))).reduce((a, b) => a + b, 0);
        console.log(name.slice(0, -5) + ": " + sum);
    }
}
