#!/usr/bin/env node

import { createInstallerApplication } from "./install/application.mjs";
import { errorCode, windowsCommand, windowsReleaseName } from "./install/domain.mjs";
import { accessSync, constants, existsSync, lstatSync, lchownSync, mkdirSync, mkdtempSync, rmdirSync, realpathSync, readlinkSync, renameSync, symlinkSync, unlinkSync, writeFileSync, chmodSync, cpSync, rmSync, readFileSync, readdirSync, openSync, fstatSync, closeSync } from "fs";
import { createHash } from "crypto";
import { basename, dirname, join, relative, sep, resolve } from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { execSync, execFileSync, spawnSync } from "child_process";
import { homedir } from "os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, "..");
// Source installs run before compilation; installed distributions use the embedded
// provider package. Neither form depends on a workspace symlink in node_modules.
// The packed CCC has single files of the workspace beside the complete provider package.
const providerState = ["packages", join("dist", "packages")].map(root => join(projectRoot, root, "device-lab", "providers", "state"))
    .find(directory => ["windows-system-powershell.mjs", "shared-mutation-lock.mjs"].every(name => existsSync(join(directory, name))));
if (!providerState) throw new Error("CCC provider runtime is missing; reinstall the complete package.");
const { windowsSystemModulesOnly } = await import(pathToFileURL(join(providerState, "../domain/process-identity.mjs")).href);
const { canonicalWindowsPowerShellPath, hiddenWindowsPowerShellArgs } = await import(pathToFileURL(join(providerState, "windows-system-powershell.mjs")).href);
const { withSharedMutationLock } = await import(pathToFileURL(join(providerState, "shared-mutation-lock.mjs")).href);
const isWindows = process.platform === "win32";
const runtimeProbeTimeout = 5000;
const imageBuildTimeout = 20 * 60 * 1000;

function getInstallDir() {
    if (isWindows) {
        const localAppData = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
        return join(localAppData, "Programs", "ccc");
    } else {
        return "/usr/local/bin";
    }
}

/** @typedef {import('./install/ports.mjs').UnixLauncherAlias} UnixLauncherAlias */
/** The number of a file can be larger than an ordinary number holds, and two files would then look like one. */
const exactly = /** @type {const} */ ({bigint: true});
/** @typedef {{path:string, stat:import('fs').BigIntStats}} UnixPathReceipt */
/** @typedef {{link:UnixPathReceipt, value:string, parents:UnixPathReceipt[], files:{path:string,stat:import('fs').BigIntStats,hash:string}[]}} UnixNpmAliasReceipt */
/** @type {WeakMap<UnixLauncherAlias, {alias:UnixNpmAliasReceipt,target:UnixPathReceipt,targetParents:UnixPathReceipt[],uid:number}>} */
const unixLauncherAliasReceipts = new WeakMap();

function unixInvokingUid() {
    const uid = process.getuid?.();
    if (uid === undefined) throw new Error("Unix launcher ownership is unavailable.");
    if (uid !== 0 || process.env.SUDO_UID === undefined) return uid;
    const value = process.env.SUDO_UID;
    if (!/^[1-9]\d*$/.test(value) || Number(value) > 2147483647) {
        throw new Error("Unix launcher repair requires a canonical sudo invoking UID.");
    }
    return Number(value);
}

/** @param {import('fs').BigIntStats} before @param {import('fs').BigIntStats} after @param {boolean} [directory] */
function sameUnixEntry(before, after, directory = false) {
    return before.dev === after.dev && before.ino === after.ino && before.uid === after.uid
        && before.gid === after.gid && before.mode === after.mode
        && (directory || before.nlink === after.nlink && before.size === after.size
            && before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs);
}

/** @param {string} path @param {number} uid */
function unixAliasParents(path, uid) {
    /** @type {UnixPathReceipt[]} */
    const parents = [];
    for (let parent = dirname(path);;) {
        const stat = lstatSync(parent, exactly);
        if (!stat.isDirectory() || stat.isSymbolicLink() || ![0, uid].includes(Number(stat.uid))
            || ((stat.mode & 0o022n) !== 0n && !(stat.uid === 0n && (stat.mode & 0o1000n) !== 0n))) {
            throw new Error("Unix launcher parent is not a qualified physical directory.");
        }
        parents.push({path: parent, stat});
        const next = dirname(parent);
        if (next === parent) return parents;
        parent = next;
    }
}

/** @param {string} path @param {number} uid @param {number} maxBytes @param {boolean} [executable] */
function readUnixAliasFile(path, uid, maxBytes, executable = false) {
    const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
        const stat = fstatSync(descriptor, exactly);
        if (!stat.isFile() || ![0, uid].includes(Number(stat.uid)) || stat.nlink !== 1n || stat.size < 1n
            || stat.size > maxBytes || (stat.mode & 0o6022n) !== 0n || executable && (stat.mode & 0o100n) === 0n) {
            throw new Error("Unix launcher package file is not qualified.");
        }
        const bytes = readFileSync(descriptor);
        if (!sameUnixEntry(stat, fstatSync(descriptor, exactly)) || !sameUnixEntry(stat, lstatSync(path, exactly))) {
            throw new Error("Unix launcher package file changed during observation.");
        }
        return {path, stat, bytes, hash: createHash("sha256").update(bytes).digest("hex")};
    } finally { closeSync(descriptor); }
}

