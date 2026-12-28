import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { linuxDisplay, openDetached, readHostProgram, untilLine, utf8Environment } from "../clipboard/adapters/host-programs.js";

let folder: string;
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), "ccc-host-programs-")); });
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); rmSync(folder, { recursive: true, force: true }); });
const node = (code: string) => [process.execPath, ["-e", code]] as const;
const lives = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

describe("a program that shows the clipboard", () => {
    it("gives what it wrote and how it ended", async () => {
        expect(await readHostProgram(...node("process.stdout.write('한글'); process.exitCode = 3"))).toEqual({ stdout: Buffer.from("한글"), status: 3 });
        expect(await readHostProgram(join(folder, "missing"), [])).toEqual({ stdout: Buffer.alloc(0), status: 1 });
    });
    it("is ended when it takes too long, and that is told apart from an empty clipboard", async () => {
        const note = join(folder, "pid");
        const read = await readHostProgram(...node(`require('fs').writeFileSync(${JSON.stringify(note)}, String(process.pid)); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)`), { timeout: 1500 });
        expect(read).toEqual({ stdout: Buffer.alloc(0), status: 1, late: true });
        await vi.waitFor(() => expect(lives(Number(readFileSync(note, "utf8")))).toBe(false), { timeout: 5000 });
    });
    it("is ended when it writes without end", async () => {
        expect(await readHostProgram(...node("const more = () => process.stdout.write('x'.repeat(65536), more); more()"), { most: 1 << 20 })).toEqual({ stdout: Buffer.alloc(0), status: 1, large: true });
    });
    it("reads and writes UTF-8 on a Mac whatever the language of the computer is", () => {
        expect(utf8Environment({ PATH: "/bin", LC_ALL: "C" })).toEqual({ PATH: "/bin", LC_CTYPE: "UTF-8" });
    });
    it("belongs to the screen that its environment names", () => {
        expect([{}, { DISPLAY: ":0" }, { DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0" }].map(linuxDisplay)).toEqual(["", "x11::0", "wayland:wayland-0"]);
    });
});

describe("the end of an answer", () => {
    const mark = "<<<END>>>";
    it.each(["\n", "\r\n"])("is found wherever the answer is cut into pieces (%j)", line => {
        const answer = `text with ${mark} inside${line}and ${mark}`, whole = `${answer}${line}${mark}${line}`;
        for (let size = 1; size <= whole.length; size++) {
            const read = untilLine(mark), found = [];
            for (let at = 0; at < whole.length; at += size) found.push(read(whole.slice(at, at + size)));
            expect(found.pop(), `pieces of ${size}`).toBe(answer);
            expect(found.every(f => f === undefined)).toBe(true);
        }
    });
    it("may come at once, and not in the middle of a line", () => {
        expect(untilLine(mark)(`${mark}\n`)).toBe("");
        const read = untilLine(mark);
        expect(read("a".repeat(100))).toBeUndefined();
        expect(read(`${mark}\n`)).toBeUndefined();
        expect(read(`${mark}\n`)).toBe("a".repeat(100) + mark);
    });
    it("takes a large picture without reading it again for each piece", () => {
        const read = untilLine(mark), piece = "A".repeat(65536), count = 700, started = performance.now();
        for (let i = 0; i < count; i++) read(piece);
        expect(read(`\n${mark}\n`)).toHaveLength(piece.length * count);
        // 43 MB took more than ten seconds before.
        expect(performance.now() - started).toBeLessThan(3000);
    });
});

describe.skipIf(process.platform === "win32")("an address for the browser", () => {
    const opener = (code: string) => { const path = join(folder, "open"); writeFileSync(path, `#!/bin/sh\n${code}\n`); chmodSync(path, 0o700); return path; };
    it("is open when the program that shows it goes on, and that is left alone", async () => {
        const note = join(folder, "pid");
        expect(await openDetached(opener(`echo $$ > ${note}; exec sleep 30`), [], 500)).toBe(true);
        const pid = Number(readFileSync(note, "utf8"));
        expect(lives(pid)).toBe(true);
        process.kill(pid, "SIGKILL");
    });
    it("is not open when the program fails or is missing", async () => {
        expect(await openDetached(opener("exit 0"), [])).toBe(true);
        expect(await openDetached(opener("exit 3"), [])).toBe(false);
        expect(await openDetached(join(folder, "missing"), [])).toBe(false);
    });
});

/** Stand-ins that behave as the real programs do, in front of all others. */
describe.skipIf(process.platform === "win32")("the server", () => {
    async function serve(platform: "linux-x11" | "linux-wayland" | "darwin", programs: Record<string, string>) {
        for (const [name, code] of Object.entries(programs)) { const path = join(folder, name); writeFileSync(path, `#!/bin/sh\n${code}\n`); chmodSync(path, 0o700); }
        vi.stubEnv("HOME", folder);
        vi.stubEnv("PATH", folder + delimiter + process.env.PATH);
        const { createClipboardServer } = await import("../clipboard-server.js"), instance = createClipboardServer("secret", platform), port = await instance.start("127.0.0.1");
        return { ask: (path: string) => fetch(`http://127.0.0.1:${port}${path}`, { headers: { Authorization: "Bearer secret" } }),
            send: (text: string) => fetch(`http://127.0.0.1:${port}/clipboard/text`, { method: "POST", body: text, headers: { Authorization: "Bearer secret", "Content-Type": "text/plain; charset=utf-8" } }),
            end: async () => { instance.server.closeAllConnections(); await new Promise(done => instance.server.close(done)); } };
    }
    /** All of them answer with the text of `clipboard`, and `targets` says what it is offered as. The real xclip gives a text for every type,
     *  and AppleScript turns a text into a file unless it is asked what the clipboard holds. */
    const clipboard = () => join(folder, "clipboard"), picture = () => join(folder, "private.png");
    const programs = {
        xclip: `case " $* " in *" -i "*|*" -in "*) cat > "$HOME/clipboard"; exit;; *" TARGETS "*) cat "$HOME/targets";; *) cat "$HOME/clipboard";; esac`,
        "wl-copy": `cat > "$HOME/clipboard"`, pbcopy: `cat > "$HOME/clipboard"`, pbpaste: `cat "$HOME/clipboard"`,
        "wl-paste": `case " $* " in *" --list-types "*) cat "$HOME/targets";; *) cat "$HOME/clipboard";; esac`,
        osascript: `case "$*" in *"clipboard info"*furl*) grep -q uri-list "$HOME/targets" || exit 0;; *furl*) ;; *) exit 0;; esac; sed 's|^file://||' "$HOME/clipboard"`, pngpaste: "exit 1",
    };
    const offered = { text: "text/plain\nUTF8_STRING\n", files: "text/plain\nUTF8_STRING\ntext/uri-list\nx-special/gnome-copied-files\n" };
    const offer = (as: keyof typeof offered) => writeFileSync(join(folder, "targets"), offered[as]);
    it.each(["linux-x11", "linux-wayland", "darwin"] as const)("%s takes no text for a file, and the file itself still gives its picture", async platform => {
        const { ask, send, end } = await serve(platform, programs);
        writeFileSync(picture(), "picture of the user");
        try {
            for (const text of [picture(), `copy\nfile://${picture()}`, `# a list\n${picture()}\n`, "file://" + picture()]) {
                offer("text");
                expect((await send(text)).status).toBe(204);
                expect(readFileSync(clipboard(), "utf8")).toBe(text);
                expect((await ask("/clipboard/image/png")).status, text).toBe(204);
                expect(await (await ask("/clipboard/text")).text()).toBe(text);
            }
            // The same file, copied as one.
            offer("files");
            await vi.waitFor(async () => expect(await (await ask("/clipboard/image/png")).text()).toBe("picture of the user"), { timeout: 5000 });
        } finally { await end(); }
    });
    it.each(["linux-x11", "linux-wayland"] as const)("%s gives a copied picture, and of several copied files the first picture", async platform => {
        const asked = (args: string) => `case " $* " in *${args}*) cat "$HOME/targets";; *" image/png "*) cat "$HOME/private.png";; *text/uri-list*) cat "$HOME/clipboard";; *) printf caption;; esac`;
        const { ask, end } = await serve(platform, { xclip: asked(`" TARGETS "`), "wl-paste": asked(`" --list-types "`) });
        const gives = async (body: string) => expect(await (await ask("/clipboard/image/png")).text()).toBe(body);
        writeFileSync(picture(), "copied picture");
        writeFileSync(join(folder, "a b.jpg"), "first file");
        writeFileSync(join(folder, "note.txt"), "no picture");
        try {
            writeFileSync(join(folder, "targets"), "text/html\nimage/png\nUTF8_STRING\n");
            await gives("copied picture");
            writeFileSync(clipboard(), ["note.txt", "a%20b.jpg", "private.png"].map(name => `file://${folder}/${name}\r\n`).join(""));
            offer("files");
            await gives("first file");
        } finally { await end(); }
    });
    it.each(["linux-x11", "linux-wayland"] as const)("%s takes no text for the list of files that was there a moment before", async platform => {
        const types = `if [ -e "$HOME/asked" ]; then echo UTF8_STRING; else touch "$HOME/asked"; cat "$HOME/targets"; fi;`;
        const { ask, end } = await serve(platform, { xclip: programs.xclip.replace(`cat "$HOME/targets"`, types), "wl-paste": programs["wl-paste"].replace(`cat "$HOME/targets"`, types) });
        writeFileSync(picture(), "picture of the user");
        offer("files");
        writeFileSync(clipboard(), `copy\nfile://${picture()}`);
        try { expect((await ask("/clipboard/image/png")).status).toBe(204); } finally { await end(); }
    });
    it.each([[20, 200], [33, 204]])("darwin gives a picture of %i MB with status %i, and always the text beside it", async (size, status) => {
        const { ask, end } = await serve("darwin", { ...programs, osascript: `case "$*" in *furl*) exit 1;; esac; printf '«data PNGf'; head -c "$(cat "$HOME/size")" /dev/zero | tr '\\0' 4; printf '»'` });
        writeFileSync(clipboard(), "caption");
        try {
            writeFileSync(join(folder, "size"), String(2 * size * 1024 * 1024));
            const picture = await ask("/clipboard/image/png");
            expect([picture.status, (await picture.arrayBuffer()).byteLength]).toEqual([status, status === 200 ? size * 1024 * 1024 : 0]);
            expect(await (await ask("/clipboard/text")).text()).toBe("caption");
        } finally { await end(); }
    }, 20000);
    it("gives a text of Wayland as it was copied, without a line break of its own", async () => {
        const { ask, end } = await serve("linux-wayland", { "wl-paste": `case " $* " in *" --list-types "*) echo text/plain; exit;; *" --no-newline "*) printf 'git push';; *) echo 'git push';; esac` });
        try { expect(await (await ask("/clipboard/text")).text()).toBe("git push"); } finally { await end(); }
    });
    it("answers others while the owner of the clipboard hangs, and says that it could not read", async () => {
        const note = join(folder, "asked"), { ask, end } = await serve("linux-x11", { xclip: `echo x >> ${note}; exec sleep 30` });
        try {
            const reading = ask("/clipboard/text");
            await vi.waitFor(() => expect(existsSync(note)).toBe(true));
            const started = performance.now();
            expect((await ask("/health")).status).toBe(200);
            expect(performance.now() - started).toBeLessThan(1000);
            expect((await reading).status).toBe(503);
            // Whoever did not answer the first question is not asked the next ones.
            expect(readFileSync(note, "utf8")).toBe("x\n");
        } finally { await end(); }
    }, 15000);
});

describe("the sessions that keep the server", () => {
    const wrongStart = JSON.stringify({ version: 2, pid: process.pid, startToken: "linux:1" });
    async function watch() {
        const locks = join(folder, "locks");
        mkdirSync(locks, { mode: 0o700 });
        const { createSessionWatch } = await import("../clipboard-server.js");
        let time = 0;
        return { remain: createSessionWatch(() => locks, () => time), pass: (ms: number) => { time += ms; }, lock: (name: string, text: string) => writeFileSync(join(locks, name + ".lock"), text, { mode: 0o600 }) };
    }
    it("are gone when their processes are", async () => {
        const { remain, lock } = await watch();
        expect(remain()).toBe(false);
        const ended = spawn(process.execPath, ["-e", ""]);
        await once(ended, "close");
        lock("ended", String(ended.pid));
        expect(remain()).toBe(false);
        lock("unreadable", "?");
        expect(remain()).toBe(true);
    });
    it.runIf(process.platform === "linux")("are proved only now and then, and a number that another process got does not count for ever", async () => {
        const proof = vi.fn();
        vi.doMock("../session-lock-liveness.js", async actual => { const real = await actual<typeof import("../session-lock-liveness.js")>(); return { ...real, sessionLockLiveness: (text: string) => { proof(); return real.sessionLockLiveness(text); } }; });
        const { remain, pass, lock } = await watch();
        lock("reused", wrongStart);
        for (let i = 0; i < 100; i++) { expect(remain()).toBe(true); pass(5000); }
        expect(proof).not.toHaveBeenCalled();
        pass(10 * 60 * 1000);
        for (let i = 0; i < 100; i++) { expect(remain()).toBe(false); pass(5000); }
        expect(proof).toHaveBeenCalledTimes(1);
        vi.doUnmock("../session-lock-liveness.js");
    });
});

describe("Linux inside of Windows", () => {
    async function detected(result: object) {
        const spawnSync = vi.fn(() => result);
        vi.doMock("child_process", async actual => ({ ...await actual<typeof import("node:child_process")>(), spawnSync }));
        vi.doMock("os", async actual => ({ ...await actual<typeof import("node:os")>(), platform: () => "linux" }));
        vi.doMock("fs", async actual => { const real = await actual<typeof import("node:fs")>(); return { ...real, readFileSync: (path: string, ...rest: []) => path === "/proc/version" ? "Linux version 6 Microsoft" : real.readFileSync(path, ...rest) }; });
        vi.doMock("@ccc/device-lab/windows-system-powershell.js", async actual => ({ ...await actual<object>(), canonicalWindowsPowerShellPath: () => "/mnt/c/powershell.exe" }));
        vi.stubEnv("WAYLAND_DISPLAY", "wayland-0");
        const real = process.platform;
        Object.defineProperty(process, "platform", { configurable: true, value: "linux" });
        try { return (await import("../clipboard-server.js")).detectPlatform(); }
        finally {
            Object.defineProperty(process, "platform", { configurable: true, value: real });
            for (const name of ["child_process", "os", "fs", "@ccc/device-lab/windows-system-powershell.js"]) vi.doUnmock(name);
        }
    }
    it("is known by PowerShell, also when that starts slowly", async () => {
        expect(await detected({ status: 0 })).toBe("wsl");
        vi.resetModules();
        expect(await detected({ status: null, error: Object.assign(new Error("late"), { code: "ETIMEDOUT" }) })).toBe("wsl");
    });
    it("uses its own clipboard when it cannot start programs of Windows", async () => {
        expect(await detected({ status: null, error: Object.assign(new Error("no"), { code: "ENOEXEC" }) })).toBe("linux-wayland");
    });
});
