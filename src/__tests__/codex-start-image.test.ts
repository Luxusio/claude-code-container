import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { clipboardImageAsPng } from "../container/composition/container-exec.js";

const native = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("../container-runtime.js", async original => ({ ...await original<typeof import("../container-runtime.js")>(), runtimeSpawnSync: native.run }));

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("picture")]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x0a, 0x0d, 0x0a]);
let folder = "", converter = "";
beforeAll(() => { folder = mkdtempSync(join(tmpdir(), "ccc-codex-start-")); converter = join(folder, "convert"); });
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** The shell of the container, with this converter in it. */
function container(script: string) {
    writeFileSync(converter, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    native.run.mockReset().mockImplementation(([, , target, ...command]: string[], options: object) => {
        expect(target).toBe("container-id");
        const [shell, ...args] = command.map(part => part.replaceAll("/usr/local/bin/ccc-clipboard-png", converter.replaceAll("\\", "/")));
        return spawnSync(shell, args, { ...options, env: { ...process.env, TMPDIR: folder } });
    });
}

it.runIf(process.platform !== "win32")("starts Codex with a PNG when the clipboard holds a file of another format", () => {
    writeFileSync(join(folder, "converted"), PNG);
    container(`[ "$(od -An -tx1 "$1" | tr -d ' \\n')" = ${JPEG.toString("hex")} ] && cat '${join(folder, "converted")}'`);
    expect(clipboardImageAsPng("container-id", JPEG)).toEqual(PNG);
});
it("asks no container about a picture that is a PNG", () => {
    container("exit 1");
    expect(clipboardImageAsPng("container-id", PNG)).toBe(PNG);
    expect(native.run).not.toHaveBeenCalled();
});
it.runIf(process.platform !== "win32").each(["exit 1", 'cat "$1"', "echo nonsense"])("keeps the picture as it is when it cannot be converted (%s)", script => {
    container(script);
    expect(clipboardImageAsPng("container-id", JPEG)).toEqual(JPEG);
});
