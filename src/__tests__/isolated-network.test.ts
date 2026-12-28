import type { SpawnSyncReturns } from "node:child_process";
import { describe, expect, it } from "vitest";
import { ensureIsolatedNetwork, ISOLATED_NETWORK, restoreIsolatedNetwork } from "../container/adapters/isolated-network.js";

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

describe("a container whose network is gone", () => {
    const verbs = (calls: string[][]) => calls.map(args => args[0] === "network" ? args[1] : args[0]);

    it("is connected to a network made anew", () => {
        const d = docker(reply(0, `${ISOLATED_NETWORK} old\n`), reply(1, "", "network not found"),
            reply(1), reply(0, "new\n"), reply(0, "bridge false\n"), reply(0), reply(0));
        expect(restoreIsolatedNetwork(d.run, "id")).toBe(true);
        expect(verbs(d.calls)).toEqual(["inspect", "inspect", "inspect", "create", "inspect", "disconnect", "connect"]);
        expect(d.calls.at(-1)).toEqual(["network", "connect", ISOLATED_NETWORK, "id"]);
    });
    it("is connected to the network that has the name now", () => {
        const d = docker(reply(0, `${ISOLATED_NETWORK} old\n`), reply(0, "new\n"), reply(0, "bridge false\n"), reply(1), reply(0));
        expect(restoreIsolatedNetwork(d.run, "id")).toBe(true);
        expect(verbs(d.calls)).toEqual(["inspect", "inspect", "inspect", "disconnect", "connect"]);
    });
    it.each([
        ["another network", [reply(0, "host \n")]],
        ["its network in place", [reply(0, `${ISOLATED_NETWORK} same\n`), reply(0, "same\n")]],
        ["an engine that does not answer", [reply(0, `${ISOLATED_NETWORK} old\n`), reply(1, "", "cannot connect to the docker daemon")]],
    ])("is left alone with %s", (_name, replies) => {
        const d = docker(...replies);
        expect(restoreIsolatedNetwork(d.run, "id")).toBe(false);
        expect(verbs(d.calls)).toEqual(replies.map(() => "inspect"));
    });
});
