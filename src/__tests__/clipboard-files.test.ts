import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const engine = vi.hoisted(() => ({ run: vi.fn<(args: string[], options: { input?: Buffer }) => unknown>() }));
vi.mock("../container-runtime.js", async original => ({ ...await original<object>(), runtimeSpawnSync: engine.run }));
const { clipboardFilesInstall, syncClipboardShims } = await import("../container/adapters/clipboard-files.js");

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "ccc-clipboard-files-")); engine.run.mockReset().mockReturnValue({ status: 0 }); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("what is sent for copy and paste", () => {
    const names = ["xclip", "xsel", "wl-paste", "wl-copy", "pbpaste", "ccc-open-url", "ccc-clipboard-png"];
    const put = (path: string, text = `#!/bin/sh\r\n# ${path}\r\n`) => { mkdirSync(join(root, "scripts", path, ".."), { recursive: true }); writeFileSync(join(root, "scripts", path), text); };
    const send = () => {
        syncClipboardShims("container", join(root, "dist"));
        const [args, options] = engine.run.mock.calls[0];
        const files: Array<{ place: string; mode: string; text: string }> = [];
        for (let index = 10, at = 0; index < args.length; index += 3) {
            const size = Number(args[index + 1]);
            files.push({ place: args[index], mode: args[index + 2], text: options.input!.subarray(at, at += size).toString() });
        }
        return { args, files };
    };

    it("goes to root in one command, with line ends that a shell reads and the bridge after the file that it reads", () => {
        for (const name of names) put(`clipboard-shims/${name}`);
        put("lib/clipboard-x11-sync.sh"); put("ccc-x11-bridge");
        const { args, files } = send();
        expect(engine.run).toHaveBeenCalledOnce();
        expect(args.slice(0, 7)).toEqual(["exec", "-i", "-u", "root", "container", "/bin/sh", "-c"]);
        expect(files.map(({ place, mode }) => [place, mode])).toEqual([...names.map(name => [`/usr/local/bin/${name}`, "755"]),
            ["/usr/local/lib/ccc/clipboard-x11-sync.sh", "644"], ["/usr/local/bin/ccc-x11-bridge", "755"]]);
        // scripts/test-scripts.cjs adds this to each script that a test writes on Windows.
        expect(files[0].text.replace("unset MSYS; ", "")).toBe("#!/bin/sh\n# clipboard-shims/xclip\n");
    });

    it.each(["lib/clipboard-x11-sync.sh", "ccc-x11-bridge"])("holds no half of the bridge (only %s is there)", half => {
        put("clipboard-shims/xclip"); put(half);
        expect(send().files.map(file => file.place)).toEqual(["/usr/local/bin/xclip"]);
    });

    it("asks the engine nothing when there is nothing to send", () => {
        syncClipboardShims("container", join(root, "dist"));
        expect(engine.run).not.toHaveBeenCalled();
    });
});

/** The real shell and the real files; only what needs root is a stand-in. */
describe.skipIf(process.platform !== "linux")("how a container takes them", () => {
    let place: string;
    beforeEach(() => {
        place = join(root, "there"); mkdirSync(place); mkdirSync(join(root, "bin"));
        const program = (name: string, text: string) => { writeFileSync(join(root, "bin", name), `#!/bin/sh\n${text}\n`); chmodSync(join(root, "bin", name), 0o755); };
        program("install", `echo "$*" >> ${root}/folders`); program("chown", `echo "$*" >> ${root}/owners`);
        program("stat", 'echo "$(/usr/bin/stat -c %a -- "$4"):root:root"');
    });
    const install = (files: Array<[string, string, string]>, input = files.map(file => file[1]).join("")) => spawnSync("/bin/sh", ["-c", clipboardFilesInstall, "test", "abc",
        ...files.flatMap(([name, text, mode]) => [join(place, name), String(Buffer.byteLength(text)), mode])], { input, encoding: "utf8", env: { PATH: `${root}/bin:/usr/bin:/bin` } });
    const have = (name: string, text: string, mode = 0o755) => { writeFileSync(join(place, name), text); chmodSync(join(place, name), mode); };
    const now = (name: string) => [readFileSync(join(place, name), "utf8"), statSync(join(place, name)).mode & 0o777];

    it("replaces what is missing, different, not executable or a link", () => {
        have("old", "old"); have("mode", "new\n", 0o600); have("target", "new\n"); symlinkSync("target", join(place, "link"));
        expect(install([["missing", "missing\n", "755"], ["old", "한글\n", "755"], ["mode", "new\n", "755"], ["link", "new\n", "644"]])).toMatchObject({ status: 0, stderr: "" });
        expect(now("missing")).toEqual(["missing\n", 0o755]);
        expect(now("old")).toEqual(["한글\n", 0o755]);
        expect(now("mode")).toEqual(["new\n", 0o755]);
        expect(lstatSync(join(place, "link")).isSymbolicLink()).toBe(false);
        expect(now("link")).toEqual(["new\n", 0o644]);
        expect(readFileSync(join(root, "folders"), "utf8")).toBe("-d -m 755 -o root -g root /usr/local/lib/ccc\n-d -m 700 -o ccc -g ccc /run/ccc-x11-bridge\n");
    });

    it("leaves alone what is right already", () => {
        have("same", "same\n");
        const { ino } = statSync(join(place, "same"));
        expect(install([["same", "same\n", "755"]]).status).toBe(0);
        expect(statSync(join(place, "same")).ino).toBe(ino);
        expect(existsSync(join(root, "owners"))).toBe(false);
    });

    it.each([["a stream that is cut", ""], ["no right to replace", "chown"], ["no folder for it", "install"]])("keeps the old files and leaves no rest after %s", (_name, broken) => {
        have("first", "old first\n"); have("second", "old second\n");
        if (broken) writeFileSync(join(root, "bin", broken), "#!/bin/sh\nexit 1\n");
        expect(install([["second", "new second\n", "755"], ["first", "new first\n", "755"]], broken ? undefined : "new sec").status).not.toBe(0);
        expect([now("first"), now("second")]).toEqual([["old first\n", 0o755], ["old second\n", 0o755]]);
        expect(readdirSync(place).sort()).toEqual(["first", "second"]);
    });
});
