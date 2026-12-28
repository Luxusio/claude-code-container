import type { SpawnSyncOptionsWithStringEncoding, SpawnSyncReturns } from "node:child_process";
import { CccError } from "../../failure/domain/index.js";

export const ISOLATED_NETWORK = "ccc-isolated";
const ICC = "com.docker.network.bridge.enable_icc";

type Run = (args: string[], options: SpawnSyncOptionsWithStringEncoding) => SpawnSyncReturns<string>;

const networkCall = (run: Run) => (args: string[]) =>
    run(["network", ...args], { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 });

/**
 * One bridge for every container: each has its own ports and loopback, and the
 * bridge carries no traffic between them. One network keeps CCC clear of
 * Docker's limited address pools, however many containers exist.
 */
export function ensureIsolatedNetwork(run: Run): string {
    const call = networkCall(run);
    const inspect = () => {
        const result = call(["inspect", "--format", `{{.Driver}} {{index .Options "${ICC}"}}`, ISOLATED_NETWORK]);
        if (result.error || result.status !== 0) return false;
        if (result.stdout.trim() !== "bridge false") {
            throw new CccError("container", `The Docker network ${ISOLATED_NETWORK} lets containers reach each other. Remove it with "docker network rm ${ISOLATED_NETWORK}" and start again.`);
        }
        return true;
    };
    if (inspect()) return ISOLATED_NETWORK;
    const created = call(["create", "--driver", "bridge", "--opt", `${ICC}=false`, "--label", "ccc.managed=true", ISOLATED_NETWORK]);
    // Another CCC may have created it in between, so the network itself decides.
    if (!inspect()) {
        throw new CccError("failed", `The Docker network ${ISOLATED_NETWORK} could not be created: ${(created.stderr || created.error?.message || "unknown error").trim()}`);
    }
    return ISOLATED_NETWORK;
}

/**
 * A container keeps the ID of its network. After `docker network prune` or a reset of the engine it
 * cannot start until it is connected to the network that has the name now. Answers whether that was done.
 */
export function restoreIsolatedNetwork(run: Run, containerId: string): boolean {
    const call = networkCall(run);
    const container = run(["inspect", "--format", `{{.HostConfig.NetworkMode}} {{with index .NetworkSettings.Networks "${ISOLATED_NETWORK}"}}{{.NetworkID}}{{end}}`, containerId],
        { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 });
    if (container.error || container.status !== 0) return false;
    const [mode, connected = ""] = container.stdout.trim().split(" ");
    if (mode !== ISOLATED_NETWORK) return false;
    const current = call(["inspect", "--format", "{{.Id}}", ISOLATED_NETWORK]);
    if (current.error || (current.status !== 0 && !/not found|no such network/i.test(current.stderr))) return false;
    if (current.status === 0 && connected !== "" && current.stdout.trim() === connected) return false;
    ensureIsolatedNetwork(run);
    // The old connection names a network that is gone; without it there is nothing to disconnect.
    call(["disconnect", "--force", ISOLATED_NETWORK, containerId]);
    const reconnected = call(["connect", ISOLATED_NETWORK, containerId]);
    return !reconnected.error && reconnected.status === 0;
}
