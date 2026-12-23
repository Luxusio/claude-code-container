import type { SpawnSyncOptionsWithStringEncoding, SpawnSyncReturns } from "node:child_process";

export const ISOLATED_NETWORK = "ccc-isolated";
const ICC = "com.docker.network.bridge.enable_icc";

type Run = (args: string[], options: SpawnSyncOptionsWithStringEncoding) => SpawnSyncReturns<string>;

/**
 * One bridge for every container: each has its own ports and loopback, and the
 * bridge carries no traffic between them. One network keeps CCC clear of
 * Docker's limited address pools, however many containers exist.
 */
export function ensureIsolatedNetwork(run: Run): string {
    const call = (args: string[]) => run(["network", ...args], { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 });
    const inspect = () => {
        const result = call(["inspect", "--format", `{{.Driver}} {{index .Options "${ICC}"}}`, ISOLATED_NETWORK]);
        if (result.error || result.status !== 0) return false;
        if (result.stdout.trim() !== "bridge false") {
            throw new Error(`The Docker network ${ISOLATED_NETWORK} lets containers reach each other. Remove it with "docker network rm ${ISOLATED_NETWORK}" and start again.`);
        }
        return true;
    };
    if (inspect()) return ISOLATED_NETWORK;
    const created = call(["create", "--driver", "bridge", "--opt", `${ICC}=false`, "--label", "ccc.managed=true", ISOLATED_NETWORK]);
    // Another CCC may have created it in between, so the network itself decides.
    if (!inspect()) {
        throw new Error(`The Docker network ${ISOLATED_NETWORK} could not be created: ${(created.stderr || created.error?.message || "unknown error").trim()}`);
    }
    return ISOLATED_NETWORK;
}
