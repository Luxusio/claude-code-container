import type { SpawnSyncReturns } from "node:child_process";
import { describe, expect, it } from "vitest";
import { ensureIsolatedNetwork, ISOLATED_NETWORK } from "../container/adapters/isolated-network.js";

const reply = (status: number, stdout = "", stderr = ""): SpawnSyncReturns<string> =>
    ({ pid: 1, output: [], stdout, stderr, status, signal: null });

function docker(...replies: SpawnSyncReturns<string>[]) {
    const calls: string[][] = [];
    return { calls, run: (args: string[]) => { calls.push(args); return replies.shift() ?? reply(1); } };
}

describe("isolated container network", () => {
    it("reuses a network that separates containers", () => {
        const d = docker(reply(0, "bridge false\n"));
        expect(ensureIsolatedNetwork(d.run)).toBe(ISOLATED_NETWORK);
        expect(d.calls.map(args => args[1])).toEqual(["inspect"]);
    });
    it("creates a missing network without traffic between containers", () => {
        const d = docker(reply(1), reply(0, "id\n"), reply(0, "bridge false\n"));
        expect(ensureIsolatedNetwork(d.run)).toBe(ISOLATED_NETWORK);
        expect(d.calls[1]).toEqual(["network", "create", "--driver", "bridge", "--opt",
            "com.docker.network.bridge.enable_icc=false", "--label", "ccc.managed=true", ISOLATED_NETWORK]);
    });
    it("accepts the network another CCC created at the same time", () => {
        const d = docker(reply(1), reply(1, "", "already exists"), reply(0, "bridge false\n"));
        expect(ensureIsolatedNetwork(d.run)).toBe(ISOLATED_NETWORK);
    });
    it("refuses a network of that name that connects containers", () => {
        expect(() => ensureIsolatedNetwork(docker(reply(0, "bridge \n")).run)).toThrow("lets containers reach each other");
    });
    it("reports why the network could not be created", () => {
        expect(() => ensureIsolatedNetwork(docker(reply(1), reply(1, "", "no address pool"), reply(1)).run)).toThrow("no address pool");
    });
});
