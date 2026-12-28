import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { probeProcessLiveness } from "@ccc/device-lab/providers/state/process-identity.mjs";
import { brokerUsers } from "../../device-lab-mcp/src/adapters/broker-users.mjs";
import { deviceLabTestHomeEnvironment } from "./helpers/device-lab-test-environment.js";

let home: string;
const children: ChildProcess[] = [];
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "ccc-broker-users-")); });
afterEach(() => {
    for (const child of children.splice(0)) child.kill("SIGKILL");
    rmSync(home, { recursive: true, force: true });
});

it("counts the servers that still run, and forgets those that ended", () => {
    const directory = join(home, "users");
    const users = brokerUsers(directory);
    expect(users.others()).toBe(false);
    users.join();
    expect(readdirSync(directory)).toEqual([`${process.pid}.lock`]);
    expect(users.others()).toBe(false);
    const ended = spawnSync(process.execPath, ["-e", ""]).pid;
    writeFileSync(join(directory, `${ended}.lock`), JSON.stringify({ pid: ended, startToken: null }));
    expect(users.others()).toBe(false);
    expect(existsSync(join(directory, `${ended}.lock`))).toBe(false);
    writeFileSync(join(directory, `${process.ppid}.lock`), JSON.stringify({ pid: process.ppid, startToken: null }));
    expect(users.others()).toBe(true);
    users.leave();
    expect(existsSync(join(directory, `${process.pid}.lock`))).toBe(false);
});

/** What a server does with the broker, and at the end of its client. */
const serverProgram = `
const { brokerStatus, cleanupOwnedBrokerChildren } = await import(process.argv[1]);
process.stdin.resume();
process.stdin.once("end", () => cleanupOwnedBrokerChildren());
const status = await brokerStatus({ hostCandidates: ["127.0.0.1"], port: Number(process.argv[2]), autolaunch: true, launchTimeoutMs: 15000, timeoutMs: 1000 });
process.stdout.write(JSON.stringify({ launched: status.launch?.launched, error: status.launch?.error, pid: status.runtime?.pid }) + "\\n");
`;

async function server(port: number) {
    const child = spawn(process.execPath, ["--input-type=module", "-e", serverProgram,
        pathToFileURL(join(process.cwd(), "device-lab-mcp/src/broker.mjs")).href, String(port)],
    { cwd: home, env: { ...process.env, ...deviceLabTestHomeEnvironment(home), CCC_DEVICE_BROKER_PORT: "" }, stdio: ["pipe", "pipe", "inherit"] });
    children.push(child);
    const [line] = await once(child.stdout, "data") as [Buffer];
    return { child, ...JSON.parse(String(line)) as { launched: boolean; error?: string; pid: number } };
}

async function endOf(child: ChildProcess) {
    const ended = once(child, "exit");
    child.stdin!.end();
    await ended;
}

it("ends its broker with the client, but not one that another server uses", async () => {
    mkdirSync(join(home, ".ccc", "devices"), { recursive: true });
    const free = createServer().listen(0, "127.0.0.1");
    await once(free, "listening");
    const { port } = free.address() as AddressInfo;
    await new Promise(done => free.close(done));
    let broker = 0;
    try {
        const first = await server(port);
        broker = first.pid;
        expect(first).toMatchObject({ launched: true });
        const second = await server(port);
        expect(second).toMatchObject({ launched: false, pid: broker });
        await endOf(first.child);
        expect(probeProcessLiveness(broker)).toBe("alive");
        await endOf(second.child);

        process.kill(broker, "SIGTERM");
        await expect.poll(() => probeProcessLiveness(broker), { timeout: 5000 }).toBe("exited");
        const alone = await server(port);
        broker = alone.pid;
        expect(alone).toMatchObject({ launched: true });
        await endOf(alone.child);
        expect(probeProcessLiveness(broker)).toBe("exited");
    } finally {
        if (broker && probeProcessLiveness(broker) === "alive") process.kill(broker, "SIGKILL");
    }
}, 60_000);
