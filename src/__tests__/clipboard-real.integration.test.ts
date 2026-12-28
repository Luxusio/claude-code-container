import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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

type Copied = "picture" | "png" | "beside text" | "files" | "beside its icon" | "text";
const windows = {
    platform: "windows" as const,
    copy: (what: Copied, values: string[]) => ["powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand", Buffer.from([
        "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.Windows.Forms, System.Drawing",
        `$values = @([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(values.join("\n")).toString("base64")}')).Split([char]10))`,
        "$data = New-Object System.Windows.Forms.DataObject",
        ({ picture: "$data.SetImage([System.Drawing.Image]::FromFile($values[0]))",
          png: "$data.SetData('PNG', $false, [System.IO.MemoryStream]::new([System.IO.File]::ReadAllBytes($values[0])))",
          "beside text": "$data.SetImage([System.Drawing.Image]::FromFile($values[0])); $data.SetText('caption')",
          files: "$list = New-Object System.Collections.Specialized.StringCollection; $list.AddRange([string[]]$values); $data.SetFileDropList($list)",
          text: "$data.SetText($values[0])" } as Partial<Record<Copied, string>>)[what] ?? "throw",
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
            files: `board.writeObjects($(values.map((path, i) => { const item = $.NSPasteboardItem.alloc.init, url = $.NSURL.fileURLWithPath(path);
                item.setStringForType((i ? url : url.fileReferenceURL).absoluteString, "public.file-url"); return item; })))`,
            // The last value is the picture of the icon.
            "beside its icon": `const item = $.NSPasteboardItem.alloc.init;
                item.setStringForType($.NSURL.fileURLWithPath(values[0]).fileReferenceURL.absoluteString, "public.file-url");
                item.setDataForType($.NSImage.alloc.initWithContentsOfFile(values[1]).TIFFRepresentation, "public.tiff");
                board.writeObjects($([item]))`,
            text: `board.setStringForType(values[0], "public.utf8-plain-text")` }[what]};
        // Written values are handed over a moment later, and are lost if this program has ended by then.
        $.NSThread.sleepForTimeInterval(0.5)`]] as const,
};

/** What the server compiles for itself on a Mac, and reads the clipboard with from then on. */
function installHelper() {
    const source = fileURLToPath(new URL("../../scripts/clipboard-helper-darwin.m", import.meta.url));
    const binary = join(homedir(), ".ccc", "run", "bin", `clipboard-helper-darwin-${createHash("sha256").update(readFileSync(source)).digest("hex").slice(0, 16)}`);
    mkdirSync(dirname(binary), { recursive: true, mode: 0o700 });
    execFileSync("cc", ["-framework", "AppKit", "-framework", "Foundation", "-O2", "-o", binary, source]);
    chmodSync(binary, 0o700);
    return binary;
}

// It changes the clipboard, so not on the computer of a developer.
describe.runIf(process.env.CI && (process.platform === "win32" || process.platform === "darwin")).each(process.platform === "darwin" ? ["programs of the system", "helper"] : ["PowerShell"])("the real clipboard, read with: %s", way => {
    const system = process.platform === "win32" ? windows : mac;
    let folder = "", helper = "", server: ReturnType<typeof createClipboardServer>, port = 0;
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
        if (way === "helper") helper = installHelper();
        server = createClipboardServer("secret", system.platform);
        port = await server.start("127.0.0.1");
        await copy("text", "something");
        // The first question starts the helper of the system.
        await vi.waitFor(async () => expect((await ask("targets")).status).toBeLessThan(300), { timeout: 60_000, interval: 500 });
    }, 90_000);
    afterAll(async () => {
        server.server.closeAllConnections();
        await new Promise(done => server.server.close(done));
        if (helper) rmSync(helper);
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
    it.runIf(process.platform === "darwin")("gives the picture of a copied file, not the icon that comes with it", async () => {
        const icon = file("icon.png", png(32, 32));
        await copy("beside its icon", file("picture.png", png(21, 14)), icon);
        expect(await picture()).toBe("21x14");
        await copy("beside its icon", file("note.txt", "no picture"), icon);
        expect(await picture()).toBe(204);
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