/** @param {string} path @param {number} uid @returns {UnixNpmAliasReceipt} */
function captureUnixNpmAlias(path, uid) {
    const stat = lstatSync(path, exactly);
    if (!stat.isSymbolicLink() || stat.uid !== BigInt(uid) || stat.nlink !== 1n) throw new Error("Not an invoking-user npm symlink.");
    const value = readlinkSync(path), entry = realpathSync(path), root = dirname(dirname(entry));
    if (entry !== join(root, "dist", "index.js") || basename(root) !== "claude-code-container"
        || basename(dirname(root)) !== "node_modules") throw new Error("Not the exact CCC npm entry.");
    const parents = [...unixAliasParents(path, uid), ...unixAliasParents(entry, uid)];
    const manifest = readUnixAliasFile(join(root, "package.json"), uid, 65536);
    const metadata = JSON.parse(manifest.bytes.toString("utf8"));
    if (metadata.name !== "claude-code-container" || !metadata.bin || typeof metadata.bin !== "object"
        || !["dist/index.js", "./dist/index.js"].includes(metadata.bin.ccc)) throw new Error("Not the declared CCC npm launcher.");
    const executable = readUnixAliasFile(entry, uid, 8 * 1024 * 1024, true);
    if (!sameUnixEntry(stat, lstatSync(path, exactly)) || readlinkSync(path) !== value
        || parents.some(parent => !sameUnixEntry(parent.stat, lstatSync(parent.path, exactly), true))) {
        throw new Error("Unix npm launcher identity changed during observation.");
    }
    return {link: {path, stat}, value, parents, files: [manifest, executable]};
}

/** @param {string} targetBin @returns {UnixLauncherAlias[]} */
function observeUnixLauncherAliases(targetBin) {
    const target = resolve(targetBin), uid = unixInvokingUid();
    const targetStat = lstatSync(target, exactly);
    if (!targetStat.isFile() || targetStat.isSymbolicLink()) throw new Error("Published Unix launcher is not a regular file.");
    const pathCandidates = unixPathCandidates();
    const targetIndex = pathCandidates.findIndex(path => {
        try { return realpathSync(path) === realpathSync(target); } catch { return false; }
    });
    /** @type {UnixLauncherAlias[]} */
    const aliases = [];
    for (const path of unixLauncherCandidates()) {
        if (path === target) continue;
        let stat;
        try { stat = lstatSync(path, exactly); } catch (cause) {
            // PATH may name files and folders that nobody here can enter.
            if (["ENOENT", "ENOTDIR", "EACCES", "ELOOP", "ENAMETOOLONG"].includes(String(errorCode(cause)))) continue;
            throw cause;
        }
        let resolved;
        try { resolved = realpathSync(path); } catch { continue; } // Preserve dangling aliases.
        if (resolved === realpathSync(target)) continue;
        const index = pathCandidates.indexOf(path), preempts = index >= 0 && (targetIndex < 0 || index < targetIndex);
        try {
            const receipt = captureUnixNpmAlias(path, uid);
            // Canonical-only installation needs no alias authority. Qualify
            // this extra boundary only when a known npm link needs publication.
            const targetParents = unixAliasParents(target, uid);
            const alias = {path, kind: /** @type {const} */ ("known-npm"), preempts};
            unixLauncherAliasReceipts.set(alias, {alias: receipt, target: {path: target, stat: targetStat}, targetParents, uid});
            aliases.push(alias);
        } catch {
            if (preempts && (stat.isFile() || stat.isSymbolicLink())) aliases.push({path, kind: "shadowing", preempts});
        }
    }
    return aliases;
}

/** @param {UnixLauncherAlias} observation @param {string} targetBin */
function publishUnixLauncherAlias(observation, targetBin) {
    const receipt = unixLauncherAliasReceipts.get(observation);
    unixLauncherAliasReceipts.delete(observation);
    if (!receipt || observation.kind !== "known-npm" || receipt.alias.link.path !== observation.path
        || receipt.target.path !== resolve(targetBin)) throw new Error("Unix npm launcher publication has no captured receipt.");
    const {alias, target, targetParents, uid} = receipt;
    function revalidate() {
        const current = captureUnixNpmAlias(alias.link.path, uid);
        if (!sameUnixEntry(alias.link.stat, current.link.stat) || current.value !== alias.value
            || current.files.some((file, index) => file.path !== alias.files[index].path
                || file.hash !== alias.files[index].hash || !sameUnixEntry(file.stat, alias.files[index].stat))
            || alias.parents.some(parent => !sameUnixEntry(parent.stat, lstatSync(parent.path, exactly), true))
            || targetParents.some(parent => !sameUnixEntry(parent.stat, lstatSync(parent.path, exactly), true))
            || !sameUnixEntry(target.stat, lstatSync(target.path, exactly))) throw new Error("Captured Unix npm launcher or published target changed.");
    }
    const record = unixAliasRecord(target.path);
    writeFileSync(record, `${JSON.stringify([...new Set([...recordedUnixAliases(target.path), alias.link.path])])}\n`, { mode: 0o644 });
    replaceUnixLink(alias.link.path, alias.link.stat, target.path, revalidate);
    return undefined;
}

