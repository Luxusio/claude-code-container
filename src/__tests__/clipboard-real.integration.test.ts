import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createClipboardServer } from "../clipboard-server.js";
import { readHostProgram } from "../clipboard/adapters/host-programs.js";

/** A picture that can be told from others by its size, whatever format the system keeps it in. */
function png(width: number, height: number): Buffer {
    const part = (type: string, data: Buffer) => {
        const body = Buffer.concat([Buffer.from(type, "latin1"), data]), length = Buffer.alloc(4), sum = Buffer.alloc(4);
        length.writeUInt32BE(data.length); sum.writeUInt32BE(crc32(body));
        return Buffer.concat([length, body, sum]);
    };
    const head = Buffer.alloc(13);
    head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 2], 8);
    const rows = Buffer.concat(Array.from({ length: height }, () => Buffer.concat([Buffer.alloc(1), Buffer.alloc(width * 3, 120)])));
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), part("IHDR", head), part("IDAT", deflateSync(rows)), part("IEND", Buffer.alloc(0))]);
}

type Copied = "picture" | "png" | "beside text" | "files" | "text";
const windows = {
    platform: "windows" as const,
    copy: (what: Copied, values: string[]) => ["powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand", Buffer.from([
        "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.Windows.Forms, System.Drawing",
        `$values = @([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(values.join("\n")).toString("base64")}')).Split([char]10))`,
        "$data = New-Object System.Windows.Forms.DataObject",
        { picture: "$data.SetImage([System.Drawing.Image]::FromFile($values[0]))",
          png: "$data.SetData('PNG', $false, [System.IO.MemoryStream]::new([System.IO.File]::ReadAllBytes($values[0])))",
          "beside text": "$data.SetImage([System.Drawing.Image]::FromFile($values[0])); $data.SetText('caption')",
          files: "$list = New-Object System.Collections.Specialized.StringCollection; $list.AddRange([string[]]$values); $data.SetFileDropList($list)",
          text: "$data.SetText($values[0])" }[what],
        "[System.Windows.Forms.Clipboard]::SetDataObject($data, $true, 20, 100)",
    ].join("\n"), "utf16le").toString("base64")]] as const,
};
const mac = {
    platform: "darwin" as const,
    copy: (what: Copied, values: string[]) => ["osascript", ["-l", "JavaScript", "-e", `ObjC.import("AppKit"); const values = ${JSON.stringify(values)}, board = $.NSPasteboard.generalPasteboard; board.clearContents;
        const file = () => $.NSData.dataWithContentsOfFile(values[0]);
        ${{ picture: "board.writeObjects($([$.NSImage.alloc.initWithContentsOfFile(values[0])]))",
            png: `board.setDataForType(file(), "public.png")`,
            "beside text": `board.setDataForType(file(), "public.png"); board.setStringForType("caption", "public.utf8-plain-text")`,
            // Finder names a file by its number.
            files: "board.writeObjects($(values.map((path, i) => i ? $.NSURL.fileURLWithPath(path) : $.NSURL.fileURLWithPath(path).fileReferenceURL)))",
            text: `board.setStringForType(values[0], "public.utf8-plain-text")` }[what]}`]] as const,
};

// It changes the clipboard, so not on the computer of a developer.
describe.runIf(process.env.CI && (process.platform === "win32" || process.platform === "darwin"))("the real clipboard", () => {
    const system = process.platform === "win32" ? windows : mac;
    let folder = "", server: ReturnType<typeof createClipboardServer>, port = 0;
    const file = (name: string, content: Buffer | string) => { const path = join(folder, name); writeFileSync(path, content); return path; };
    const ask = (what: string) => fetch(`http://127.0.0.1:${port}/clipboard/${what}`, { headers: { Authorization: "Bearer secret" } });
    const copy = async (what: Copied, ...values: string[]) => {
        const [command, args] = system.copy(what, values);
        expect((await readHostProgram(command, args, { timeout: 30_000 })).status).toBe(0);
        // Without a helper a Mac does not tell that the clipboard changed, and an answer counts for 200 ms.
        await new Promise(done => setTimeout(done, 300));
    };
    const picture = async () => {
        const answer = await ask("image/png"), body = Buffer.from(await answer.arrayBuffer());
        return answer.status !== 200 ? answer.status : body.toString("latin1", 1, 4) === "PNG" ? `${body.readUInt32BE(16)}x${body.readUInt32BE(20)}` : body.toString();
    };
    beforeAll(async () => {
        folder = mkdtempSync(join(tmpdir(), "ccc clipboard 한글 "));
        server = createClipboardServer("secret", system.platform);
        port = await server.start("127.0.0.1");
        await copy("text", "something");
        // The first question starts the helper of the system.
        await vi.waitFor(async () => expect((await ask("targets")).status).toBeLessThan(300), { timeout: 60_000, interval: 500 });
    }, 90_000);
    afterAll(async () => {
        server.server.closeAllConnections();
        await new Promise(done => server.server.close(done));
        rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
    });

    it.each(["picture", "png", "beside text"] as const)("gives a copied picture as the picture (%s)", async what => {
        await copy(what, file("source.png", png(31, 17)));
        expect(await picture()).toBe("31x17");
        if (what === "beside text") expect(await (await ask("text")).text()).toBe("caption");
    }, 60_000);
    it("gives the picture of a copied file", async () => {
        await copy("files", file("그림 하나.png", png(23, 11)));
        expect(await picture()).toBe("23x11");
        await copy("files", file("photo.webp", "RIFF....WEBP"));
        expect(await picture()).toBe("RIFF....WEBP");
    }, 60_000);
    it("gives the first picture of several copied files", async () => {
        await copy("files", file("note.txt", "no picture"), file("first.png", png(13, 7)), file("second.png", png(5, 3)));
        expect(await picture()).toBe("13x7");
    }, 60_000);
    it("leaves the path of a picture a text, and gives the picture when the file itself is copied after it", async () => {
        const path = file("path.png", png(9, 6));
        await copy("text", path);
        expect(await picture()).toBe(204);
        expect(await (await ask("text")).text()).toBe(path);
        await copy("files", path);
        expect(await picture()).toBe("9x6");
    }, 60_000);
});
