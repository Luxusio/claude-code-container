import { spawn } from "node:child_process";
import { once } from "node:events";
import { expect, it } from "vitest";
import { sameProcess, startedAt } from "../credentials/adapters/process-start.js";

it("tells a process from a later one that got its number, on every system", async () => {
    const before = Date.now(), child = spawn(process.execPath,["-e","setInterval(() => undefined,1000)"]);
    await once(child,"spawn");
    const pid = child.pid!;
    try {
        expect(Math.abs(startedAt(pid)! - before)).toBeLessThan(5000);
        expect([sameProcess(pid,Date.now()),sameProcess(pid,before - 60_000)]).toEqual([true,false]);
    } finally { child.kill("SIGKILL"); }
    await once(child,"exit");
    expect(sameProcess(pid,Date.now())).toBe(false);
});
