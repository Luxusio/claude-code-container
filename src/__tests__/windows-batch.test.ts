import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { run } from "../../packages/device-lab/providers/commands.mjs";
import { batchInvocation, quoteBatchArgument } from "../../packages/device-lab/src/windows-batch.js";

it("quotes what cmd.exe or a batch file would take apart", () => {
    expect(["plain", "", "a b", "x&y", 'say "hi"', "C:\\my dir\\"].map(quoteBatchArgument)).toEqual(["plain", '""', '"a b"', '"x&y"', '"say ""hi"""', '"C:\\my dir\\\\"']);
});

it.skipIf(process.platform !== "win32")("starts a batch file in a folder with a space and gives it every argument as it was", () => {
    const root = mkdtempSync(join(tmpdir(), "ccc batch ")), folder = join(root, "Program Files & more");
    try {
        mkdirSync(folder);
        const file = join(folder, "tool.cmd"), args = ["ci", "a b", "x&y", "k=v", "C:\\my dir\\", "(1)", "^", ""];
        writeFileSync(join(folder, "show.mjs"), "console.log(JSON.stringify(process.argv.slice(2)))");
        writeFileSync(file, `@"${process.execPath}" "%~dp0show.mjs" %*\r\n`);
        const { executable, args: line, ...options } = batchInvocation(file, args);
        expect(JSON.parse(spawnSync(executable, line, { ...options, encoding: "utf8" }).stdout)).toEqual(args);
        expect(JSON.parse(run(file, args).stdout)).toEqual(args);
    } finally { rmSync(root, { recursive: true, force: true }); }
});
