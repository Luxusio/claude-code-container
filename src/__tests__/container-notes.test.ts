import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { tellOnce } from "../container/adapters/container-notes.js";
import { olderContainerNote } from "../container/domain/container-fitness.js";
import { runDir } from "../home-layout.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

let home: string;
const told = () => vi.mocked(console.error).mock.calls.map(([line]) => String(line));
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME", home); vi.stubEnv("USERPROFILE", home); vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); rmSync(home, { recursive: true, force: true }); });

it("tells what an older container does without, and what a new one costs, only if there is something", () => {
    const same = { madeBy: "2.0.0", version: "2.0.0", sharedTools: false, cutOff: false, withoutDocker: false, otherKvmGroup: false, without: [] };
    expect(olderContainerNote(same)).toBeUndefined();
    expect(olderContainerNote({ ...same, madeBy: "1.0.0" })).toMatch(/goes on as it is\. It has the system and browser of CCC 1\.0\.0\. For a new one: ccc rm, then ccc\. .*is lost then\.$/);
    expect(olderContainerNote({ ...same, sharedTools: true })).toMatch(/shares the sign-ins[^]*Gemini, Antigravity and OpenCode[^]*sign in to them once[^]*ccc rm, then ccc/);
    expect(olderContainerNote({ ...same, otherKvmGroup: true })).toContain("It may not start virtual machines");
    expect(olderContainerNote({ ...same, madeBy: undefined, withoutDocker: true, without: ["/home/me/.ssh"] }))
        .toContain("an earlier CCC; it was made without Docker access; it was made without /home/me/.ssh.");
});

it("tells it once for each container, and again only when something else is to be told", () => {
    tellOnce("a", "1", "old"); tellOnce("a", "1", "old"); tellOnce("b", "1", "old");
    expect(told()).toEqual(["[ccc] old", "[ccc] old"]);
    tellOnce("a", "2", "old"); tellOnce("a", "2", "older");
    expect(told().slice(2)).toEqual(["[ccc] old", "[ccc] older"]);
    tellOnce("a", "2", undefined);
    expect(JSON.parse(readFileSync(join(runDir(), "container-notes.json"), "utf8"))).toEqual({ b: "1 old" });
});

it("starts all the same when it cannot remember", () => {
    mkdirSync(runDir(), { recursive: true });
    writeFileSync(join(runDir(), "container-notes.json"), "[1");
    expect(() => tellOnce("a", "1", "old")).not.toThrow();
    rmSync(runDir(), { recursive: true });
    writeFileSync(runDir(), "");
    expect(() => tellOnce("a", "1", "old")).not.toThrow();
    expect(told()).toHaveLength(2);
});
