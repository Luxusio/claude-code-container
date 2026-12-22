"use strict";

// scripts/test-temp-root.cjs gives every test a home of its own. Code can still find the real one: `os.homedir()` answers with it
// once a test deletes HOME, `os.userInfo()` always does, and variables of the shell can name it. This makes every access of the test
// process to the places there that hold logins, settings or the state of CCC fail. Programs that a test starts are not covered.
const fs = require("node:fs");
const { syncBuiltinESMExports } = require("node:module");
const { userInfo } = require("node:os");
const { delimiter, dirname, relative, resolve, sep } = require("node:path");
const { fileURLToPath } = require("node:url");

const marker = Symbol.for("ccc.testHomeGuard");
const keptNames = "ccc|claude(?:\\.json[^/]*)?|codex|gemini|antigravity[^/]*|ssh|gitconfig|git-credentials|netrc|config/(?:gh|git|opencode)";
const kept = new RegExp("^\\.(?:" + keptNames + ")(?:/|$)");
const twoPaths = /^(?:rename|copyFile|cp|link)(?:Sync)?$/;
const linkOnly = /^symlink(?:Sync)?$/; // The target is only a text in the link: making the link does not touch it.
// Finding a program tries every folder of PATH, and one of them can be below ~/.claude. It learns that a file is there, not what it says.
const lookup = /^(?:access|exists|stat|lstat|realpath)(?:Sync)?$/;

function privatePath(value, homes, repository) {
    let path;
    try {
        path = resolve(value instanceof URL ? fileURLToPath(value) : String(value));
    } catch {
        return undefined; // Not a path. The function itself refuses it.
    }
    // CCC can keep the working copy of this repository below its own folder.
    if (path === repository || path.startsWith(repository + sep)) return undefined;
    const home = homes.find(home => path.startsWith(home + sep));
    return home && kept.test(relative(home, path)) ? path : undefined;
}

function installHomeGuard() {
    if (process.platform === "win32" || fs[marker]) return;
    const account = userInfo().homedir, homes = [...new Set([account, fs.existsSync(account) ? fs.realpathSync(account) : account])];
    const repository = dirname(__dirname), touched = [];
    const programs = new Set((process.env.PATH ?? "").split(delimiter).filter(Boolean).map(folder => resolve(folder)));
    const check = (name, value) => {
        if (typeof value !== "string" && !(value instanceof URL) && !Buffer.isBuffer(value)) return;
        const path = privatePath(value, homes, repository);
        if (!path || lookup.test(name) && programs.has(dirname(path))) return;
        const message = "A test used the real home folder: " + name + " " + path + ". Give it a home of its own.";
        const error = Object.assign(new Error(message), { code: "REAL_HOME" });
        touched.push(error);
        throw error;
    };
    const guard = (target, promised) => {
        for (const name of Object.keys(target)) {
            const original = target[name];
            if (typeof original !== "function" || /^[A-Z_]/.test(name)) continue;
            const guardedForm = form => function(...args) {
                try {
                    if (!linkOnly.test(name)) check(name, args[0]);
                    if (twoPaths.test(name) || linkOnly.test(name)) check(name, args[1]);
                } catch (error) {
                    if (promised) return Promise.reject(error);
                    throw error;
                }
                return Reflect.apply(form, this, args);
            };
            const guarded = guardedForm(original), belongings = Object.getOwnPropertyDescriptors(original);
            // `realpath.native` and the promise form of `exists` belong to the function and take the same path.
            for (const key of Reflect.ownKeys(belongings)) {
                const { value } = belongings[key];
                if (typeof value === "function") belongings[key].value = guardedForm(value);
            }
            Object.defineProperties(guarded, belongings);
            target[name] = guarded;
        }
    };
    guard(fs, false);
    guard(fs.promises, true);
    Object.defineProperty(fs, marker, { value: true });
    syncBuiltinESMExports();

    // PATH is a list of folders with programs. A test needs it, and its first folder can be in the real home.
    for (const [name, value] of Object.entries(process.env)) {
        if (name !== "PATH" && value && privatePath(value, homes, repository)) delete process.env[name];
    }
    // Code that treats every failed read as a missing file would hide it.
    const report = () => {
        const [first] = touched.splice(0);
        if (first) throw first;
    };
    if (typeof globalThis.afterEach === "function") globalThis.afterEach(report);
    // Registered before the test file is loaded, so it runs after every `afterAll` of that file.
    if (typeof globalThis.afterAll === "function") globalThis.afterAll(report);
}
installHomeGuard();