/** Puts a link to `value` in place of the link at `path`. The caller holds the lock of the installation, so what an earlier
 *  installer left behind here belongs to nobody.
 *  @param {string} path @param {import('fs').BigIntStats} previous @param {string} value @param {() => void} revalidate */
function replaceUnixLink(path, previous, value, revalidate) {
    revalidate();
    const guard = `${path}.ccc-install-lock`, stage = join(guard, "ccc");
    try { mkdirSync(guard, {mode: 0o700}); }
    catch (cause) {
        if (errorCode(cause) !== "EEXIST" || !lstatSync(guard).isDirectory()) throw cause;
        const left = readdirSync(guard);
        if (left.some(name => name !== "ccc" || !lstatSync(stage).isSymbolicLink())) throw cause;
        if (left.length) unlinkSync(stage);
    }
    const guardStat = lstatSync(guard, exactly);
    /** @type {import('fs').BigIntStats | undefined} */
    let stageStat;
    try {
        symlinkSync(value, stage);
        const created = lstatSync(stage, exactly);
        stageStat = created;
        if (created.uid !== previous.uid || created.gid !== previous.gid) {
            lchownSync(stage, Number(previous.uid), Number(previous.gid));
        }
        stageStat = lstatSync(stage, exactly);
        revalidate();
        if (!sameUnixEntry(guardStat, lstatSync(guard, exactly), true) || !sameUnixEntry(stageStat, lstatSync(stage, exactly))
            || readlinkSync(stage) !== value) throw new Error("Owned Unix launcher stage changed.");
        renameSync(stage, path);
    } finally {
        if (!sameUnixEntry(guardStat, lstatSync(guard, exactly), true)) throw new Error(`Unix launcher repair guard changed; retained ${guard}.`);
        if (existsSync(stage)) {
            if (!stageStat || !sameUnixEntry(stageStat, lstatSync(stage, exactly))) throw new Error(`Unix launcher repair stage changed; retained ${guard}.`);
            unlinkSync(stage);
        }
        rmdirSync(guard);
    }
}

/** Podman keeps the images of every user apart, and CCC never runs as root. So with sudo the image is made for the user who typed it.
 *  @param {string} runtime @returns {{uid?:number,gid?:number,env?:NodeJS.ProcessEnv}} */
function runtimeUser(runtime) {
    const { SUDO_UID: uidText, SUDO_GID: gidText, SUDO_USER: name } = process.env;
    if (isWindows || runtime !== "podman" || process.getuid?.() !== 0
        || !/^[1-9]\d*$/.test(uidText ?? "") || !/^(0|[1-9]\d*)$/.test(gidText ?? "")) return {};
    const uid = Number(uidText), gid = Number(gidText), folder = `/run/user/${uid}`;
    const home = execFileSync(process.execPath, ["-e", 'delete process.env.HOME; process.stdout.write(require("node:os").homedir())'], { uid, gid, encoding: "utf8" });
    /** @type {NodeJS.ProcessEnv} */
    const env = { ...process.env, HOME: home, ...(name ? { USER: name, LOGNAME: name } : {}) };
    if (existsSync(folder)) env.XDG_RUNTIME_DIR = folder;
    else delete env.XDG_RUNTIME_DIR;
    return { uid, gid, env };
}

/** Names the links that CCC changed, so that a removal touches no other.
 *  @param {string} targetBin */
const unixAliasRecord = targetBin => join(dirname(targetBin), "ccc-dist.links.json");
/** @param {string} targetBin @returns {string[]} */
function recordedUnixAliases(targetBin) {
    try {
        const paths = JSON.parse(readFileSync(unixAliasRecord(targetBin), "utf8"));
        return Array.isArray(paths) ? paths.filter(path => typeof path === "string" && path.startsWith("/") && basename(path) === "ccc") : [];
    } catch { return []; }
}

/** @param {string} targetBin @returns {{path:string,target:string|null}[]} */
function restoreUnixLauncherAliases(targetBin) {
    const target = resolve(targetBin), uid = unixInvokingUid();
    /** @type {{path:string,target:string|null}[]} */
    const restored = [];
    for (const path of recordedUnixAliases(targetBin)) {
        try {
            const stat = lstatSync(path, exactly);
            if (path === target || !stat.isSymbolicLink() || stat.uid !== BigInt(uid) || readlinkSync(path) !== target) continue;
            unixAliasParents(path, uid);
            const revalidate = () => {
                if (!sameUnixEntry(stat, lstatSync(path, exactly)) || readlinkSync(path) !== target) throw new Error("Unix npm launcher changed.");
            };
            const entry = join("..", "lib", "node_modules", "claude-code-container", "dist", "index.js");
            if (existsSync(join(dirname(path), entry))) {
                replaceUnixLink(path, stat, entry, revalidate);
                restored.push({path, target: entry});
            } else {
                revalidate();
                unlinkSync(path);
                restored.push({path, target: null});
            }
        } catch { /* A link that cannot be judged stays as it is. */ }
    }
    rmSync(unixAliasRecord(targetBin), { force: true });
    return restored;
}

