import { spawnSync, type SpawnSyncOptions } from "child_process";
import { bindNativeRuntimeInvocation, captureNativeRuntimeInvocation, currentNativeRuntimeInvocation, type BoundNativeSpawnSync } from "../../container-runtime.js";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { homedir, tmpdir } from "os";
import { join } from "path";
import { gitConfigInstallShell, gitConfigLocked, stagedGitConfig, withIncludedIdentity } from "./host-git-config.js";
import { systemLineEnds } from "./system-line-ends.js";
import type { HostCredentialRefreshPorts } from "../ports/host-refresh.js";
import { SSH_CREDENTIAL_COPY_FAILURE_STAGES, sshCredentialCopyShell } from "./ssh-material.js";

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
    /** The settings of the user. Undefined if CCC cannot read them, so that the engine says what is wrong. */
    const settings = () => {
        try { return existsSync(hostGitConfig) ? readFileSync(hostGitConfig, "utf8").replace(/^\uFEFF/, "") : ""; }
        catch { return undefined; }
    };
    /** The folder of this computer that the container was made for. */
    const projectOf = (target: string) => {
        const {status, stdout} = native(gitCli, ["container", "inspect", "--format", '{{index .Config.Labels "ccc.project.path"}}', target],
            { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 });
        return status === 0 ? String(stdout).trim() : "";
    };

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
            const own = settings();
            if (own !== undefined) {
                const directory = mkdtempSync(join(tmpdir(), "ccc-gitconfig-")), file = join(directory, "gitconfig");
                try {
                    // The settings of the user come later and win, as on this computer.
                    writeFileSync(file, lineEnds + own, { mode: 0o600 });
                    // The container has only this file, not the ones that it includes.
                    if (/^\s*\[\s*include/im.test(own)) withIncludedIdentity(file, projectOf(target));
                    const copied = native(gitCli, ["cp", file, `${target}:${stagedGitConfig}`], { stdio: "ignore" });
                    return { status: copied.status };
                } finally { rmSync(directory, { recursive: true, force: true }); }
            }
            const copied = native(gitCli, ["cp", hostGitConfig, `${target}:${stagedGitConfig}`], { stdio: "ignore" });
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
                    gitConfigInstallShell,
                    "ccc-gitconfig-install",
                    stagedGitConfig,
                    hostSshRoot,
                    "/tmp/.ssh-copy",
                ],
                { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 60_000 },
            );
            const place = String(installed.stdout ?? "").trim();
            if (installed.status === gitConfigLocked) console.error(`[ccc] Git settings of this computer did not reach the container, because ${place} is in the way. Delete that file in the container if no Git runs there, then start again.`);
            else if (place) console.error(`[ccc] Git settings in the container were replaced with the ones of this computer. The earlier file is ${place} in the container.`);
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
