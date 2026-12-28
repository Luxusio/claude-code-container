import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { recordedFileAnswer, recordedFileQuestion } from "../../../packages/device-lab/providers/domain/recorded-file.mjs";

describe.skipIf(process.platform === "win32")("the file of a recording on another system", () => {
    const ask = (path: string) => recordedFileAnswer({ status: 0, stdout: execFileSync("sh", ["-c", recordedFileQuestion(path)], { encoding: "utf8" }) });
    it("is present with its size, missing, or not known", () => {
        const folder = mkdtempSync(join(tmpdir(), "ccc recorded ")), file = join(folder, "it's; a video.mp4");
        try {
            expect(ask(file)).toEqual({ state: "missing" });
            writeFileSync(file, "video");
            expect(ask(file)).toEqual({ state: "present", bytes: 5 });
            expect(ask(join(folder, "not mounted", "video.mp4"))).toEqual({ state: "unknown" });
        } finally { rmSync(folder, { recursive: true, force: true }); }
    });
    it.each([[1, "missing"], [null, "12"], [0, ""], [0, "error: device offline"]])("is not known from %s and %j", (status, stdout) => {
        expect(recordedFileAnswer({ status, stdout })).toEqual({ state: "unknown" });
    });
});
