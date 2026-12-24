import { spawnSync, type SpawnSyncOptions } from "child_process";
import { bindNativeRuntimeInvocation, captureNativeRuntimeInvocation, currentNativeRuntimeInvocation, type BoundNativeSpawnSync } from "../../container-runtime.js";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { homedir, tmpdir } from "os";
import { join } from "path";
import { systemLineEnds } from "./system-line-ends.js";
import type { HostCredentialRefreshPorts } from "../ports/host-refresh.js";
import { gitSigningKeyRewriteShell, SSH_CREDENTIAL_COPY_FAILURE_STAGES, sshCredentialCopyShell } from "./ssh-material.js";

export function createNativeHostCredentialRefreshPorts(selectRuntime: () => string, runner?: BoundNativeSpawnSync): HostCredentialRefreshPorts {
    let bound = runner;
    const native = (cli: string, args: readonly string[], options: SpawnSyncOptions) => {
        if (!bound && (cli === "docker" || cli === "podman")) {
            const current = currentNativeRuntimeInvocation();
            bound = bindNativeRuntimeInvocation(current?.runtime === cli ? current : captureNativeRuntimeInvocation(cli)).spawnSync;
        }
        return bound ? bound(args, options) : spawnSync(cli, args, options);
    };
    let hostSshDir: string;
    let hostGitConfig: string;
    let lineEnds = "";
    let gitCli: string;
    let hostSshRoot: string;
    const stagedPath = "/tmp/ccc-host-gitconfig";

    return {
        refreshSsh(target) {
            hostSshDir = join(homedir(), ".ssh");
            const cli = selectRuntime();
            const copied = native(cli,
                [
                    "exec",
                    target,
                    "sh",
                    "-c",
                    sshCredentialCopyShell(true),
                    "ccc-ssh-copy",
                    "/home/ccc/.ssh",
                    "/tmp/.ssh-copy",
                ],
                { stdio: "ignore" },
            );
            return {
                get status() { return copied.status; },
                get failureStage() {
                    const status = copied.status;
                    return status === null ? undefined : SSH_CREDENTIAL_COPY_FAILURE_STAGES[status];
                },
            };
        },
        hostSshSourceExists() {
            return existsSync(hostSshDir);
        },
        hostGitConfigExists() {
            hostGitConfig = join(homedir(), ".gitconfig");
            lineEnds = systemLineEnds();
            return lineEnds !== "" || existsSync(hostGitConfig);
        },
        stageHostGitConfig(target) {
            gitCli = selectRuntime();
            hostSshRoot = join(homedir(), ".ssh").replace(/\\/g, "/").replace(/\/+$/, "");
            if (lineEnds) {
                const directory = mkdtempSync(join(tmpdir(), "ccc-gitconfig-")), file = join(directory, "gitconfig");
                try {
                    // The settings of the user come later and win, as on this computer.
                    writeFileSync(file, lineEnds + (existsSync(hostGitConfig) ? readFileSync(hostGitConfig, "utf8") : ""));
                    const copied = native(gitCli, ["cp", file, `${target}:${stagedPath}`], { stdio: "ignore" });
                    return { status: copied.status };
                } finally { rmSync(directory, { recursive: true, force: true }); }
            }
            const copied = native(gitCli, ["cp", hostGitConfig, `${target}:${stagedPath}`], { stdio: "ignore" });
            return { get status() { return copied.status; } };
        },
        installHostGitConfig(target) {
            const installed = native(gitCli,
                [
                    "exec",
                    "--user",
                    "root",
                    target,
                    "sh",
                    "-c",
                    `set -e; cp ${stagedPath} /home/ccc/.gitconfig; `
                    + "git config --file /home/ccc/.gitconfig --add safe.directory '*'; "
                    + gitSigningKeyRewriteShell()
                    + "; "
                    + `chown ccc:ccc /home/ccc/.gitconfig; rm -f ${stagedPath}`,
                    "ccc-signing-key-rewrite",
                    "/home/ccc/.gitconfig",
                    hostSshRoot,
                    "/tmp/.ssh-copy",
                ],
                { stdio: "ignore" },
            );
            return { get status() { return installed.status; } };
        },
        reportSshRefreshFailure(stage) {
            console.error("[ccc] WARNING: failed to refresh copied SSH credentials inside container" + (stage ? ` (stage: ${stage})` : ""));
        },
        reportGitCopyFailure() {
            console.error("[ccc] WARNING: failed to copy host .gitconfig into container");
        },
        reportGitInstallFailure() {
            console.error("[ccc] WARNING: failed to install host .gitconfig inside container");
        },
    };
}