/** Where a shell may find `ccc`: next to the Node.js in use, and on PATH. */
function unixLauncherCandidates() {
    return [...new Set([join(dirname(process.execPath), "ccc"), ...unixPathCandidates()])]
        .filter(path => path.length <= 4096 && !/[\x00-\x1f\x7f]/.test(path));
}
function unixPathCandidates() {
    return (process.env.PATH || "").split(":").map(directory => resolve(directory || process.cwd(), "ccc"));
}

/** @param {readonly string[]} files @param {readonly string[]} directories */
function getContentHash(files, directories) {
    const hash = createHash("sha256");
    for (const f of files) {
        hash.update(readFileSync(join(projectRoot, f)));
    }
    for (const dir of directories) {
        hashDirectory(hash, join(projectRoot, dir));
    }
    return hash.digest("hex").substring(0, 12);
}

/** @param {import("crypto").Hash} hash @param {string} dir */
function hashDirectory(hash, dir) {
    const entries = readdirSync(dir, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
        if (["node_modules", "dist", ".git"].includes(entry.name)) continue;
        const fullPath = join(dir, entry.name);
        // The same content has the same hash, wherever the folder is.
        hash.update(relative(projectRoot, fullPath).split(sep).join("/"));
        if (entry.isDirectory()) {
            hashDirectory(hash, fullPath);
        } else if (entry.isFile()) {
            hash.update(readFileSync(fullPath));
        }
    }
}

function trustedWindowsPowerShell() {
    const powershell = canonicalWindowsPowerShellPath();
    if (!powershell) throw new Error("Trusted Windows PowerShell is unavailable");
    return powershell;
}

// PowerShell prints in the code page of the system, which has no place for most letters. So the value travels as Base64,
// and as it is saved, with its %variables%.
function readUserPath() {
    const out = execFileSync(trustedWindowsPowerShell(), hiddenWindowsPowerShellArgs([
        "-NoProfile",
        "-ExecutionPolicy", "Bypass",
        "-Command", `$V = (Get-Item 'HKCU:\\Environment').GetValue('Path', '', 'DoNotExpandEnvironmentNames'); [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$V))`,
    ]), { encoding: "utf8", windowsHide: true });
    return Buffer.from(out.trim(), "base64").toString("utf8");
}

/** @param {string} value */
function writeUserPath(value) {
    execFileSync(trustedWindowsPowerShell(), hiddenWindowsPowerShellArgs([
        "-NoProfile",
        "-ExecutionPolicy", "Bypass",
        "-Command", `$ErrorActionPreference = 'Stop'; $K = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true); `
            + `$T = if ($K.GetValueNames() -contains 'Path') { $K.GetValueKind('Path') } else { 'ExpandString' }; $K.SetValue('Path', $env:__CCC_NEW_PATH, $T); $K.Close(); `
            // This tells the running programs that the environment has changed. The name itself is not kept.
            + `[Environment]::SetEnvironmentVariable('__CCC_PATH_CHANGED', $null, 'User')`,
    ]), {
        encoding: "utf8",
        windowsHide: true,
        env: { ...process.env, __CCC_NEW_PATH: value },
    });
}

/** @param {unknown} cause */
function nativeFailureDetail(cause) {
    return cause && typeof cause === "object" && "message" in cause ? cause.message : undefined;
}

/** @param {number} uid @param {number} gid */
function recoverSourceBuildOwnership(uid, gid) {
    /** @typedef {{path: string, stat: import("fs").BigIntStats}} Entry */
    /** @type {Entry[][]} */
    const repairs = [];
    /** @param {Entry} entry @param {Entry[]} ancestors @param {boolean} recursive */
    function scan(entry, ancestors, recursive) {
        const { path, stat } = entry;
        if (stat.isSymbolicLink()) return;
        if (stat.uid === 0n && ((!stat.isDirectory() && !stat.isFile())
            || (stat.mode & 0o6000n) !== 0n || (stat.isFile() && stat.nlink > 1n))) {
            throw new Error(`Cannot recover source build ownership: unsafe root-owned entry ${JSON.stringify(path)}.`);
        }
        if (recursive && stat.isDirectory()) {
            for (const name of readdirSync(path)) {
                const child = join(path, name);
                scan({ path: child, stat: lstatSync(child, exactly) }, [...ancestors, entry], true);
            }
        }
        // Children precede parents so earlier repairs do not invalidate ancestor observations.
        if (stat.uid === 0n) repairs.push([...ancestors, entry]);
    }
    for (const parts of [["dist"], ["packages", "hyper-v", "dist"], ["packages", "device-lab", "dist"], ["node_modules", "@ccc"]]) {
        /** @type {Entry[]} */
        const ancestors = [];
        let path = projectRoot;
        for (const part of ["", ...parts]) {
            path = join(path, part);
            let stat;
            try {
                stat = lstatSync(path, exactly);
            } catch (cause) {
                if (cause && typeof cause === "object" && "code" in cause && cause.code === "ENOENT") break;
                throw cause;
            }
            if (!stat.isDirectory() || stat.isSymbolicLink()) {
                throw new Error(`Cannot recover source build ownership: expected a physical directory at ${JSON.stringify(path)}.`);
            }
            ancestors.push({ path, stat });
        }
        if (ancestors.length === parts.length + 1) {
            scan(ancestors[ancestors.length - 1], ancestors.slice(0, -1), parts[0] !== "node_modules");
        }
    }
    let completed = 0;
    try {
        for (const chain of repairs) {
            for (const { path, stat } of chain) {
                const current = lstatSync(path, exactly);
                if (current.dev !== stat.dev || current.ino !== stat.ino || current.mode !== stat.mode
                    || current.uid !== stat.uid || current.gid !== stat.gid || current.nlink !== stat.nlink) {
                    throw new Error(`Source build ownership entry changed after preflight: ${JSON.stringify(path)}.`);
                }
            }
            lchownSync(chain[chain.length - 1].path, uid, gid);
            completed++;
        }
    } catch (cause) {
        throw new Error(`Cannot recover source build ownership (${completed} ownership updates completed; earlier changes retained): ${nativeFailureDetail(cause)}`, { cause });
    }
}

