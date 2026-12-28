import { spawn } from "node:child_process";
import { once } from "node:events";
import { describe, expect, it } from "vitest";
import { compareProcessRecords, livenessOfSignal, parseFixedPsFacts, parseLinuxProcessStat, recordedProcessEnded, relateProcessStart, relateStartTokens } from "@ccc/device-lab/providers/domain/process-identity.mjs";
import { isBrokerServeCommand } from "@ccc/device-lab/providers/domain/broker-command.mjs";
import { probeDeviceRuntimeProcessLiveness, readDeviceRuntimeProcessIdentity } from "@ccc/device-lab/device-lab-process-identity.js";
import { probeProcessLiveness, readProcessIdentity } from "@ccc/device-lab/providers/state/process-identity.mjs";

const record = (startToken: string, commandHash = "a", stable?: string) => ({ pid: 7, startToken, commandHash, ...(stable ? { stable } : {}) });

describe("whether a living process is the recorded one", () => {
    it.each([
        ["linux:10", "linux:10", "same"], ["linux:10", "linux:11", "different"],
        // Windows lists the start to the microsecond and tells it to a tenth of that.
        ["windows:2026-01-01T00:00:00.1234567Z", "windows:2026-01-01T00:00:00.1234560Z", "same"],
        ["windows:2026-01-01T00:00:00.1234567Z", "windows:2026-01-01T00:00:00.123456Z", "same"],
        ["windows:2026-01-01T00:00:00.1234567Z", "windows:2026-01-01T00:00:00.1234577Z", "different"],
        ["utc:Mon Dec 28 01:00:05 2026", "utc:Mon Dec 28 02:00:05 2026", "different"],
        // The same moment in another time zone and in another language.
        ["ps:Mon Dec 28 10:00:05 2026", "utc:Mon Dec 28 01:00:05 2026", "unknown"],
        ["ps:월 12/28 10:00:05 2026", "ps:Mon Dec 28 01:00:05 2026", "unknown"],
        // No time zone and no language changes the seconds.
        ["ps:월 12/28 10:00:05 2026", "utc:Mon Dec 28 01:00:06 2026", "different"],
        ["linux:10", "utc:Mon Dec 28 01:00:05 2026", "unknown"], ["", "linux:1", "unknown"],
    ])("%s and %s: %s", (left, right, relation) => {
        expect(relateStartTokens(left, right)).toBe(relation);
        expect(relateStartTokens(right, left)).toBe(relation);
    });

    it("takes only another start for another process", () => {
        expect(compareProcessRecords(record("linux:1"), record("linux:1"))).toBe("match");
        expect(compareProcessRecords(record("linux:1"), record("linux:2"))).toBe("mismatch");
        expect(compareProcessRecords(record("ps:Mon Dec 28 10:00:05 2026"), record("utc:Mon Dec 28 01:00:05 2026"))).toBe("unavailable");
        expect(compareProcessRecords(record("ps:x", "b", "f"), record("utc:y", "a", "f"))).toBe("match");
        // An elevated program of the same start may be the recorded one.
        expect(compareProcessRecords(record("windows:2026-01-01T00:00:00.1234567Z"), record("windows:2026-01-01T00:00:00.123456Z", "unreadable"))).toBe("unavailable");
        for (const broken of [null, [], {}, { pid: 7 }]) expect(compareProcessRecords(broken, record("linux:1"))).toBe("unavailable");
    });

    it("knows a process that runs another program now for not ended", () => {
        const now = record("linux:1", "b"), later = record("linux:2", "b");
        expect(compareProcessRecords(record("linux:1"), now)).toBe("mismatch");
        expect(relateProcessStart(record("linux:1"), now)).toBe("same");
        expect(recordedProcessEnded(record("linux:1"), { status: "mismatch", current: now })).toBe(false);
        expect(recordedProcessEnded(record("linux:1"), { status: "mismatch", current: later })).toBe(true);
        expect(recordedProcessEnded(record("linux:1"), { status: "exited", current: null })).toBe(true);
        expect(recordedProcessEnded(record("linux:1"), { status: "unavailable", current: null })).toBe(false);
    });

    it("reads both facts of macOS out of one line", () => {
        const facts = parseFixedPsFacts(" Mon Dec  8 01:00:05 2026    /usr/bin/node a  b\n", text => `<${text}>`);
        expect(facts).toEqual({ startToken: "utc:Mon Dec  8 01:00:05 2026", commandHash: "</usr/bin/node a  b>", stable: "<Mon Dec  8 01:00:05 2026    /usr/bin/node a  b>" });
        for (const output of ["", undefined, "Mon Dec  8 01:00:05 2026", "node"]) expect(parseFixedPsFacts(output, text => text)).toBeNull();
    });

    it("finds the state behind a name with brackets", () => {
        const stat = (state: string, threads: number) => `7 (a) b) ${state} ${"0 ".repeat(16)}${threads} 0 99 0`;
        expect(parseLinuxProcessStat(stat("S", 1), 7)).toEqual({ startToken: "linux:99", ended: false });
        expect(parseLinuxProcessStat(stat("Z", 1), 7)?.ended).toBe(true);
        expect(parseLinuxProcessStat(stat("Z", 2), 7)?.ended).toBe(false);
        expect(parseLinuxProcessStat(stat("S", 1), 8)).toBeNull();
    });

    it("takes no permission for a living process and an unknown error for neither", () => {
        expect([undefined, "EPERM", "ESRCH", "EIO"].map(livenessOfSignal)).toEqual(["alive", "alive", "exited", "unknown"]);
    });

    it.skipIf(process.platform !== "linux")("says that a child ended before anybody collected it", async () => {
        const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
        await once(child, "spawn");
        const pid = child.pid!;
        expect(readDeviceRuntimeProcessIdentity(pid)).toEqual(readProcessIdentity(pid));
        expect([probeDeviceRuntimeProcessLiveness(pid), probeProcessLiveness(pid)]).toEqual(["alive", "alive"]);
        const closed = once(child, "exit");
        process.kill(pid, "SIGKILL");
        // This thread does not go back to its events, so the child stays uncollected.
        const end = Date.now() + 10_000;
        while (probeDeviceRuntimeProcessLiveness(pid) !== "exited" && Date.now() < end);
        expect(child.signalCode).toBeNull();
        expect([probeDeviceRuntimeProcessLiveness(pid), probeProcessLiveness(pid)]).toEqual(["exited", "exited"]);
        await closed;
    });
});

