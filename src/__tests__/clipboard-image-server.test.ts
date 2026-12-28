import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter, once } from "events";
import { PassThrough, Writable } from "stream";
import { createServer, request, type Server } from "http";
import { basename, resolve, join } from "path";
import { fileURLToPath } from "url";
import { createHash } from "crypto";
import { tmpdir } from "os";
import { truncateSync, existsSync, readFileSync, mkdirSync, mkdtempSync, writeFileSync, rmSync, statSync, symlinkSync, chmodSync, renameSync } from "fs";
import { answering, hostPrograms, type Answer } from "./helpers/clipboard-programs.js";
import { fileSymlinkOrSkip } from "./helpers/file-symlink-fixture.js";
import {createSlackSizedClipboardImageFixture, slackClipboardImageMinimums} from "./helpers/clipboard-image-fixture.js";

const native = vi.hoisted(() => ({ spawn: vi.fn(), ask: vi.fn<(command: string, args: string[]) => Answer>(), platform: "win32", home: "" }));
vi.mock("child_process", async () => ({ ...await vi.importActual<typeof import("child_process")>("child_process"), spawn: native.spawn, spawnSync: () => { throw new Error("Nothing may hold up the server"); } }));
vi.mock("os", async () => ({ ...await vi.importActual<typeof import("os")>("os"), platform: () => native.platform, homedir: () => native.home }));
vi.mock("@ccc/device-lab/windows-system-powershell.js", async () => ({
    ...await vi.importActual<typeof import("@ccc/device-lab/windows-system-powershell.js")>("@ccc/device-lab/windows-system-powershell.js"),
    canonicalWindowsPowerShellPath: () => "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
}));

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1ioAAAAASUVORK5CYII=", "base64");
const marker = "<<<CCC_CB_DONE>>>";
type State = { sequence: number; text: string | null; image: Buffer | null };
type Fault = "json" | "partial" | "eof" | "process" | "stdin" | "schema" | null;
let state: State;
let fault: Fault;
let unstable: boolean;
let splitFrames: boolean;
let snapshotReads: number;
let afterSnapshot: (() => void) | undefined;
let nativeSnapshotOverride: Record<string, unknown> | undefined;
let server: Server | undefined;
let port: number;
let mod: typeof import("../clipboard-server.js");
let children: ReturnType<typeof fakeProcess>[];
let token: string;

function fakeProcess() {
    const proc = Object.assign(new EventEmitter(), {
        stdin: null as unknown as Writable, stdout: new PassThrough(), stderr: new PassThrough(),
        killed: false, exitCode: null as number | null, kill: vi.fn(),
    });
    let scheduled: ReturnType<typeof setTimeout> | undefined;
    const commands: string[] = [];
    let busy = false;
    proc.kill.mockImplementation(() => { proc.killed = true; if (scheduled) clearTimeout(scheduled); return true; });
    function next() {
        if (busy || !commands.length || proc.killed) return;
        busy = true;
        const wireCommand = commands.shift()!;
        const encoded = /FromBase64String\('([A-Za-z0-9+/=]+)'\)/.exec(wireCommand);
        const command = encoded ? Buffer.from(encoded[1], "base64").toString("utf16le") : wireCommand;
        // Model an actual helper: commands execute serially, independent of how many
        // JavaScript listeners have been attached by concurrent HTTP requests.
        scheduled = setTimeout(() => {
            const reading = command.includes("ConvertTo-Json") || command.trim() === "READ";
            let value: unknown;
            if (reading) {
                snapshotReads++;
                value = nativeSnapshotOverride ?? { marker: state.sequence, changeCount: state.sequence,
                    targets: state.image ? ["image/png"] : state.text ? ["text/plain"] : [],
                    text: state.text, imagePng: state.image?.toString("base64") ?? null };
                afterSnapshot?.();
                if (unstable) state.sequence++;
                if (fault === "schema") value = { marker: state.sequence, changeCount: state.sequence };
                if (fault === "eof") { proc.stdout.emit("end"); proc.exitCode = 1; proc.emit("exit", 1); return; }
                if (fault === "process") { proc.emit("error", new Error("native unavailable")); return; }
                if (fault === "stdin") { proc.stdin.emit("error", new Error("EPIPE")); return; }
            } else value = native.platform === "darwin" ? { changeCount: state.sequence } : state.sequence;
            const body = reading && fault === "json" ? "{broken-json" : JSON.stringify(value);
            const frame = Buffer.from(body + (reading && fault === "partial" ? "" : `\r\n${marker}\r\n`));
            if (splitFrames) {
                // Deliberately split within UTF-8 characters and within the delimiter.
                for (let offset = 0; offset < frame.length; offset += 2) proc.stdout.emit("data", frame.subarray(offset, offset + 2));
            } else proc.stdout.emit("data", frame);
            busy = false;
            next();
        }, 8);
    }
    proc.stdin = new Writable({ write(chunk, _encoding, done) { commands.push(chunk.toString()); done(); next(); } });
    return proc;
}