/** @param {string} from @param {string} name @returns {{path:string, modules:string} | undefined} */
function installedPackage(from, name) {
    for (let directory = from; ; directory = dirname(directory)) {
        const modules = join(directory, "node_modules"), path = join(modules, name);
        if (existsSync(join(path, "package.json"))) return { path, modules };
        if (directory === dirname(directory)) return undefined;
    }
}

/** The compiled program imports these packages, so an installation without the source tree needs
 *  them too: everything package.json depends on at run time, found the way Node.js finds it.
 *  @param {string} sourceRoot @param {string} targetDir */
function copyRuntimePackages(sourceRoot, targetDir) {
    const root = realpathSync(sourceRoot), copied = new Map();
    /** @param {string} from @param {string} base */
    function copyDependencies(from, base) {
        const { dependencies = {}, optionalDependencies = {} } = JSON.parse(readFileSync(join(from, "package.json"), "utf8"));
        for (const name of Object.keys({ ...dependencies, ...optionalDependencies })) {
            const found = installedPackage(from, name);
            if (!found) {
                if (name in optionalDependencies) continue;
                throw new Error(`The dependency ${name} is not installed. Run npm install first.`);
            }
            // Nested packages stay below the package that needs them. All others share one folder.
            const nested = found.modules.startsWith(from + sep) && from !== root;
            const target = join(nested ? base : targetDir, "node_modules", name);
            if (copied.has(target)) {
                if (copied.get(target) !== found.path) throw new Error(`Two versions of ${name} cannot share one installation. Run npm ci first.`);
                continue;
            }
            copied.set(target, found.path);
            const source = realpathSync(found.path);
            cpSync(source, target, { recursive: true, filter: path => relative(source, path).split(sep)[0] !== "node_modules" });
            copyDependencies(found.path, target);
        }
    }
    copyDependencies(root, targetDir);
}

/** @param {string} installDir */
function manualPathHint(installDir) {
    console.log("Add it manually in PowerShell:");
    console.log(`  [Environment]::SetEnvironmentVariable("Path", ([Environment]::GetEnvironmentVariable("Path","User") + ";${installDir}"), "User")`);
}

/** @param {import("./install/ports.mjs").InstallerEvent} event */
function present(event) {
    switch (event.kind) {
        case "building": console.log("Building..."); break;
        case "runtime-unavailable":
            console.log("No container runtime (podman or docker) detected. Skipping image build.");
            console.log("Install podman or docker, then run 'ccc' to auto-pull/build."); break;
        case "runtime-selected": console.log(`Using container runtime: ${event.runtime}`); break;
        case "image-current": console.log(`Container image up to date (hash: ${event.hash})`); break;
        case "image-kept":
            console.log("The container image that is there stays. It was not made from these files.");
            console.log("To make a new one in its place: npm run install:global -- --image"); break;
        case "releases-in-use": console.log(`Programs of CCC still run from ${event.path}. End them, then remove that folder.`); break;
        case "image-rebuilding":
            console.log(`Content changed (${event.previousHash || "none"} -> ${event.hash})`);
            console.log(`Rebuilding container image with ${event.runtime}...`); break;
        case "image-built": console.log("Container image built."); break;
        case "image-build-failed": {
            const detail = nativeFailureDetail(event.cause);
            if (detail === undefined) console.error(`Failed to build image with ${event.runtime}:`);
            else console.error(`Failed to build image with ${event.runtime}:`, detail);
            break;
        }
        case "path-directory-missing": console.log(`PATH update skipped (DIR_NOT_FOUND): ${event.installDir}`); break;
        case "path-read-failed":
            console.log(`PATH update skipped (READ_ERROR): ${nativeFailureDetail(event.cause)}`);
            manualPathHint(event.installDir); break;
        case "path-write-failed":
            console.log(`PATH update skipped (WRITE_ERROR): ${nativeFailureDetail(event.cause)}`);
            manualPathHint(event.installDir); break;
        case "path-too-long":
            console.log(`PATH update skipped (PATH_TOO_LONG): ${event.length} >= ${event.limit}`);
            manualPathHint(event.installDir); break;
        case "path-present": console.log("Already on User PATH."); break;
        case "path-added": console.log("Added to User PATH. Open a new terminal to pick it up."); break;
        case "path-removed": console.log("Removed from User PATH."); break;
        case "installed": console.log(`Installed: ${event.path}`); break;
        case "removed": console.log(`Removed: ${event.path}`); break;
        case "not-installed": console.log("Not installed."); break;
        case "permission-denied":
            console.error(`Permission denied: this user cannot write to ${event.directory}. Run with sudo:`);
            // sudo has a PATH of its own, which often lacks the npm and Node.js of the user.
            console.error(`  sudo env "PATH=$PATH" npm run ${event.operation}:global${event.skipImage ? " -- --skip-image" : ""}`); break;
        case "cli-installed": console.log(`\nCLI installed. Run '${event.command || "ccc"} --help' to verify.`); break;
        case "unix-launcher-alias-updated": console.log(`Updated CCC npm launcher: ${event.path} -> ${event.target}`); break;
        case "unix-launcher-alias-restored": console.log(`Restored CCC npm launcher: ${event.path}`); break;
        case "unix-launcher-alias-removed": console.log(`Removed: ${event.path}`); break;
        case "unix-launcher-shadowed": console.warn(`CCC launcher at ${event.path} was preserved because its ownership could not be qualified. Use ${event.target} explicitly; this command still precedes it on PATH.`); break;
        case "image-ready": console.log("Container image ready."); break;
        case "image-partial-success": console.log("Container image build failed; CLI installation succeeded. Retry the image build when the container runtime is available."); break;
        case "image-skipped": console.log(`Container image build skipped (${event.reason}).`); break;
    }
    return undefined;
}