describe("whether a process on the port is this broker", () => {
    const cli = "/Users/a b/ccc/dist/index.js", serve = ["devices", "broker", "serve", "--host", "127.0.0.1", "--port", "17373"];
    it("compares the arguments one by one where the system tells them", () => {
        const words = ["/opt/x y/node", cli, ...serve], observed = { commandLine: words.join(" "), arguments: words };
        expect(isBrokerServeCommand(observed, 17373, cli)).toBe(true);
        expect(isBrokerServeCommand(observed, 17374, cli)).toBe(false);
        expect(isBrokerServeCommand({ ...observed, arguments: ["/opt/x y/node", "-e", observed.commandLine] }, 17373, cli)).toBe(false);
    });
    it("compares the whole line where the words are only joined", () => {
        const line = `/opt/x y/node-24 ${cli} ${serve.join(" ")}`;
        expect(isBrokerServeCommand({ commandLine: line }, 17373, cli)).toBe(true);
        expect(isBrokerServeCommand({ commandLine: line }, 17373, "/b/ccc/dist/index.js")).toBe(false);
        expect(isBrokerServeCommand({ commandLine: line.replace("node-24", "python") }, 17373, cli)).toBe(false);
    });
    it.each(["node", "nodejs", "node-24", "node24.exe", "/usr/bin/node-v24.15"])("knows %s", node => {
        expect(isBrokerServeCommand({ commandLine: `"${node}" "${cli}" ${serve.join(" ")}` }, 17373, cli)).toBe(true);
    });
    it("takes the program that runs itself, whatever its name", () => {
        const line = `"C:\\\\Tools\\\\CCC.exe" "C:\\\\ccc\\\\index.js" ${serve.join(" ")}`;
        expect(isBrokerServeCommand({ commandLine: line }, 17373, "C:\\\\ccc\\\\index.js")).toBe(false);
        expect(isBrokerServeCommand({ commandLine: line }, 17373, "C:\\\\ccc\\\\index.js", "C:\\\\Tools\\\\CCC.exe")).toBe(true);
    });
});