const originalProcessPlatform = process.platform;
const fixtureHomeKeys = ["HOME", "USERPROFILE", "TMPDIR"] as const;
let fixtureHome: string;
let helperBinary: string;
let originalHomeEnvironment: Record<typeof fixtureHomeKeys[number], string | undefined>;

beforeEach(async () => {
    fixtureHome = mkdtempSync(join(tmpdir(), "ccc-private-clipboard-image-server-"));
    originalHomeEnvironment = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, TMPDIR: process.env.TMPDIR };
    for (const key of fixtureHomeKeys) process.env[key] = fixtureHome;
    native.home = fixtureHome;
    const helperHash = createHash("sha256").update(readFileSync(fileURLToPath(new URL("../../scripts/clipboard-helper-darwin.m", import.meta.url)))).digest("hex").slice(0, 16);
    const helperDirectory = join(fixtureHome, ".ccc", "run", "bin"); mkdirSync(helperDirectory, {recursive: true, mode: 0o700});
    helperBinary = join(helperDirectory, `clipboard-helper-darwin-${helperHash}`);
    // Native execution is mocked below; the real private filesystem still
    // supplies the complete executable artifact that readiness must qualify.
    writeFileSync(helperBinary, "fixture complete native executable\n", {mode: 0o700});
    Object.defineProperty(process, "platform", { configurable: true, get: () => native.platform });
    vi.resetModules();
    vi.clearAllMocks();
    native.platform = "win32";
    state = { sequence: 1, text: null, image: png };
    fault = null;
    unstable = false;
    splitFrames = false;
    snapshotReads = 0;
    afterSnapshot = undefined;
    nativeSnapshotOverride = undefined;
    children = [];
    server = undefined;
    token = "image-test-token";
    native.spawn.mockImplementation((command: string, args: string[]) => { if (hostPrograms.includes(command)) return answering(native.ask(command, args)); const proc = fakeProcess(); children.push(proc); return proc; });
    native.ask.mockReturnValue({ status: 1, stdout: Buffer.alloc(0) });
    mod = await import("../clipboard-server.js");
});

afterEach(async () => {
    for (const child of children) child.kill();
    if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server!.close(() => resolve())); }
    Object.defineProperty(process, "platform", { configurable: true, value: originalProcessPlatform });
    for (const key of fixtureHomeKeys) {
        const value = originalHomeEnvironment[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
    rmSync(fixtureHome, { recursive: true, force: true });
});

async function start(platform: "windows" | "darwin" = "windows") {
    native.platform = platform === "darwin" ? "darwin" : "win32";
    const instance = mod.createClipboardServer(token, platform);
    server = instance.server;
    port = await instance.start("127.0.0.1");
}

function get(path: string, auth = token) {
    return new Promise<{ status: number; body: Buffer; marker?: string | string[] }>((resolve, reject) => {
        const req = request({ host: "127.0.0.1", port, path: `/clipboard/${path}`, headers: { Authorization: `Bearer ${auth}` } }, res => {
            const chunks: Buffer[] = [];
            res.on("data", chunk => chunks.push(chunk));
            res.on("end", () => resolve({ status: res.statusCode!, body: Buffer.concat(chunks), marker: res.headers["x-ccc-clipboard-marker"] }));
        });
        req.on("error", reject);
        req.end();
    });
}

describe("Darwin image change notifications", () => {
    it("authenticates, refuses malformed counters and never sends image bytes to waiting listeners", async () => {
        await start("darwin");
        expect((await get("changes?after=1", "wrong")).status).toBe(401);
        expect((await get("changes?after=1&after=2")).status).toBe(400);
        expect(children).toHaveLength(0);
        const current = await get("image/png");
        expect(current.marker).toBe("1");
        const pending = [1, 2, 3].map(() => get("changes?after=1"));
        await new Promise(resolve => setTimeout(resolve, 50));
        state = { sequence: 2, image: null, text: "now text" };
        for (const result of await Promise.all(pending)) {
            expect(result.status).toBe(200);
            expect(result.body.length).toBe(0);
        }
        expect(snapshotReads).toBe(1);
        const empty = await get("image/png");
        expect(empty.status).toBe(204);
        expect(empty.marker).toBe("2");
        state = { sequence: 3, image: png, text: null };
        // The change occurred BEFORE subscribing. The old header still wakes the client.
        expect((await get("changes?after=2")).status).toBe(200);
        expect((await get("image/png")).body).toEqual(png);
    });

    it("releases unchanged listeners and serializes marker queries with split native frames", async () => {
        await start("darwin");
        splitFrames = true;
        const [wait, image] = await Promise.all([get("changes?after=1"), get("image/png")]);
        expect(wait.status).toBe(204);
        expect(image.body).toEqual(png);
        expect(children).toHaveLength(1);
    });
});

