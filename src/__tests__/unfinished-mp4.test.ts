import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { isUnfinishedMp4 } from "../../packages/device-lab/src/device-lab/adapters/unfinished-mp4.js";

const box = (type: string, body = 0, length = body + 8) => { const bytes = Buffer.alloc(body + 8); bytes.writeUInt32BE(length); bytes.write(type, 4, "latin1"); return bytes; };
it("tells a recording without its end from a whole one", () => {
    const root = mkdtempSync(join(tmpdir(), "ccc-mp4-")), file = join(root, "a.mp4");
    const judge = (...parts: Buffer[]) => { writeFileSync(file, Buffer.concat(parts)); return isUnfinishedMp4(file); };
    try {
        expect(judge(box("ftyp", 16), box("mdat", 100), box("moov", 40))).toBe(false);
        expect(judge(box("ftyp", 16), box("mdat", 100))).toBe(true);
        expect(judge(box("ftyp", 16), box("mdat", 100, 0))).toBe(true);
        expect(judge(box("ftyp", 16), box("mdat", 100), box("moov", 40).subarray(0, 20))).toBe(true);
        expect(judge()).toBe(true);
        expect(judge(Buffer.from("something else"))).toBe(false);
        expect(isUnfinishedMp4(join(root, "missing"))).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
});
