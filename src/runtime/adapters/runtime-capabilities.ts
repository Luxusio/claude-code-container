import { spawnSync, type SpawnSyncOptionsWithStringEncoding } from "child_process";
import { existsSync } from "fs";
import { join } from "path";
import type { RuntimeCapabilitiesObservationPorts } from "../ports/runtime-capabilities.js";
import { ContainerEngineUnavailableError, type RuntimeName } from "../domain/container-runtime.js";
import { dockerInfo, dockerInfoCommand, rememberedDockerInfo, type DockerInfo } from "./docker-info.js";
import type { BoundNativeRuntimeRunner } from "./container-runtime-invocation.js";

/** Native probes normalize transport output before capability policy reads it. */
export function createNativeRuntimeCapabilitiesObservations(
    readSelectedDockerEndpoint: () => string | null,
    runner?: BoundNativeRuntimeRunner,
    /** The remedy, if what the engine or its program said gives away more than that it does not run. */
    advice: (said: string) => string | undefined = () => undefined,
): RuntimeCapabilitiesObservationPorts {
    const native = (runtime: RuntimeName, args: string[], options: SpawnSyncOptionsWithStringEncoding) =>
        runner ? runner.spawnSync(args, options) : spawnSync(runtime, args, options);
    /** What an engine is decides how containers are made and whether an old one still fits. One that is slow is asked for long, and
     *  without its answer there is nothing that CCC could guess. */
    const info = (runtime: RuntimeName, format: string): string => {
        const result = native(runtime, ["info", "--format", format], {
            encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], timeout: 30_000, killSignal: "SIGKILL",
        });
        if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT") {
            throw new ContainerEngineUnavailableError(`${runtime} did not answer within 30 seconds, so nothing was started or changed. `
                + `Check it with: ${runtime} info. If that hangs, too, restart ${runtime === "docker" ? "Docker" : "Podman"}.`);
        }
        const answer = result.status === 0 && !result.error && (runtime !== "docker" || dockerInfo(result.stdout)) ? (result.stdout ?? "").trim() : "";
        if (!answer) {
            const said = (result.error?.message ?? result.stderr ?? "").trim().split(/\r?\n/)[0].slice(0, 300);
            const remedy = advice(`${result.error?.message ?? ""}\n${result.stderr ?? ""}`)?.replace(/\.$/, "");
            const start = remedy ? `${remedy}. Then` : (runtime === "docker"
                ? process.platform === "linux" ? "Start Docker (sudo systemctl start docker, or open Docker Desktop)" : "Open Docker Desktop and wait until it says that the engine is running"
                : process.platform === "linux" ? "Start Podman (systemctl --user start podman.socket)" : "Start its machine with: podman machine start") + ", then";
            throw new ContainerEngineUnavailableError(`${runtime} does not answer${said ? ` (${said})` : ""}, so nothing was started or changed. `
                + `${start} try again. To see its own answer: ${runtime} info.`);
        }
        return answer;
    };
    let asked: DockerInfo | undefined;
    const docker = (): DockerInfo => asked ??= (runner && rememberedDockerInfo(runner.invocation)) ?? dockerInfo(info("docker", dockerInfoCommand[2]))!;
    return {
        readPlatform: () => process.platform,
        observeVersion: runtime => {
            const known = runtime === "docker" ? docker().clientVersion : undefined;
            if (known) return known;
            const result = native(runtime, ["--version"], {
                encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], timeout: 5000, killSignal: "SIGKILL",
            });
            if (result.status !== 0) return null;
            const match = (result.stdout ?? "").toString().match(/\b(\d+\.\d+(?:\.\d+)?)/);
            return match ? match[1] : null;
        },
        observeDockerOperatingSystem: () => {
            const system = docker().system.toLowerCase();
            return system.includes("docker desktop") ? "desktop" : system.includes("rancher desktop") ? "rancher" : "other";
        },
        readSelectedDockerEndpoint,
        observePodmanRemote: () => {
            if (runner) return runner.invocation.transport.kind === "podman-remote";
            return info("podman", "{{.Host.Remote}}").toLowerCase() === "true";
        },
        observeDockerSecurityOptions: () => docker().rootless,
        observePodmanRootless: () => {
            const rootless = info("podman", "{{.Host.Security.Rootless}}").toLowerCase();
            return rootless === "true" ? true : rootless === "false" ? false : null;
        },
        readWslDistributionName: () => process.env.WSL_DISTRO_NAME,
        observeWslMirroredLoopback: () => existsSync("/sys/class/net/loopback0"),
        readRuntimeSocketOverride: () => process.env.CCC_RUNTIME_SOCKET,
        readXdgRuntimeDirectory: () => runner ? runner.invocation.selectors.XDG_RUNTIME_DIR ?? undefined : process.env.XDG_RUNTIME_DIR,
        readEffectiveUidOrDefault: defaultUid => typeof process.getuid === "function" ? process.getuid() : defaultUid,
        joinPodmanSocketPath: xdg => join(xdg, "podman", "podman.sock"),
    };
}