describe.each(["windows", "darwin"] as const)("real HTTP %s native image reads", platform => {
    it("delivers a Slack-sized generated image to HTTP and Codex consumers before replacing it with text", async () => {
        const fixture = createSlackSizedClipboardImageFixture();
        expect(fixture.png.length).toBeGreaterThanOrEqual(slackClipboardImageMinimums.pngBytes);
        expect(fixture.rgbaBytes).toBeGreaterThanOrEqual(slackClipboardImageMinimums.rgbaBytes);
        state = {sequence: 2, text: null, image: fixture.png};
        await start(platform);
        const {readClipboardImagePng} = await import("../codex-clipboard-image.js");
        const [targets, image, codex] = await Promise.all([get("targets"), get("image/png"), readClipboardImagePng(`http://127.0.0.1:${port}`, token)]);
        expect(targets.status).toBe(200); expect(targets.body.toString()).toContain("image/png");
        expect(image.status).toBe(200); expect(image.body.length).toBe(fixture.png.length);
        expect(createHash("sha256").update(image.body).digest("hex")).toBe(fixture.sha256);
        expect(codex).not.toBeNull(); expect(codex!.length).toBe(fixture.png.length);
        expect(createHash("sha256").update(codex!).digest("hex")).toBe(fixture.sha256);
        state = {sequence: 3, image: null, text: "ccc-slack-sized-image-replaced-by-text 한글 😀"};
        const [text, absentImage, absentCodex, textTargets] = await Promise.all([get("text"), get("image/png"),
            readClipboardImagePng(`http://127.0.0.1:${port}`, token), get("targets")]);
        expect(text.status).toBe(200); expect(text.body.toString()).toBe(state.text);
        expect(absentImage.status).toBe(204); expect(absentImage.body.length).toBe(0); expect(absentCodex).toBeNull();
        expect(textTargets.body.toString()).not.toContain("image/png");
    });

    it("isolates concurrent target checks and image consumers on one persistent helper", async () => {
        await start(platform);
        const { readClipboardImagePng } = await import("../codex-clipboard-image.js");
        const [targets, image, codex] = await Promise.all([get("targets"), get("image/png"), readClipboardImagePng(`http://127.0.0.1:${port}`, token)]);
        expect(targets.status).toBe(200);
        expect(targets.body.toString()).toContain("image/png");
        expect(image.body).toEqual(png);
        expect(codex).toEqual(png);
        expect(children).toHaveLength(1);
        if (platform === "windows") expect(native.spawn.mock.calls[0][1]).toContain("-STA");
        else expect(native.spawn.mock.calls[0][0]).toBe(helperBinary);
    });

    it("treats literal delimiter text as data and reconstructs split UTF-8 frames", async () => {
        state = { sequence: 2, image: null, text: `한글 😀 ${marker}\ntrailing\n` };
        splitFrames = true;
        await start(platform);
        const result = await get("text");
        expect(result.status).toBe(200);
        expect(result.body.toString()).toBe(state.text);
    });

    it.each(["json", "schema", "eof", "process", "stdin"] as const)("returns 503 for %s failure and recovers under the same marker", async problem => {
        await start(platform);
        fault = problem;
        const failed = await get("targets");
        expect(failed.status).toBe(503);
        expect(failed.body.length).toBeLessThan(256);
        expect(failed.body.toString()).not.toContain("native unavailable");
        fault = null;
        const recovered = await get("targets");
        expect(recovered.status).toBe(200);
        expect(recovered.body.toString()).toContain("image/png");
    });

    it("does not return or cache complete-looking JSON without the response terminator", async () => {
        await start(platform);
        fault = "partial";
        expect((await get("targets")).status).toBe(503);
        fault = null;
        expect((await get("image/png")).body).toEqual(png);
    });

    it("bounds retry when clipboard sequence changes during every snapshot", async () => {
        await start(platform);
        unstable = true;
        expect((await get("targets")).status).toBe(503);
        expect(snapshotReads).toBeGreaterThan(0);
        expect(snapshotReads).toBeLessThanOrEqual(3);
        unstable = false;
        expect((await get("image/png")).body).toEqual(png);
    });

    it("retries a snapshot changed during capture before exposing its old image", async () => {
        await start(platform);
        afterSnapshot = () => {
            afterSnapshot = undefined;
            state = { sequence: 2, image: null, text: "new coherent text" };
        };
        const text = await get("text");
        expect(text.status).toBe(200);
        expect(text.body.toString()).toBe("new coherent text");
        expect(snapshotReads).toBeGreaterThanOrEqual(2);
        expect((await get("targets")).body.toString()).not.toContain("image/png");
    });

    it("exposes image, text, empty, then identical image transitions", async () => {
        await start(platform);
        for (const next of [
            { sequence: 1, image: png, text: null },
            { sequence: 2, image: null, text: "plain text" },
            { sequence: 3, image: null, text: null },
            { sequence: 4, image: png, text: null },
        ]) {
            state = next;
            const targets = await get("targets");
            const image = await get("image/png");
            const text = await get("text");
            expect(targets.body.toString().includes("image/png")).toBe(Boolean(next.image));
            expect(image.status).toBe(next.image ? 200 : 204);
            expect(image.body).toEqual(next.image ?? Buffer.alloc(0));
            expect(text.status).toBe(next.text ? 200 : 204);
            expect(text.body.toString()).toBe(next.text ?? "");
        }
    });

    it("expires negative cache even when delayed image rendering does not change the marker", async () => {
        state.image = null;
        await start(platform);
        expect((await get("targets")).status).toBe(204);
        state.image = png;
        await new Promise(resolve => setTimeout(resolve, mod.CACHE_TTL_MS + 40));
        expect((await get("targets")).body.toString()).toContain("image/png");
    });
});