/** Bind actual synchronous native effects; constructing the application performs none. */
function installerApplication() {
    return createInstallerApplication({
        platform: () => isWindows ? "windows" : "unix",
        sourceRoot: () => projectRoot,
        installDirectory: getInstallDir,
        runtimeOverride: () => process.env.CCC_RUNTIME,
        githubTokenConfigured: () => Boolean(process.env.GITHUB_TOKEN),
        sourceBuild: () => {
            if (!isWindows && process.getuid?.() === 0
                && (process.env.SUDO_UID !== undefined || process.env.SUDO_GID !== undefined)) {
                const { SUDO_UID: uidText, SUDO_GID: gidText } = process.env;
                const uid = Number(uidText);
                const gid = Number(gidText);
                if (typeof uidText !== "string" || !/^[1-9]\d*$/.test(uidText)
                    || typeof gidText !== "string" || !/^(0|[1-9]\d*)$/.test(gidText)
                    || uid > 2147483647 || gid > 2147483647) {
                    throw new Error("Cannot build source: sudo must provide canonical SUDO_UID (1..2147483647) and SUDO_GID (0..2147483647).");
                }
                recoverSourceBuildOwnership(uid, gid);
                execFileSync(process.execPath, ["-e", `
                    delete process.env.HOME;
                    const home = require("node:os").homedir();
                    if (!home) throw new Error("Cannot resolve the sudo invoking user's home directory.");
                    process.env.HOME = home;
                    for (const key of Object.keys(process.env)) {
                        if (/^npm_config_(cache|userconfig)$/i.test(key)) delete process.env[key];
                    }
                    try {
                        require("node:child_process").execSync("npm run build", { stdio: "inherit" });
                    } catch (cause) {
                        if (typeof cause.status === "number") process.exit(cause.status);
                        throw cause;
                    }
                `], { cwd: projectRoot, stdio: "inherit", uid, gid });
                return;
            }
            execSync("npm run build", { cwd: projectRoot, stdio: "inherit" });
        },
        contentHash: getContentHash,
        runtimeAvailable: runtime => spawnSync(runtime, ["--version"], {
            encoding: "utf-8",
            timeout: runtimeProbeTimeout,
            ...runtimeUser(runtime),
        }).status === 0,
        imageLabel: (runtime, label) => {
            const result = spawnSync(runtime, [
                "inspect", "ccc", "--format", `{{index .Config.Labels "${label}"}}`,
            ], { encoding: "utf-8", timeout: runtimeProbeTimeout, ...runtimeUser(runtime) });
            return result.status === 0 && result.stdout.trim() ? result.stdout.trim() : null;
        },
        imageExists: runtime => {
            // An engine that gives no answer in time may well have one, and a build would take its name.
            const { status, error } = spawnSync(runtime, ["inspect", "ccc"], { stdio: "ignore", timeout: runtimeProbeTimeout, ...runtimeUser(runtime) });
            return status === 0 || errorCode(error) === "ETIMEDOUT";
        },
        buildContainer: (runtime, hash, includeGithubSecret) => {
            const args = ["build", "-t", "ccc", "--label", `content.hash=${hash}`];
            if (includeGithubSecret) args.push("--secret", "id=github_token,env=GITHUB_TOKEN");
            args.push(".");
            try {
                const result = spawnSync(runtime, args, { cwd: projectRoot, stdio: "inherit", timeout: imageBuildTimeout, ...runtimeUser(runtime) });
                if (result.error) return { status: "failed", cause: result.error };
                if (result.signal) return { status: "failed", cause: new Error(`${runtime} build terminated by ${result.signal}`) };
                if (result.status !== 0) return {
                    status: "failed",
                    cause: new Error(`${runtime} build ${result.status === null ? "ended without an exit code" : `exited with code ${result.status}`}`),
                };
                return { status: "ready" };
            } catch (cause) {
                return { status: "failed", cause };
            }
        },
        resolvePath: path => resolve(path),
        joinPath: (...parts) => join(...parts),
        parentPath: path => dirname(path),
        basePath: path => basename(path),
        realPath: path => realpathSync(path),
        pathKind: path => {
            let stat;
            try {
                stat = lstatSync(path);
            } catch (cause) {
                if (cause && typeof cause === "object" && "code" in cause && cause.code === "ENOENT") return "missing";
                throw cause;
            }
            if (stat.isSymbolicLink()) return "symlink";
            if (stat.isDirectory()) return "directory";
            if (stat.isFile()) return "file";
            return "other";
        },
        withDestinationLock: (file, operation) => {
            let entered = false;
            try { withSharedMutationLock(file, () => { entered = true; operation(); }, { waitMs: 0 }); }
            catch (cause) {
                if (entered || errorCode(cause) !== "shared-mutation-lock-timeout") throw cause;
                const remedy = cause instanceof Error && "remedy" in cause ? cause.remedy : null;
                throw new Error(remedy ? `Another installation or removal of CCC may be running. ${remedy}`
                    : `Another installation or removal of CCC is running. Wait until it has finished. (${file})`, { cause });
            }
            return undefined;
        },
        isLeftoverDirectory: path => {
            const stat = lstatSync(path);
            return stat.isDirectory() && Date.now() - stat.mtimeMs > 30 * 60 * 1000 && readdirSync(path).length === 0;
        },
        listDirectory: path => readdirSync(path),
        canWrite: directory => {
            for (let path = directory; ; path = dirname(path)) {
                try { accessSync(path, constants.W_OK | constants.X_OK); return true; }
                catch (cause) { if (errorCode(cause) !== "ENOENT" || path === dirname(path)) return false; }
            }
        },
        createTemporaryDirectory: prefix => mkdtempSync(prefix),
        removeEmptyDirectory: path => { rmdirSync(path); },
        renamePath: (source, destination) => { renameSync(source, destination); },
        exists: path => existsSync(path),
        removeFile: path => { unlinkSync(path); },
        removeDirectory: (path, force) => {
            if (force) rmSync(path, { recursive: true, force: true });
            else rmSync(path, { recursive: true });
        },
        ensureDirectory: path => {
            const previous = process.umask(0o022);
            try { mkdirSync(path, { recursive: true }); }
            finally { process.umask(previous); }
        },
        copy: (source, target, recursive) => {
            if (recursive) cpSync(source, target, { recursive: true });
            else cpSync(source, target);
        },
        writeUnixPackage: (sourceRoot, targetDir) => {
            const source = JSON.parse(readFileSync(join(sourceRoot, "package.json"), "utf-8"));
            writeFileSync(join(targetDir, "package.json"), JSON.stringify({ type: "module", version: source.version, imports: source.imports }, null, 2));
            copyRuntimePackages(sourceRoot, targetDir);
        },
        makeReadable: path => { makeReadable(path); },
        unixWrapperContent,
        writeUnixLauncher: (path, targetDir) => {
            writeFileSync(path, unixWrapperContent(targetDir));
            chmodSync(path, 0o755);
        },
        observeUnixLauncherAliases,
        publishUnixLauncherAlias,
        restoreUnixLauncherAliases,
        publishDirectory: (source, destination) => { patiently(() => { renameSync(source, destination); }); },
        windowsReleaseName: (sourceRoot, names) => windowsReleaseName(String(JSON.parse(readFileSync(join(sourceRoot, "package.json"), "utf8")).version), Date.now(), names),
        currentWindowsRelease: installDirectory => {
            try {
                const entry = fileURLToPath(JSON.parse(String(/^const entry = (".*");$/m.exec(readFileSync(join(installDirectory, "ccc.mjs"), "utf8"))?.[1])));
                const release = resolve(entry, "../..");
                return dirname(release) === join(installDirectory, "releases") ? basename(release) : null;
            } catch { return null; }
        },
        writeWindowsLauncher: (path, entry) => {
            replaceFile(join(dirname(path), "ccc.mjs"), windowsEntryContent(entry));
            if (!existsSync(path) || readFileSync(path, "utf8") !== windowsCommand) replaceFile(path, windowsCommand);
        },
        windowsUsers,
        readUserPath,
        writeUserPath: value => { writeUserPath(value); },
        present,
        terminate: code => process.exit(code),
    });
}

