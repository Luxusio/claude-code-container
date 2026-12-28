import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { programFile } from "@ccc/device-lab/program-search.js";
import { installNodeProviderFixtureRouting, nodeProviderFixturePreloadSource } from "./helpers/node-provider-fixture.js";

it("routes live Node fixture rewrites and the search for programs without requiring shell executables", async () => {
    const bin = mkdtempSync(join(tmpdir(), "ccc-node-fixture-"));
    const file = join(bin, "provider");
    writeFileSync(file, `#!${process.execPath}\nconsole.log(JSON.stringify(process.argv.slice(2)));`, { mode: 0o755 });
    const restore = installNodeProviderFixtureRouting(bin);
    try {
        expect(programFile("provider")).toBe(file);
        expect(programFile("missing-provider")).toBeNull();
        expect(JSON.parse(spawnSync(file, ["a b", "한글", '"quoted"'], { encoding: "utf8" }).stdout)).toEqual(["a b", "한글", '"quoted"']);
        writeFileSync(file, `#!${process.execPath}\nconsole.log('rewritten'); process.exit(7);`);
        const child = spawn(file, [], { stdio: ["ignore", "pipe", "pipe"] });
        let output = "";
        child.stdout!.on("data", chunk => { output += chunk; });
        const status = await new Promise<number | null>((resolve, reject) => { child.on("error", reject); child.on("close", resolve); });
        expect(status).toBe(7);
        expect(output.trim()).toBe("rewritten");
    } finally { restore(); rmSync(bin, { recursive: true, force: true }); }
});

it("preloads portable fixture routing before a child imports native ESM subprocess functions", () => {
    const root = mkdtempSync(join(tmpdir(), "ccc-node-preload-"));
    const file = join(root, "provider");
    const preload = join(root, "routing.cjs");
    writeFileSync(file, `#!${process.execPath}\nprocess.stdout.write(JSON.stringify(process.argv.slice(2)));`, { mode: 0o755 });
    writeFileSync(preload, nodeProviderFixturePreloadSource(root));
    try {
        const result = spawnSync(process.execPath, ["--require", preload, "--input-type=module", "-e", `
            import { spawnSync } from 'node:child_process';
            import { programFile } from ${JSON.stringify(import.meta.resolve("@ccc/device-lab/program-search.js"))};
            const child = spawnSync(programFile('provider'), ['a b', '한글', 'C:\\\\path'], { encoding: 'utf8' });
            process.stdout.write(child.stdout); process.exitCode = child.status;
        `], { encoding: "utf8" });
        expect(result.status, result.stderr).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual(["a b", "한글", "C:\\path"]);
    } finally { rmSync(root, { recursive: true, force: true }); }
});