it.each(["1", "null", "[]", '{"marker":1}', '{"changeCount":1}'])("rejects non-READ schema %s", json => {
    expect(mod.parseWindowsClipboardSnapshot(json)).toBeNull();
    expect(mod.parseDarwinHelperOutput(json)).toBeNull();
});

it("never advertises an image target without captured bytes", () => {
    const json = JSON.stringify({ marker: 1, changeCount: 1, targets: ["image/png", "text/plain"], imagePng: null, text: "plain" });
    for (const parse of [mod.parseWindowsClipboardSnapshot, mod.parseDarwinHelperOutput]) {
        const result = parse(json);
        expect(result).not.toBeNull();
        expect(result!.targets).not.toContain("image/png");
        expect(result!.text?.toString()).toBe("plain");
    }
});

it("preserves multi-megabyte image payloads in both native snapshot parsers", () => {
    const bytes = Buffer.alloc(4 * 1024 * 1024, 0xab);
    png.copy(bytes);
    const json = JSON.stringify({ marker: 1, changeCount: 1, targets: ["image/png"], imagePng: bytes.toString("base64"), text: null });
    for (const parse of [mod.parseWindowsClipboardSnapshot, mod.parseDarwinHelperOutput]) {
        const result = parse(json);
        expect(result).not.toBeNull();
        expect(result!.imagePng?.equals(bytes)).toBe(true);
        expect(result!.targets).toContain("image/png");
    }
});

it.each(["iVBOR", "%%%="])("rejects malformed image base64 %s instead of reporting an image", imagePng => {
    const json = JSON.stringify({ marker: 1, changeCount: 1, targets: ["image/png"], text: null, imagePng });
    expect(mod.parseWindowsClipboardSnapshot(json)).toBeNull();
    expect(mod.parseDarwinHelperOutput(json)).toBeNull();
});

