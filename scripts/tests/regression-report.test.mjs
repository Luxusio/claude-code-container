import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readPart } from "../regression-report.mjs";

const repository = join(dirname(fileURLToPath(import.meta.url)), "../..");

const sources = {
    "dies.test.mjs": `it("dies", () => { process.kill(process.pid, "SIGKILL"); }); it("waits", () => {});`,
    "exits.test.mjs": `process.kill(process.pid, "SIGKILL"); it("never known", () => {});`,
    "fails.test.mjs": `it("fails", () => { throw new Error("ordinary"); }); it("passes", () => {}); it.skip("left out", () => {});`,
    "hook.test.mjs": `beforeAll(() => { throw new Error("hook boom"); }); it("behind the hook", () => {});`,
    "rejects.test.mjs": `it("rejects", async () => { void Promise.reject(new Error("unhandled boom")); await new Promise(done => setTimeout(done, 50)); });`,
};

function runPart(t, names) {
    mkdirSync(join(repository, "results"), { recursive: true });
    const root = mkdtempSync(join(repository, "results", "regression-report-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    writeFileSync(join(root, "vitest.config.mjs"), "export default {};\n");
    for (const name of names) writeFileSync(join(root, name), `import { beforeAll, it } from "vitest";\n${sources[name]}\n`);
    const outcome = spawnSync(process.execPath, [
        join(repository, "node_modules/vitest/vitest.mjs"), "run", "--root", root, "--maxWorkers=2",
        "--reporter=json", `--reporter=${join(repository, "scripts/regression-report.mjs")}`,
        `--outputFile.json=${join(root, "part.json")}`, `--outputFile.outside=${join(root, "part.outside.json")}`,
    ], { cwd: root, encoding: "utf8", timeout: 120_000 });
    assert.equal(outcome.error, undefined);
    const read = name => existsSync(join(root, name)) ? JSON.parse(readFileSync(join(root, name), "utf8")) : undefined;
    return readPart({
        root, files: names, report: read("part.json"), outside: read("part.outside.json"),
        ending: "the part ended", failed: outcome.status !== 0, log: "part.log",
    });
}

test("names a dead worker, a failed hook and an unhandled error next to an ordinary failure", t => {
    const part = runPart(t, Object.keys(sources));
    const found = part.problems.join("\n");
    assert.match(found, /^fails\.test\.mjs\n {4}fails\n {4}Error: ordinary$/m);
    assert.match(found, /^dies\.test\.mjs\n {4}dies\n {4}did not finish$/m);
    assert.match(found, /^dies\.test\.mjs\n {4}waits\n {4}did not finish$/m);
    assert.match(found, /^exits\.test\.mjs\n {4}no result: the part ended$/m);
    assert.match(found, /^hook\.test\.mjs\n {4}.*hook boom$/m);
    assert.match(found, /^rejects\.test\.mjs\n {4}rejects\n {4}Unhandled Rejection: unhandled boom$/m);
    assert.match(found, /^outside of every test\n {4}.*Worker/m);
    assert.equal(part.total.failed, 3);
    assert.equal(part.skipped.some(line => line.includes("dies.test.mjs")), false);
    assert.ok(part.skipped.includes("fails.test.mjs: 1 of 3"));
});

test("reports a part that ended badly without any other reason", () => {
    const part = readPart({ root: "/", files: [], report: { testResults: [] }, outside: [], ending: "part-01 ended with 1", failed: true, log: "part-01.log" });
    assert.deepEqual(part.problems, ["part-01 ended with 1, but no test failed: see part-01.log"]);
});
