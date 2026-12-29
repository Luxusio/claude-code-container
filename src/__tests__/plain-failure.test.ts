import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { DEEPEST_FOLDER, levelsBelowDrive, tooDeep } from "../container/domain/folder-depth.js";
import { wayOn } from "../session/domain/unusable-container.js";
import { CccError } from "../failure/domain/index.js";
import { keepFailure, plainReason } from "../failure/adapters/plain-failure.js";

it("names the step and the first cause once", () => {
    const cause = new Error("the disk is gone");
    expect(plainReason(new Error("Setup failed: the disk is gone", { cause }))).toBe("Setup failed: the disk is gone");
    expect(plainReason(new Error("Setup failed.", { cause: new Error("step two", { cause }) }))).toBe("Setup failed: the disk is gone");
    expect(plainReason(new AggregateError([new AggregateError([cause, new Error("later")]), new Error("last")]))).toBe("the disk is gone");
    expect(plainReason(new Error("one\n\n two\nthree\nfour"))).toBe("one two three");
    expect(plainReason(new Error("Setup failed", { cause: undefined }))).toBe("Setup failed");
    const round = new Error("round"); round.cause = round;
    expect(plainReason(round)).toBe("round");
});

it("cuts what a program said, and nothing of what CCC tells the user to do", () => {
    expect(plainReason(new Error("x".repeat(500)))).toHaveLength(400);
    const advice = wayOn("project-bind-unverified", "docker", "ccc-app-a1b2c3d4e5f6")!;
    expect(plainReason(new Error("Container setup failed", { cause: new CccError("container", advice) }))).toContain(advice);
    expect(plainReason(new CccError("container", "one\ntwo\nthree\nfour"))).toBe("one two three four");
});

it("keeps everything about failures in one file, and says when it cannot", () => {
    const folder = mkdtempSync(join(tmpdir(), "ccc-failures-"));
    try {
        const file = join(folder, "failures.log"), second = new Error("second");
        expect(keepFailure(file, "ccc claude", new AggregateError([new Error("first"), second]))).toBe(true);
        expect(keepFailure(file, "prepare /w", second)).toBe(true);
        expect(readFileSync(file, "utf8")).toMatch(/ ccc claude\n[^]*first[^]*second[^]* prepare \/w\n[^]*plain-failure\.test/);
        expect(keepFailure(join(folder, "none", "failures.log"), "ccc", second)).toBe(false);
    } finally { rmSync(folder, { recursive: true, force: true }); }
});

it("keeps no login of an address in that file", () => {
    const folder = mkdtempSync(join(tmpdir(), "ccc-failures-"));
    try {
        const file = join(folder, "failures.log");
        keepFailure(file, "ccc", new Error('parse "http://ann:sec%ret@proxy.invalid:3128": invalid URL escape', { cause: new Error("ssh://git@host.invalid/a and https://host.invalid/a@b") }));
        const said = readFileSync(file, "utf8");
        expect(said).toContain('parse "http://proxy.invalid:3128": invalid');
        expect(said).toContain("ssh://git@host.invalid/a and https://host.invalid/a@b");
    } finally { rmSync(folder, { recursive: true, force: true }); }
});

it("counts the levels below a Windows drive and refuses one more than Docker Desktop manages", () => {
    const at = (levels: number) => "C:\\" + Array.from({ length: levels }, (_, i) => "d" + i).join("\\");
    expect([levelsBelowDrive("C:\\"), levelsBelowDrive("c:/a/b/"), levelsBelowDrive("/a/b"), levelsBelowDrive("\\\\wsl$\\Ubuntu\\a")]).toEqual([0, 2, undefined, undefined]);
    expect(tooDeep(at(DEEPEST_FOLDER))).toBeUndefined();
    expect(tooDeep("/" + "a/".repeat(40))).toBeUndefined();
    expect(tooDeep(at(17))).toMatchObject({ code: "folder-deep", message: expect.stringMatching(/17 levels[^]*Move the project to a shorter path, or work on this computer/) });
    expect(tooDeep(at(17), true)?.message).toContain("Set CCC_HOME");
});