it.skipIf(process.platform === "win32")("serves actual Claude shell target/image requests and the Codex reader concurrently", async () => {
    await start();
    const { spawn } = await vi.importActual<typeof import("child_process")>("child_process");
    const { readClipboardImagePng } = await import("../codex-clipboard-image.js");
    const fixtureRoot = mkdtempSync(join(tmpdir(), "ccc-image-shims-"));
    const metadataRoot = join(fixtureRoot, ".ccc", "clipboard");
    mkdirSync(metadataRoot, { recursive: true });
    const portFile = join(metadataRoot, "clipboard.port");
    writeFileSync(portFile, `${port}:${token}`, { mode: 0o600 });
    let decoyRequests = 0;
    const decoy = createServer((_req, res) => { decoyRequests++; res.writeHead(500); res.end(); });
    await new Promise<void>((resolve) => decoy.listen(0, "127.0.0.1", resolve));
    const decoyAddress = decoy.address();
    if (!decoyAddress || typeof decoyAddress === "string") throw new Error("Decoy failed to bind");
    const decoyPort = decoyAddress.port;
    for (const name of ["xclip", "wl-paste"]) {
        const source = readFileSync(resolve(`scripts/clipboard-shims/${name}`), "utf8");
        expect(source).toContain("/run/ccc/clipboard.port");
        const isolated = source.replaceAll("/run/ccc/clipboard.port", '"$CCC_TEST_PORT_FILE"');
        expect(isolated).not.toContain("/run/ccc/clipboard.port");
        writeFileSync(join(fixtureRoot, name), isolated, { mode: 0o600 });
    }
    async function shell(name: string, args: string[]) {
        const proc = spawn("sh", [join(fixtureRoot, name), ...args], { env: { ...process.env,
            ENV: "", BASH_ENV: "", HOME: fixtureRoot, TMPDIR: fixtureRoot, CCC_TEST_PORT_FILE: portFile,
            CCC_CLIPBOARD_URL: `http://127.0.0.1:${decoyPort}`, CCC_CLIPBOARD_TOKEN: "stale-fixture-token" }, stdio: ["ignore", "pipe", "pipe"] });
        const out: Buffer[] = [];
        proc.stdout.on("data", chunk => out.push(chunk));
        const [code] = await once(proc, "close");
        expect(code).toBe(0);
        return Buffer.concat(out);
    }
    try {
        const [targets, image, codex] = await Promise.all([
            shell("xclip", ["-selection", "clipboard", "-t", "TARGETS", "-o"]),
            shell("wl-paste", ["--type", "image/png"]),
            readClipboardImagePng(`http://127.0.0.1:${port}`, token),
        ]);
        expect(targets.toString()).toContain("image/png");
        expect(image).toEqual(png);
        expect(codex).toEqual(png);
        expect(decoyRequests).toBe(0);
    } finally {
        decoy.closeAllConnections();
        await new Promise<void>((resolve) => decoy.close(() => resolve()));
        rmSync(fixtureRoot, { recursive: true, force: true });
    }
});


