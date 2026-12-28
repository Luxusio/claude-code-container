import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hasImlib, otherFormats, sizeOfPng } from "./helpers/clipboard-image-formats.js";

const shims = resolve("scripts/clipboard-shims");

describe.skipIf(process.platform === "win32")("a picture for programs in the container that ask for PNG", () => {
    let folder: string, server: Server, image: Buffer;
    beforeEach(async () => {
        folder = mkdtempSync(join(tmpdir(), "ccc png "));
        server = createServer((_req, res) => res.end(image)).listen(0, "127.0.0.1");
        await once(server, "listening");
    });
    afterEach(() => { server.close(); rmSync(folder, { recursive: true, force: true }); });
    async function run(name: string, args: string[]) {
        const child = spawn(join(shims, name), args, { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, TMPDIR: folder,
            CCC_CLIPBOARD_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, CCC_CLIPBOARD_TOKEN: "x", CCC_CLIPBOARD_GENERATION: "0123456789ab" } });
        const out: Buffer[] = [];
        child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
        expect(await once(child, "close")).toEqual([0, null]);
        return Buffer.concat(out);
    }
    const asks = [["xclip", ["-selection", "clipboard", "-t", "image/png", "-o"]], ["wl-paste", ["--type", "image/png"]]] as const;

    it.skipIf(!hasImlib).each(Object.entries(otherFormats))("is a PNG also if a %s was copied", async (_name, copied) => {
        image = copied;
        for (const [name, args] of asks) expect(sizeOfPng(await run(name, [...args])), name).toEqual([9, 5]);
    });
    it("stays as it is when it is a PNG already, no picture, or broken", async () => {
        const broken = join(folder, "broken");
        for (const bytes of [Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 1]), Buffer.from("%!PS a document"), Buffer.from("RIFF....WEBPbroken")]) {
            image = bytes;
            for (const [name, args] of asks) expect(await run(name, [...args]), name).toEqual(bytes);
            writeFileSync(broken, bytes);
            expect(await run("ccc-clipboard-png", [broken])).toEqual(bytes);
        }
    });
});
