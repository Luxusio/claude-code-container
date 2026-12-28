"use strict";

// Unit fixtures need direct paths: macOS commonly exposes its temporary root
// through /var, while Git and Node's module loader report /private/var.
// Keep the production symlink checks intact by canonicalizing only this base.
if (process.platform !== "win32") {
    process.env.TMPDIR = require("node:fs").realpathSync(require("node:os").tmpdir());
}

// /usr/bin/git of macOS only looks up the real one, and keeps the answer for one home folder. With a home folder for each
// test every call searches again, for more than a second. The folder of the real one has nothing but git.
if (process.platform === "darwin") {
    const { spawnSync } = require("node:child_process");
    const folder = spawnSync("git", ["--exec-path"], { encoding: "utf8" }).stdout?.trim();
    if (folder && !process.env.PATH?.split(":").includes(folder)) process.env.PATH = folder + ":" + process.env.PATH;
}

// A test that forgets its own HOME must not find the user's projects, logins or CCC state.
// Files of one run must not find each other's state either, so the HOME that scripts/test-regression.mjs gives to all of them counts the same.
// Kept short: a Unix socket path below it is limited to about 100 bytes.
const commonHomes = [require("node:os").userInfo().homedir, process.env.CCC_TEST_SHARED_HOME];
if (commonHomes.includes(require("node:os").homedir())) {
    const { mkdirSync, mkdtempSync, realpathSync, rmSync } = require("node:fs");
    const windows = process.platform === "win32";
    // A real path, like a real home folder has. CCC refuses private folders behind a link, and /tmp is one on macOS.
    const home = realpathSync.native(mkdtempSync(windows ? require("node:path").join(require("node:os").tmpdir(), "ccc-home-") : "/tmp/ccc-home-"));
    process.env.HOME = home;
    if (windows) {
        process.env.USERPROFILE = home;
        // Every home folder of Windows has it. Background jobs of PowerShell fail without it.
        mkdirSync(require("node:path").join(home, "AppData", "Local"), { recursive: true });
    }
    process.once("exit", () => { try { rmSync(home, { recursive: true, force: true }); } catch { /* A child still ends. */ } });
}

// Tests give code and programs another home with HOME. On Windows Node.js and most programs look at USERPROFILE instead, so it follows
// HOME here. A test that sets both keeps what it sets last.
if (process.platform === "win32" && !process.env[Symbol.for("ccc.homeFollows")]) {
    const given = process.env.USERPROFILE;
    process.env = new Proxy(process.env, {
        get: (env, name) => name === Symbol.for("ccc.homeFollows") ? true : Reflect.get(env, name),
        set(env, name, value) {
            env[name] = value;
            if (name === "HOME") env.USERPROFILE = value;
            return true;
        },
        deleteProperty(env, name) {
            delete env[name];
            if (name === "HOME" && given !== undefined) env.USERPROFILE = given;
            return true;
        },
    });
}

// A test that names its own PATH must not find the programs of the user.
if (process.platform === "win32") process.env.CCC_PROGRAM_FOLDERS = "given";

// A failed comparison or a child's output can print the environment, and logs keep it. Tests never need the user's real secrets.
// Settings of Git from the surroundings (GIT_CONFIG_COUNT, GIT_CONFIG_KEY_0 …) go as a whole: Git refuses to start with a part of them.
for (const name of Object.keys(process.env)) if (/^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+|PARAMETERS)$|TOKEN|SECRET|PASSWORD|CREDENTIAL|(^|_)(API_?)?KEY(_|$)/i.test(name)) delete process.env[name];