/** @param {() => void} operation */
function patiently(operation) {
    for (let tries = 0; ; tries++) {
        try { return operation(); }
        catch (cause) {
            if (tries === 20 || !["EPERM", "EBUSY", "EACCES"].includes(String(errorCode(cause)))) throw cause;
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
        }
    }
}

/** Nobody ever reads half of it. @param {string} path @param {string} content */
function replaceFile(path, content) {
    const part = `${path}.${process.pid}.part`;
    try {
        writeFileSync(part, content);
        patiently(() => { renameSync(part, path); });
    } finally { rmSync(part, { force: true }); }
}

function windowsUsers() {
    try {
        // A Node.js with more rights does not tell its command line. If the same user started it, it could be CCC.
        const out = execFileSync(trustedWindowsPowerShell(), hiddenWindowsPowerShellArgs(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
            `${windowsSystemModulesOnly}; $ErrorActionPreference = 'Stop'; $S = (Get-Process -Id $PID).SessionId; $L = @(Get-CimInstance Win32_Process | Where-Object { if ($_.CommandLine) { $_.ProcessId -ne $PID -and $_.CommandLine -match 'ccc\\.mjs|launcher\\.cjs|\\\\releases\\\\release-' } else { $_.Name -eq 'node.exe' -and $_.SessionId -eq $S } } `
            + `| ForEach-Object { [string]$_.CommandLine }); `
            + `[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -Compress -InputObject $L)))`]),
        { encoding: "utf8", windowsHide: true, timeout: 60_000 });
        /** @type {unknown} */
        const found = JSON.parse(Buffer.from(out.trim(), "base64").toString("utf8"));
        if (!Array.isArray(found) || found.some(command => typeof command !== "string" || !command)) return null;
        return /** @type {string[]} */ (found);
    } catch { return null; }
}

