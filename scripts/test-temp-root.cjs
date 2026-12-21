"use strict";

// Unit fixtures need direct paths: macOS commonly exposes its temporary root
// through /var, while Git and Node's module loader report /private/var.
// Keep the production symlink checks intact by canonicalizing only this base.
if (process.platform !== "win32") {
    process.env.TMPDIR = require("node:fs").realpathSync(require("node:os").tmpdir());
}

// A test that forgets its own HOME must not find the user's projects, logins or CCC state.
// Kept short: a Unix socket path below it is limited to about 100 bytes.
if (process.platform !== "win32" && require("node:os").homedir() === require("node:os").userInfo().homedir) {
    const { mkdtempSync, rmSync } = require("node:fs");
    const home = mkdtempSync("/tmp/ccc-home-");
    process.env.HOME = home;
    process.once("exit", () => { try { rmSync(home, { recursive: true, force: true }); } catch { /* A child still ends. */ } });
}

// A failed comparison or a child's output can print the environment, and logs keep it. Tests never need the user's real secrets.
for (const name of Object.keys(process.env)) if (/TOKEN|SECRET|PASSWORD|CREDENTIAL|(^|_)(API_?)?KEY(_|$)/i.test(name)) delete process.env[name];
