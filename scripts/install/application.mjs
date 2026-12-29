import {
    runtimePreference, imageLabels, fingerprintFiles, fingerprintDirectories, unixPayloadCopies,
    PATH_LIMIT, earlierWindowsFiles, neverCurrentReleases, unusedWindowsReleases, selectedRuntimeOverride, normalizePathEntry, splitUserPath, isPackagedInstall,
    errorCode,
} from "./domain.mjs";
/** @typedef {{status:"ready"}|{status:"failed"}|{status:"skipped",reason:string}} ImageOutcome */
/** @param {import('./ports.mjs').InstallerPorts} ports */
export function createInstallerApplication(ports) {
    function build() {
        ports.present({ kind: "building" });
        ports.sourceBuild();
    }
    function detectRuntime() {
        const override = selectedRuntimeOverride(ports.runtimeOverride());
        if (override) return override;
        for (const runtime of runtimePreference) {
            if (ports.runtimeAvailable(runtime)) return runtime;
        }
        return null;
    }
    /** @param {import('./ports.mjs').InstallerRuntime} runtime */
    function getImageHash(runtime) {
        try {
            for (const label of imageLabels) {
                const value = ports.imageLabel(runtime, label);
                if (value) return value;
            }
            return null;
        } catch {
            return null;
        }
    }
    /** @param {boolean} [again] @returns {ImageOutcome} */
    function buildImage(again = false) {
        const runtime = detectRuntime();
        if (!runtime) {
            ports.present({ kind: "runtime-unavailable" });
            return { status: "skipped", reason: "no runtime detected" };
        }
        ports.present({ kind: "runtime-selected", runtime });

        const currentHash = ports.contentHash(fingerprintFiles, fingerprintDirectories);
        const imageHash = getImageHash(runtime);
        if (currentHash === imageHash) {
            ports.present({ kind: "image-current", hash: currentHash });
            return { status: "ready" };
        }
        // New containers would silently get another system, and the build takes many minutes.
        if (!again && ports.imageExists(runtime)) {
            ports.present({ kind: "image-kept" });
            return { status: "skipped", reason: "the image that is there stays" };
        }
        ports.present({ kind: "image-rebuilding", runtime, previousHash: imageHash, hash: currentHash });
        try {
            const buildResult = ports.buildContainer(runtime, currentHash, ports.githubTokenConfigured());
            if (buildResult.status === "failed") throw buildResult.cause;
            ports.present({ kind: "image-built" });
            return { status: "ready" };
        } catch (e) {
            ports.present({ kind: "image-build-failed", runtime, cause: e });
            return { status: "failed" };
        }
    }

    /** @param {string} installDir */
    function tryAddInstallDirToUserPath(installDir) {
        if (!ports.exists(installDir)) {
            ports.present({ kind: "path-directory-missing", installDir });
            return;
        }
        let current;
        try {
            current = ports.readUserPath();
        } catch (e) {
            ports.present({ kind: "path-read-failed", installDir, cause: e });
            return;
        }
        const parts = splitUserPath(current);
        const target = normalizePathEntry(installDir);
        if (parts.some(p => normalizePathEntry(p) === target)) {
            ports.present({ kind: "path-present" });
            return;
        }
        const next = [...parts, installDir].join(";");
        if (next.length >= PATH_LIMIT) {
            ports.present({ kind: "path-too-long", installDir, length: next.length, limit: PATH_LIMIT });
            return;
        }
        try {
            ports.writeUserPath(next);
            ports.present({ kind: "path-added" });
        } catch (e) {
            ports.present({ kind: "path-write-failed", installDir, cause: e });
        }
    }

    /** @param {string} installDir */
    function tryRemoveInstallDirFromUserPath(installDir) {
        let current;
        try {
            current = ports.readUserPath();
        } catch {
            return; // best-effort during uninstall
        }
        const parts = splitUserPath(current);
        const target = normalizePathEntry(installDir);
        const kept = parts.filter(p => normalizePathEntry(p) !== target);
        if (kept.length === parts.length) return;
        try {
            ports.writeUserPath(kept.join(";"));
            ports.present({ kind: "path-removed" });
        } catch {
            // best-effort
        }
    }

    /** @param {unknown} cause */
    function failureDetail(cause) {
        return cause instanceof Error ? cause.message : String(cause);
    }

    /** @param {string} path @param {string} ancestor */
    function isWithin(path, ancestor) {
        for (;;) {
            if (path === ancestor) return true;
            const parent = ports.parentPath(path);
            if (parent === path) return false;
            path = parent;
        }
    }

    /** @param {string} sourceRoot @param {string} targetDir @param {boolean} [canonical] */
    function assertSeparatePayloadSource(sourceRoot, targetDir, canonical = false) {
        if (isWithin(sourceRoot, targetDir)
            || [...unixPayloadCopies.map(entry => entry.path), "package.json"].some(path => {
                const input = ports.joinPath(sourceRoot, path);
                const resolvedInput = canonical ? ports.realPath(input) : input;
                return isWithin(targetDir, resolvedInput) || isWithin(resolvedInput, targetDir);
            })) {
            throw new Error(`Refusing unsafe global install payload target: ${targetDir} overlaps source ${sourceRoot}`);
        }
    }

    /** @param {string} targetDir */
    function canonicalMissingTarget(targetDir) {
        const names = [ports.basePath(targetDir)];
        let parent = ports.parentPath(targetDir);
        for (;;) {
            try {
                return ports.joinPath(ports.realPath(parent), ...names);
            } catch (cause) {
                if (errorCode(cause) !== "ENOENT") throw cause;
                const nextParent = ports.parentPath(parent);
                if (nextParent === parent) throw cause;
                names.unshift(ports.basePath(parent));
                parent = nextParent;
            }
        }
    }

    /** @param {string} targetDir */
    function payloadTargetKind(targetDir) {
        const kind = ports.pathKind(targetDir);
        if (targetDir === ports.parentPath(targetDir) || (kind !== "missing" && kind !== "directory")) {
            throw new Error(`Refusing unsafe global install payload target: ${targetDir} (${kind})`);
        }
        return kind;
    }

    /** @param {string} targetBin */
    function launcherTargetKind(targetBin) {
        const kind = ports.pathKind(targetBin);
        if (kind !== "missing" && kind !== "file" && kind !== "symlink") {
            throw new Error(`Refusing unsafe global install launcher target: ${targetBin} (${kind})`);
        }
        return kind;
    }

    /** @param {string} targetDir @param {() => void} operation @param {() => void} [prepareParent] */
    function withUnixDestinationGuard(targetDir, operation, prepareParent) {
        const lock = `${targetDir}.install-lock.json`;
        let entered = false;
        function run() {
            ports.withDestinationLock(lock, () => {
                entered = true;
                clearEarlierGuard(`${targetDir}.install-lock`);
                recoverInterrupted(targetDir);
                operation();
                return undefined;
            });
        }
        try {
            run();
        } catch (cause) {
            if (entered || errorCode(cause) !== "ENOENT") throw cause;
            // Missing parents cannot contain an installation or its sibling lock.
            if (prepareParent === undefined) return false;
            prepareParent();
            run();
        }
        return true;
    }

    /** Older versions held a folder without a note who made it. @param {string} guard */
    function clearEarlierGuard(guard) {
        if (ports.pathKind(guard) === "missing") return;
        if (!ports.isLeftoverDirectory(guard)) {
            throw new Error(`Refusing concurrent Unix installation: guard exists at ${guard}. Inspect it before retrying.`);
        }
        ports.removeEmptyDirectory(guard);
    }

    /** An installer that was ended between its two renames left the working version only in its stage. @param {string} targetDir */
    function recoverInterrupted(targetDir) {
        const parent = ports.parentPath(targetDir), prefix = `${ports.basePath(targetDir)}.install-stage-`;
        for (const name of ports.listDirectory(parent)) {
            const stage = ports.joinPath(parent, name);
            if (!name.startsWith(prefix) || ports.pathKind(stage) !== "directory") continue;
            const previous = ports.joinPath(stage, "previous-payload");
            if (ports.pathKind(targetDir) === "missing" && ports.pathKind(previous) === "directory") ports.renamePath(previous, targetDir);
            ports.removeDirectory(stage, false);
        }
    }

    /** @param {string} sourceRoot @param {string} payload */
    function fillPayload(sourceRoot, payload) {
        ports.ensureDirectory(payload);
        for (const entry of unixPayloadCopies) {
            ports.copy(ports.joinPath(sourceRoot, entry.path), ports.joinPath(payload, entry.path), entry.recursive);
        }
        ports.writeUnixPackage(sourceRoot, payload);
    }

    /** @param {string} sourceRoot @param {string} targetDir @param {string} [targetBin] @param {() => void} [afterPublication] */
    function replaceUnixPayload(sourceRoot, targetDir, targetBin, afterPublication) {
        const resolvedSourceRoot = ports.resolvePath(sourceRoot);
        const resolvedTargetDir = ports.resolvePath(targetDir);
        assertSeparatePayloadSource(resolvedSourceRoot, resolvedTargetDir);
        withUnixDestinationGuard(resolvedTargetDir, () => {
            const previousKind = payloadTargetKind(resolvedTargetDir);
            const canonicalSource = ports.realPath(resolvedSourceRoot);
            const canonicalTarget = previousKind === "directory" ? ports.realPath(resolvedTargetDir) : canonicalMissingTarget(resolvedTargetDir);
            assertSeparatePayloadSource(canonicalSource, canonicalTarget, true);
            if (targetBin !== undefined) launcherTargetKind(targetBin);

            const stage = ports.createTemporaryDirectory(`${resolvedTargetDir}.install-stage-`);
            const payload = ports.joinPath(stage, "payload");
            const previousPayload = ports.joinPath(stage, "previous-payload");
            const launcher = ports.joinPath(stage, "launcher");
            let retainStage = false;
            let failed = false;
            /** @type {unknown} */
            let failure;
            try {
                fillPayload(resolvedSourceRoot, payload);
                // The umask of the installing user, or a private checkout, must not keep other users from running it.
                ports.makeReadable(payload);
                if (targetBin !== undefined) ports.writeUnixLauncher(launcher, resolvedTargetDir);

                let previousMoved = false;
                let payloadPublished = false;
                try {
                    if (previousKind === "directory") {
                        ports.renamePath(resolvedTargetDir, previousPayload);
                        previousMoved = true;
                    }
                    ports.renamePath(payload, resolvedTargetDir);
                    payloadPublished = true;
                    // The old regular file or symlink remains intact until this last rename.
                    if (targetBin !== undefined) ports.renamePath(launcher, targetBin);
                } catch (cause) {
                    try {
                        // Move only our new payload away; never recursively remove a live target.
                        if (payloadPublished) ports.renamePath(resolvedTargetDir, payload);
                        if (previousMoved) ports.renamePath(previousPayload, resolvedTargetDir);
                    } catch (restoreCause) {
                        retainStage = true;
                        const recovery = previousMoved ? `Recovery payload: ${previousPayload}` : `New payload remains at ${resolvedTargetDir}; no previous payload existed`;
                        throw new AggregateError([cause, restoreCause],
                            `Unix installation publication failed: ${failureDetail(cause)}; restoration failed: ${failureDetail(restoreCause)}. ${recovery}; retained staging directory: ${stage}.`,
                            { cause });
                    }
                    throw cause;
                }
            } catch (cause) {
                failed = true;
                failure = cause;
            }
            if (!retainStage) {
                try {
                    ports.removeDirectory(stage, false);
                } catch (cause) {
                    const detail = `Could not clean owned Unix installation staging directory ${stage}: ${failureDetail(cause)}`;
                    if (failed) throw new AggregateError([failure, cause], `${failureDetail(failure)}; ${detail}`, { cause: failure });
                    throw new Error(`Unix installation publication completed; ${detail}`, { cause });
                }
            }
            if (failed) throw failure;
            afterPublication?.();
        }, () => {
            // Validate aliases before creating absent parent scaffolding.
            assertSeparatePayloadSource(ports.realPath(resolvedSourceRoot), canonicalMissingTarget(resolvedTargetDir), true);
            ports.ensureDirectory(ports.parentPath(resolvedTargetDir));
        });
    }

    /** @param {string} sourceRoot @param {string} targetDir */
    function materializeUnixInstallPayload(sourceRoot, targetDir) {
        replaceUnixPayload(sourceRoot, targetDir);
    }
    /** @param {string} targetDir */
    function unixWrapperContent(targetDir) {
        return ports.unixWrapperContent(targetDir);
    }

    /** Every version lies complete in a folder of its own, so a later build or installation changes nothing under a running program.
     *  @param {string} installDir @param {string} cmdPath */
    function installWindowsRelease(installDir, cmdPath) {
        const source = ports.resolvePath(ports.sourceRoot()), releases = ports.joinPath(installDir, "releases");
        assertSeparatePayloadSource(source, releases);
        ports.ensureDirectory(releases);
        withWindowsLock(installDir, () => {
            for (const name of neverCurrentReleases(ports.listDirectory(releases), ports.currentWindowsRelease(installDir))) removeRelease(releases, name);
            const stage = ports.createTemporaryDirectory(ports.joinPath(releases, "stage-"));
            let name;
            try {
                fillPayload(source, stage);
                name = ports.windowsReleaseName(source, ports.listDirectory(releases));
                ports.publishDirectory(stage, ports.joinPath(releases, name));
            } catch (cause) {
                ports.removeDirectory(stage, true);
                throw cause;
            }
            ports.writeWindowsLauncher(cmdPath, ports.joinPath(releases, name, "dist", "index.js"));
            tidyWindowsReleases(installDir, name);
        });
    }

    /** @param {string} installDir @param {() => void} operation */
    function withWindowsLock(installDir, operation) {
        ports.withDestinationLock(ports.joinPath(installDir, "install-lock.json"), () => { operation(); return undefined; });
    }

    /** @param {string} releases @param {string} name */
    function removeRelease(releases, name) {
        const path = ports.joinPath(releases, name), stage = ports.joinPath(releases, `stage-of-${name}`);
        try {
            // A folder with an open file does not move, and then all of it stays.
            if (!name.startsWith("stage-")) ports.renamePath(path, stage);
            ports.removeDirectory(name.startsWith("stage-") ? path : stage, true);
        } catch { /* The next installation tries again. */ }
    }

    /** Removes what nobody uses any more. What is in use stays until a later installation. Returns whether anything stays besides `current`.
     *  @param {string} installDir @param {string | null} current */
    function tidyWindowsReleases(installDir, current) {
        const releases = ports.joinPath(installDir, "releases");
        if (!ports.exists(releases)) return false;
        const users = ports.windowsUsers(), all = ports.listDirectory(releases), names = all.filter(name => name.startsWith("release-"));
        const unused = users ? unusedWindowsReleases(names, current, users) : [];
        for (const name of [...unused, ...all.filter(name => name.startsWith("stage-"))]) removeRelease(releases, name);
        // Of an installer that was ended while it wrote.
        for (const name of ports.listDirectory(installDir).filter(name => /^ccc\..*\.part$/.test(name))) {
            try { ports.removeFile(ports.joinPath(installDir, name)); } catch { /* The next installation tries again. */ }
        }
        if (users && !users.some(command => command.includes(earlierWindowsFiles[0]))) {
            for (const name of earlierWindowsFiles) {
                const path = ports.joinPath(installDir, name);
                try { if (ports.exists(path)) ports.removeFile(path); } catch { /* The same. */ }
            }
        }
        return ports.listDirectory(releases).some(name => name !== current);
    }

    /** @param {boolean} skipImage */
    function linkBinary(skipImage) {
        const installDir = ports.installDirectory();

        if (ports.platform() === "windows") {
            const cmdPath = ports.joinPath(installDir, "ccc.cmd");
            installWindowsRelease(installDir, cmdPath);
            ports.present({ kind: "installed", path: cmdPath });

            tryAddInstallDirToUserPath(installDir);
            return;
        }

        const targetDir = ports.joinPath(installDir, "ccc-dist");
        const targetBin = ports.joinPath(installDir, "ccc");
        let shadowed = false;
        try {
            replaceUnixPayload(ports.sourceRoot(), targetDir, targetBin, () => {
                try {
                    for (const alias of ports.observeUnixLauncherAliases(targetBin)) {
                        if (alias.kind === "known-npm") {
                            ports.publishUnixLauncherAlias(alias, targetBin);
                            ports.present({ kind: "unix-launcher-alias-updated", path: alias.path, target: targetBin });
                        } else if (alias.preempts) {
                            shadowed = true;
                            ports.present({ kind: "unix-launcher-shadowed", path: alias.path, target: targetBin });
                        }
                    }
                } catch (cause) {
                    throw new Error(`Canonical CCC installation is published at ${targetBin}, but launcher repair is incomplete. Use ${targetBin} explicitly: ${failureDetail(cause)}`, { cause });
                }
            });
            ports.present({ kind: "installed", path: targetBin });
        } catch (e) {
            if (errorCode(e) === "EACCES") {
                ports.present({ kind: "permission-denied", operation: "install", directory: installDir, skipImage });
                ports.terminate(1);
            }
            throw e;
        }
        return shadowed ? targetBin : undefined;
    }

    /** @param {{skipImage?:boolean, image?:boolean}} [options] `image`: also makes a new one in place of one that is there. */
    function install({ skipImage = false, image: again = false } = {}) {
        if (ports.platform() === "unix" && !ports.canWrite(ports.installDirectory())) {
            // Said before the builds, which take many minutes.
            ports.present({ kind: "permission-denied", operation: "install", directory: ports.installDirectory(), skipImage });
            ports.terminate(1);
        }
        build();
        /** @type {ImageOutcome} */
        const image = skipImage ? { status: "skipped", reason: "--skip-image" } : buildImage(again);
        const command = linkBinary(skipImage);
        ports.present({ kind: "cli-installed", ...(command ? { command } : {}) });
        if (image.status === "ready") {
            ports.present({ kind: "image-ready" });
        } else if (image.status === "failed") {
            ports.present({ kind: "image-partial-success" });
        } else {
            ports.present({ kind: "image-skipped", reason: image.reason });
        }
    }

    function postinstall() {
        const inNodeModules = isPackagedInstall(ports.sourceRoot(), ports.platform());
        if (inNodeModules) {
            // Global/local npm install: dist/ is shipped in the tarball, skip build.
            return;
        }
        // Source repo after plain `npm install`: ensure dist/ is fresh.
        build();
    }

    function uninstall() {
        const installDir = ports.installDirectory();

        if (ports.platform() === "windows") {
            const cmdPath = ports.joinPath(installDir, "ccc.cmd");
            // Either can be alone after an uninstallation that was cut off.
            const files = [cmdPath, ports.joinPath(installDir, "ccc.mjs")].filter(path => ports.exists(path));
            if (files.length) {
                for (const path of files) ports.removeFile(path);
                ports.present({ kind: "removed", path: cmdPath });
            } else {
                ports.present({ kind: "not-installed" });
            }
            if (ports.exists(ports.joinPath(installDir, "releases"))) withWindowsLock(installDir, () => {
                const releases = ports.joinPath(installDir, "releases");
                if (tidyWindowsReleases(installDir, null)) ports.present({ kind: "releases-in-use", path: releases });
                else ports.removeEmptyDirectory(releases);
            });
            tryRemoveInstallDirFromUserPath(installDir);
            return;
        }

        const targetDir = ports.resolvePath(ports.joinPath(installDir, "ccc-dist"));
        const targetBin = ports.joinPath(installDir, "ccc");
        try {
            const guarded = withUnixDestinationGuard(targetDir, () => {
                const payloadKind = payloadTargetKind(targetDir);
                const launcherKind = launcherTargetKind(targetBin);
                let removed = false;
                if (launcherKind !== "missing") {
                    for (const alias of ports.restoreUnixLauncherAliases(targetBin)) {
                        ports.present({ kind: alias.target === null ? "unix-launcher-alias-removed" : "unix-launcher-alias-restored", path: alias.path });
                    }
                    ports.removeFile(targetBin);
                    ports.present({ kind: "removed", path: targetBin });
                    removed = true;
                }
                if (payloadKind === "directory") {
                    ports.removeDirectory(targetDir, false);
                    ports.present({ kind: "removed", path: targetDir });
                    removed = true;
                }
                if (!removed) ports.present({ kind: "not-installed" });
            });
            if (!guarded) ports.present({ kind: "not-installed" });
        } catch (e) {
            if (errorCode(e) === "EACCES") {
                ports.present({ kind: "permission-denied", operation: "uninstall", directory: installDir });
                ports.terminate(1);
            }
            throw e;
        }
    }
    return { install, uninstall, postinstall, buildImage, materializeUnixInstallPayload, unixWrapperContent };
}