describe("Darwin helper generation readiness", () => {
    it.runIf(originalProcessPlatform !== "win32").each([
        ["bin", "symlink"], ["bin", "writable"],
        ["run", "symlink"], ["run", "writable"],
        ["ccc-root", "symlink"], ["ccc-root", "writable"],
    ] as const)("refuses native helper readiness through a %s %s ancestor", async (ancestor, unsafe) => {
        const directory = ancestor === "bin" ? join(fixtureHome, ".ccc", "run", "bin")
            : ancestor === "run" ? join(fixtureHome, ".ccc", "run") : join(fixtureHome, ".ccc");
        const legacy = join(fixtureHome, ".ccc", "run", "bin", "clipboard-helper-darwin");
        writeFileSync(legacy, "previous helper must remain untouched\n", {mode: 0o700});
        const legacyBytes = readFileSync(legacy), legacyInode = statSync(legacy).ino;
        const currentBytes = readFileSync(helperBinary), currentInode = statSync(helperBinary).ino;
        if (unsafe === "symlink") {
            const relocated = join(fixtureHome, `relocated-${ancestor}`);
            renameSync(directory, relocated); symlinkSync(relocated, directory, "dir");
        } else chmodSync(directory, 0o777);
        native.spawn.mockImplementation((command: string) => {
            const proc = fakeProcess(); children.push(proc);
            if (command !== helperBinary && command !== legacy) {
                queueMicrotask(() => {proc.exitCode = 1; proc.emit("exit", 1); proc.emit("close", 1);});
            }
            return proc;
        });
        await start("darwin");
        expect((await get("targets")).status).toBe(503);
        expect(native.spawn.mock.calls.some(([command]) => command === helperBinary || command === legacy),
            "Unsafe native helper ancestry must not authorize helper execution").toBe(false);
        expect(readFileSync(legacy)).toEqual(legacyBytes); expect(statSync(legacy).ino).toBe(legacyInode);
        expect(readFileSync(helperBinary)).toEqual(currentBytes); expect(statSync(helperBinary).ino).toBe(currentInode);
    });

    it.runIf(originalProcessPlatform === "darwin")("converts native TIFF when a private pasteboard advertises an empty PNG", async () => {
        native.platform = "darwin";
        const nativeProcesses = await vi.importActual<typeof import("child_process")>("child_process");
        const source = fileURLToPath(new URL("../../scripts/clipboard-helper-darwin.m", import.meta.url));
        const witness = join(fixtureHome, "native-empty-png-witness.m"), executable = join(fixtureHome, "native-empty-png-witness");
        // Include the candidate's exact conversion function in the same native
        // translation unit. Only main is renamed; no conversion is mirrored.
        writeFileSync(witness, `#define main ccc_shipped_helper_main
#include ${JSON.stringify(source)}
#undef main
int main(void) {
  @autoreleasepool {
    NSPasteboard *board = [NSPasteboard pasteboardWithUniqueName];
    NSBitmapImageRep *image = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:1 pixelsHigh:1 bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:4 bitsPerPixel:32];
    if (!board || !image) return 2;
    unsigned char *pixel = [image bitmapData]; pixel[0] = 17; pixel[1] = 93; pixel[2] = 181; pixel[3] = 255;
    NSData *tiff = [image TIFFRepresentation];
    [board declareTypes:@[NSPasteboardTypePNG, NSPasteboardTypeTIFF] owner:nil];
    [board setData:[NSData data] forType:NSPasteboardTypePNG];
    [board setData:tiff forType:NSPasteboardTypeTIFF];
    if ([board dataForType:NSPasteboardTypePNG].length != 0 || [board dataForType:NSPasteboardTypeTIFF].length == 0) { [board releaseGlobally]; return 3; }
    NSData *captured = PNGDataFromPasteboard(board);
    NSBitmapImageRep *decoded = captured.length ? [NSBitmapImageRep imageRepWithData:captured] : nil;
    BOOL valid = captured.length > 0 && decoded.pixelsWide == 1 && decoded.pixelsHigh == 1;
    printf("{\\"valid\\":%s,\\"pngBytes\\":%lu,\\"tiffBytes\\":%lu}\\n", valid ? "true" : "false", (unsigned long)captured.length, (unsigned long)tiff.length);
    [board releaseGlobally]; return valid ? 0 : 4;
  }
}
`, {mode: 0o600});
        const compiled = nativeProcesses.spawnSync("/usr/bin/clang", ["-fobjc-arc", "-framework", "Cocoa", witness, "-o", executable], {encoding: "utf8", timeout: 120000});
        expect(compiled.error).toBeUndefined(); expect(compiled.status, compiled.stderr).toBe(0);
        const result = nativeProcesses.spawnSync(executable, [], {encoding: "utf8", timeout: 120000});
        expect(result.error).toBeUndefined(); expect(result.status, result.stderr).toBe(0);
        const observed: {valid: boolean; pngBytes: number; tiffBytes: number} = JSON.parse(result.stdout.trim());
        expect(observed.valid).toBe(true); expect(observed.pngBytes).toBeGreaterThan(0); expect(observed.tiffBytes).toBeGreaterThan(0);
    }, 45_000);

    it.runIf(originalProcessPlatform === "darwin")("keeps a native empty PNG plus file URL frame valid for the image-file fallback", async () => {
        native.platform = "darwin";
        const nativeProcesses = await vi.importActual<typeof import("child_process")>("child_process");
        const source = fileURLToPath(new URL("../../scripts/clipboard-helper-darwin.m", import.meta.url));
        const witness = join(fixtureHome, "native-empty-png-file-url.m"), executable = join(fixtureHome, "native-empty-png-file-url");
        const imagePath = join(fixtureHome, "generated-file-url-image.png"), inputPath = join(fixtureHome, "native-read-command");
        writeFileSync(imagePath, png, {mode: 0o600}); writeFileSync(inputPath, "READ\n", {mode: 0o600});
        // The exact shipped main reads only the unique private pasteboard:
        // redirect its class accessor inside this isolated native process and
        // restore it even if the candidate exits the read loop early.
        writeFileSync(witness, `#define main ccc_shipped_helper_main
#include ${JSON.stringify(source)}
#undef main
#import <objc/runtime.h>
static NSPasteboard *ccc_fixture_board;
static id ccc_fixture_general_pasteboard(id receiver, SEL selector) { return ccc_fixture_board; }
int main(int argc, const char *argv[]) {
  @autoreleasepool {
    if (argc != 3) return 2;
    ccc_fixture_board = [NSPasteboard pasteboardWithUniqueName];
    NSURL *url = [NSURL fileURLWithPath:[[NSString alloc] initWithUTF8String:argv[2]]];
    [ccc_fixture_board declareTypes:@[NSPasteboardTypePNG, NSPasteboardTypeFileURL] owner:nil];
    [ccc_fixture_board setData:[NSData data] forType:NSPasteboardTypePNG];
    [ccc_fixture_board setString:url.absoluteString forType:NSPasteboardTypeFileURL];
    if ([ccc_fixture_board dataForType:NSPasteboardTypePNG].length != 0
        || [ccc_fixture_board dataForType:NSPasteboardTypeTIFF].length != 0
        || [ccc_fixture_board stringForType:NSPasteboardTypeString] != nil
        || ![[ccc_fixture_board stringForType:NSPasteboardTypeFileURL] isEqualToString:url.absoluteString]) {
      [ccc_fixture_board releaseGlobally]; return 3;
    }
    if (!freopen(argv[1], "r", stdin)) { [ccc_fixture_board releaseGlobally]; return 4; }
    Method accessor = class_getClassMethod([NSPasteboard class], @selector(generalPasteboard));
    if (!accessor) { [ccc_fixture_board releaseGlobally]; return 5; }
    IMP previous = method_setImplementation(accessor, (IMP)ccc_fixture_general_pasteboard);
    int status = 6;
    @try { status = ccc_shipped_helper_main(0, NULL); }
    @finally { method_setImplementation(accessor, previous); [ccc_fixture_board releaseGlobally]; ccc_fixture_board = nil; }
    return status;
  }
}
`, {mode: 0o600});
        const compiled = nativeProcesses.spawnSync("/usr/bin/clang", ["-fobjc-arc", "-framework", "Cocoa", witness, "-o", executable], {encoding: "utf8", timeout: 120000});
        expect(compiled.error).toBeUndefined(); expect(compiled.status, compiled.stderr).toBe(0);
        const result = nativeProcesses.spawnSync(executable, [inputPath, imagePath], {encoding: "utf8", timeout: 120000});
        expect(result.error).toBeUndefined(); expect(result.status, result.stderr).toBe(0);
        const lines = result.stdout.trim().split(/\r?\n/);
        expect(lines).toHaveLength(2); expect(lines[1]).toBe(marker);
        const captured = mod.parseDarwinHelperOutput(lines[0]);
        expect(captured).not.toBeNull(); expect(captured!.targets).toEqual([]);
        expect(captured!.text).toBeNull(); expect(captured!.imagePng).toBeNull();
        expect(captured!.marker).toMatch(/^\d+$/);
        // Keep the real native frame intact at the HTTP boundary. Only the
        // subsequent file-URL lookup is an isolated fixture source; the
        // fallback reads the actual generated PNG from this private home.
        nativeSnapshotOverride = JSON.parse(lines[0]);
        state = {sequence: Number(captured!.marker), image: null, text: null};
        native.ask.mockImplementation(command => ({status: command === "osascript" ? 0 : 1,
            stdout: command === "osascript" ? Buffer.from(imagePath) : Buffer.alloc(0) }));
        await start("darwin");
        expect((await get("image/png")).body).toEqual(png);
        expect((await get("text")).status).toBe(204);
    }, 45_000);

    it.runIf(originalProcessPlatform !== "win32").each(["stale-global", "empty-current", "nonexecutable-current", "symlink-current"] as const)("does not execute a %s artifact as the current native helper", async artifact => {
        const legacy = join(fixtureHome, ".ccc", "run", "bin", "clipboard-helper-darwin");
        writeFileSync(legacy, "fixture previously shipped executable\n", {mode: 0o700});
        const legacyBytes = readFileSync(legacy), legacyInode = statSync(legacy).ino;
        rmSync(helperBinary);
        if (artifact === "empty-current") writeFileSync(helperBinary, "", {mode: 0o700});
        if (artifact === "nonexecutable-current") writeFileSync(helperBinary, "partial current executable\n", {mode: 0o600});
        if (artifact === "symlink-current") symlinkSync(legacy, helperBinary);
        native.spawn.mockImplementation((command: string) => {
            if (command === legacy || command === helperBinary) throw new Error("Unqualified helper execution");
            const proc = fakeProcess(); children.push(proc);
            // The isolated compiler/fallback process fails; no real host
            // clipboard or compiler is invoked by this framing test.
            queueMicrotask(() => {proc.exitCode = 1; proc.emit("exit", 1); proc.emit("close", 1);});
            return proc;
        });
        await start("darwin");
        expect((await get("targets")).status).toBe(503);
        expect(native.spawn.mock.calls.some(([command]) => command === legacy || command === helperBinary)).toBe(false);
        expect(readFileSync(legacy)).toEqual(legacyBytes); expect(statSync(legacy).ino).toBe(legacyInode);
    });
});