/** @param {string} path */
function makeReadable(path) {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
        chmodSync(path, 0o755);
        for (const name of readdirSync(path)) makeReadable(join(path, name));
        return;
    }
    chmodSync(path, stat.mode & 0o100 ? 0o755 : 0o644);
}

/** @param {string} sourceRoot @param {string} targetDir */
export function materializeUnixInstallPayload(sourceRoot, targetDir) {
    return installerApplication().materializeUnixInstallPayload(sourceRoot, targetDir);
}

/** The command shell reads its files in the code page of the console and replaces %names% in them. So the path of the program
 *  stands in a file for Node.js, as an address of plain letters. `ccc` knows itself by the path that it was started with.
 *  The file it opens stays open until it ends. Windows does not move a folder with an open file, so the installer cannot remove the version that runs.
 *  @param {string} entryPoint */
export function windowsEntryContent(entryPoint) {
    return `import { openSync } from "node:fs";
import { fileURLToPath } from "node:url";
const entry = ${JSON.stringify(pathToFileURL(entryPoint).href)};
process.argv[1] = fileURLToPath(entry);
try { openSync(process.argv[1], "r"); }
catch (cause) {
    console.error("CCC cannot start: " + (cause.code === "ENOENT" ? "this file of it is missing: " : "this file of it cannot be read: ") + process.argv[1]
        + "\\nIf CCC is being installed or updated right now, try again in a moment. Otherwise install CCC again.");
    process.exit(1);
}
await import(entry);
`;
}

/** An update of Node.js often removes the one that installed CCC. The one of PATH takes over then.
 *  @param {string} targetDir */
export function unixWrapperContent(targetDir) {
    const entryPoint = join(resolve(targetDir), "dist", "index.js");
    const [node, entry] = [process.execPath, entryPoint].map(path => `'${path.replace(/'/g, "'\\''")}'`);
    const suitable = "const [a, b] = process.versions.node.split('.').map(Number); process.exit(a === 24 && b >= 15 || a >= 26 ? 0 : 1)";
    return `#!/bin/sh
node=${node}
if [ ! -x "$node" ]; then
    given=$node node=$(command -v node)
    [ -n "$node" ] && "$node" -e "${suitable}" || {
        printf 'ccc: Node.js is not at %s any more, and PATH has none that fits. Install Node.js 24.15 or later.\\n' "$given" >&2
        exit 127
    }
fi
exec "$node" ${entry} "$@"
`;
}

// Node resolves the module URL through symlinks, including macOS /var aliases.
// Compare the same filesystem identity without dispatching an imported module.
let directEntry = false;
try {
    if (process.argv[1]) {
        const invokedPath = realpathSync(process.argv[1]);
        const modulePath = realpathSync(fileURLToPath(import.meta.url));
        directEntry = isWindows ? invokedPath.toLowerCase() === modulePath.toLowerCase() : invokedPath === modulePath;
    }
} catch { /* A missing argv entry cannot name this module. */ }
if (directEntry) {
    const args = process.argv.slice(2);
    if (args.includes("--uninstall") || args.includes("-u")) {
        installerApplication().uninstall();
    } else {
        const [major, minor] = process.versions.node.split(".").map(Number);
        if (major < 24 || major === 25 || (major === 24 && minor < 15)) {
            throw new Error(`CCC installation requires Node.js ^24.15.0 || >=26.0.0 (current: ${process.versions.node}). Run the installer with a supported Node.js version, for example: mise exec node@24 -- npm run install:global.`);
        }
        if (args.includes("--postinstall")) {
            installerApplication().postinstall();
        } else {
            installerApplication().install({ skipImage: args.includes("--skip-image"), image: args.includes("--image") });
        }
    }
}
