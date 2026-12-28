"use strict";

// Tests write stand-ins for programs, such as docker, as scripts that begin with #!. Windows starts only an .exe by its bare name,
// so there each script without an ending gets one beside it that runs it. See test-script-launcher.cs.
if (process.platform === "win32" && !process.env.CCC_TEST_SH?.endsWith("off")) {
    const fs = require("node:fs"), { execFileSync, spawnSync } = require("node:child_process"), { createHash } = require("node:crypto"), { tmpdir } = require("node:os"), { join, extname, dirname, resolve, basename } = require("node:path");
    const { writeFileSync, copyFileSync } = fs;
    const source = join(__dirname, "test-script-launcher.cs"), code = fs.readFileSync(source), launcher = join(tmpdir(), "ccc-test-launcher-" + createHash("sha256").update(code).digest("hex").slice(0, 12) + ".exe");
    function made() {
        if (!fs.existsSync(launcher)) {
            const compiler = join(process.env.SystemRoot ?? "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"), part = launcher + "." + process.pid;
            execFileSync(compiler, ["/nologo", "/target:exe", "/out:" + part, source], { windowsHide: true });
            try { fs.renameSync(part, launcher); } catch { fs.rmSync(part, { force: true }); /* another worker was first */ }
        }
        return launcher;
    }
    process.env.CCC_TEST_NODE ??= process.execPath;
    if (!process.env.CCC_TEST_SH) {
        const folder = spawnSync("git", ["--exec-path"], { encoding: "utf8", windowsHide: true }).stdout?.trim();
        process.env.CCC_TEST_SH = folder ? resolve(folder, "..", "..", "..", "usr", "bin", "sh.exe") : "sh.exe";
    }
    fs.writeFileSync = (file, data, options) => {
        const shell = typeof data === "string" && /^#!\S*sh\s/.test(data);
        // Git runs its hooks itself.
        const started = typeof file === "string" && !extname(file) && (typeof data === "string" || Buffer.isBuffer(data)) && data.length >= 3 && data.slice(0, 2).toString() === "#!" && !/[\\/]hooks$/.test(dirname(file));
        let text = data;
        // A shell reads a backslash as a mark for the next character. Windows takes both kinds of slash.
        if (shell) text = data.replace(/\b[A-Za-z]:\\[^\s"'`;|&<>()]*/g, path => path.replaceAll("\\", "/"));
        // The launcher sets this for the arguments of the script. A shell that a program of the script starts, such as Git for a filter,
        // would with it cut a quoted path at its first space.
        if (shell && started) text = text.replace("\n", "\nunset MSYS; ");
        writeFileSync(file, text, options);
        if (!started) return;
        try { copyFileSync(made(), file + ".exe"); } catch (error) { if (error.code !== "EBUSY" && error.code !== "EPERM") throw error; /* It runs, and is the same for every script. */ }
    };
    const { rmSync } = fs;
    // A user without special rights may not make links there, but may make junctions, which are links to folders.
    const { symlinkSync } = fs;
    fs.symlinkSync = (target, path, type) => {
        const place = resolve(dirname(String(path)), String(target));
        if (!type && fs.existsSync(place) && fs.statSync(place).isDirectory()) symlinkSync(place, path, "junction");
        else symlinkSync(target, path, type);
    };
    fs.rmSync = (file, options) => {
        // A child that was just ended keeps its folder for a moment.
        try { rmSync(file, options?.recursive ? { maxRetries: 10, retryDelay: 100, ...options } : options); }
        catch (error) {
            // One that is meant to outlive its parent keeps it longer. The home of a finished test may then stay behind. Everything else has to go.
            if (!options?.recursive || !["EPERM", "EBUSY", "ENOTEMPTY"].includes(error.code) || !/^ccc-[^\\/]+$/.test(basename(String(file))) || ![resolve(tmpdir()), resolve("/tmp")].includes(dirname(resolve(String(file))))) throw error;
        }
        // A program that a test removes is gone.
        if (typeof file === "string" && !extname(file)) try { if (fs.statSync(file + ".exe").size === fs.statSync(launcher).size) rmSync(file + ".exe"); } catch { /* it had none */ }
    };
    require("node:module").syncBuiltinESMExports();
}