describe("macOS native image fallback reaches the Codex reader", () => {
    it("tries pngpaste after a valid native snapshot has no image", async () => {
        state = { sequence: 1, image: null, text: "image caption" };
        native.ask.mockImplementation(command => ({ status: command === "pngpaste" ? 0 : 1,
            stdout: command === "pngpaste" ? png : Buffer.alloc(0) }));
        await start("darwin");
        const { readClipboardImagePng } = await import("../codex-clipboard-image.js");
        expect(await readClipboardImagePng(`http://127.0.0.1:${port}`, token)).toEqual(png);
        expect((await get("text")).body.toString()).toBe("image caption");
    });

    it("recovers a local PNG from a copied file without pngpaste, beside its name", async () => {
        const root = mkdtempSync(join(tmpdir(), "ccc-darwin-image-"));
        try {
            const path = join(root, "한글 image.png");
            writeFileSync(path, png);
            state = { sequence: 1, image: null, text: "한글 image.png" };
            native.ask.mockImplementation(command => ({ status: command === "osascript" ? 0 : 1,
                stdout: command === "osascript" ? Buffer.from(path) : Buffer.alloc(0) }));
            await start("darwin");
            const { readClipboardImagePng } = await import("../codex-clipboard-image.js");
            expect(await readClipboardImagePng(`http://127.0.0.1:${port}`, token)).toEqual(png);
        } finally { rmSync(root, { recursive: true, force: true }); }
    });

    it.runIf(originalProcessPlatform !== "win32")("takes the copied files from the answer of the helper itself", async () => {
        const path = join(fixtureHome, "one\nline break.png");
        writeFileSync(path, png);
        nativeSnapshotOverride = { changeCount: 1, targets: ["text/plain"], text: "names", files: [join(fixtureHome, "note.txt"), path] };
        await start("darwin");
        expect((await get("image/png")).body).toEqual(png);
        expect(native.ask).not.toHaveBeenCalled();
    });

    it("gives the picture of a copied file, not the icon that comes with it, before the helper is there", async () => {
        const path = join(fixtureHome, "photo.png"), icon = `«data PNGf${Buffer.concat([png, Buffer.from("icon")]).toString("hex")}»`;
        writeFileSync(path, png); rmSync(helperBinary);
        let file = path;
        native.ask.mockImplementation((command, args) => command === "pbpaste" ? { status: 0, stdout: Buffer.from(basename(file)) }
            : command === "pngpaste" ? { status: 0, stdout: Buffer.from("icon") }
                : { status: 0, stdout: Buffer.from(args.join(" ").includes("PNGf") ? icon : file) });
        await start("darwin");
        expect((await get("image/png")).body).toEqual(png);
        file = join(fixtureHome, "note.txt");
        await vi.waitFor(async () => expect((await get("text")).body.toString()).toBe("note.txt"));
        expect((await get("image/png")).status).toBe(204);
    });

    it("delivers file snapshot bytes without a share and refuses path arguments and oversized files", async () => {
        const root = mkdtempSync(join(tmpdir(), "ccc-image-rpc-"));
        try {
            const path = join(root, "한글.webp");
            const bytes = Buffer.from("RIFF....WEBP");
            writeFileSync(path, bytes);
            state = { sequence: 1, image: null, text: path };
            native.ask.mockImplementation(command => command === "osascript" ? { status: 0, stdout: Buffer.from(path) } : { status: 1, stdout: Buffer.alloc(0) });
            await start("darwin");
            expect((await get("image/png", "bad")).status).toBe(401);
            expect((await get("image/png?path=" + encodeURIComponent(path))).status).toBe(404);
            expect((await get("image/png")).body).toEqual(bytes);
            expect((await get("text")).status).toBe(204);
            expect(existsSync(join(fixtureHome, ".ccc/run/clipboard-files"))).toBe(false);
            truncateSync(path, 32 * 1024 * 1024 + 1);
            state = { sequence: 3, image: null, text: path };
            expect((await get("image/png")).status).toBe(204);
            expect((await get("text")).body.toString()).toBe(path);
            expect(mod.parseClipboardFileUriList("file://remote/tmp/image.jpg")).toEqual([]);
        } finally { rmSync(root, { recursive: true, force: true }); }
    });

    it("does not follow a link to an image file", async context => {
        const root = mkdtempSync(join(tmpdir(), "ccc-image-rpc-"));
        try {
            const path = join(root, "한글.webp"), link = join(root, "link.png");
            writeFileSync(path, "RIFF....WEBP");
            fileSymlinkOrSkip(context, path, link);
            state = { sequence: 1, image: null, text: link };
            native.ask.mockImplementation(command => command === "osascript" ? { status: 0, stdout: Buffer.from(link) } : { status: 1, stdout: Buffer.alloc(0) });
            await start("darwin");
            expect((await get("image/png")).status).toBe(204);
        } finally { rmSync(root, { recursive: true, force: true }); }
    });

    it("discards fallback bytes when the pasteboard marker changes", async () => {
        state = { sequence: 1, image: null, text: null };
        native.ask.mockImplementation(command => {
            if (command === "pngpaste" && state.sequence === 1) {
                state = { sequence: 2, image: null, text: "new clipboard" };
                return { status: 0, stdout: png };
            }
            return { status: 1, stdout: Buffer.alloc(0) };
        });
        await start("darwin");
        expect((await get("image/png")).status).toBe(204);
        expect((await get("text")).body.toString()).toBe("new clipboard");
    });

    it("keeps the native image fast path without invoking converters", async () => {
        await start("darwin");
        expect((await get("image/png")).body).toEqual(png);
        expect(native.ask).not.toHaveBeenCalled();
    });
});
