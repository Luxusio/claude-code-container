import { closeSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { basename, join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHostBrokerLogFile } from "../../packages/device-lab/src/device-lab/broker/launch/adapters/log.js";

describe("the logs of brokers", () => {
    let root: string;
    beforeEach(() => { root = mkdtempSync(join(tmpdir(), "ccc-broker-logs-")); });
    afterEach(() => { rmSync(root, { recursive: true, force: true }); });

    it("removes at a start those that are neither new nor written to for a month", () => {
        const logs = join(root, "broker", "logs"), days = (count: number) => (Date.now() - count * 24 * 60 * 60 * 1000) / 1000;
        mkdirSync(logs, { recursive: true });
        const write = (name: string, age: number) => { writeFileSync(join(logs, name), "x"); utimesSync(join(logs, name), days(age), days(age)); return name; };
        const log = (number: number) => `host-broker-${1_700_000_000_000 + number}-${"a".repeat(16)}.log`;
        for (let number = 0; number < 5; number++) write(log(number), 40);
        const longLived = write(log(5), 1), newest = Array.from({ length: 20 }, (_, number) => write(log(100 + number), 40));
        const others = [write("service.err.log", 40), write("mine.log", 40)];
        const made = createHostBrokerLogFile(root);
        closeSync(made.descriptor);
        expect(readdirSync(logs).sort()).toEqual([longLived, ...newest, ...others, basename(made.path)].sort());
    });
});
