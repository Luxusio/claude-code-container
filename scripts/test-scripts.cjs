"use strict";

// Tests write stand-ins for programs, such as docker, as scripts that begin with #!. Windows starts only an .exe by its bare name,
// so there each script without an ending gets one beside it that runs it. See test-script-launcher.cs.
if (process.platform === "win32" && !process.env.CCC_TEST_SH?.endsWith("off")) {
    const fs = require("node:fs"), { execFileSync, spawnSync } = require("node:child_process"), { createHash } = require("node:crypto"), { tmpdir } = require("node:os"), { join, extname, dirname, resolve } = require("node:path");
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
        writeFileSync(file, data, options);
        if (typeof file !== "string" || extname(file) || !(typeof data === "string" || Buffer.isBuffer(data)) || data.length < 3 || data.slice(0, 2).toString() !== "#!") return;
        // Git runs its hooks itself.
        if (/[\\/]hooks$/.test(dirname(file))) return;
        try { copyFileSync(made(), file + ".exe"); } catch (error) { if (error.code !== "EBUSY" && error.code !== "EPERM") throw error; /* It runs, and is the same for every script. */ }
    };
    require("node:module").syncBuiltinESMExports();
}
