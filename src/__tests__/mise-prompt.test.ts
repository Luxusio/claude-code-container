import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync} from "fs";
import {tmpdir} from "os";
import {dirname, join} from "path";

const state = vi.hoisted(() => ({dataDir: ""}));
vi.mock("../utils.js", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../utils.js")>();
    return {...actual, get DATA_DIR() {return state.dataDir;}, prompt: vi.fn()};
});
vi.mock("child_process", async (importOriginal) => ({
    ...await importOriginal<typeof import("child_process")>(),
    spawnSync: vi.fn(() => ({status: 0})),
}));
vi.mock("../scanner.js", async (importOriginal) => ({
    ...await importOriginal<typeof import("../scanner.js")>(),
    scanVersionFiles: vi.fn(),
}));

import {ensureMiseConfig} from "../index.js";
import {getProjectId, prompt} from "../utils.js";
import {scanVersionFiles} from "../scanner.js";
import {spawnSync} from "child_process";

describe("mise creation prompt preference", () => {
    let root: string;
    let project: string;
    const marker = (path: string) => join(state.dataDir, "mise-prompt-skipped", getProjectId(path));

    beforeEach(() => {
        vi.clearAllMocks();
        root = mkdtempSync(join(tmpdir(), "ccc-mise-prompt-"));
        state.dataDir = join(root, "ccc-data");
        project = join(root, "project");
        mkdirSync(project);
        vi.mocked(prompt).mockResolvedValue("n");
        vi.mocked(scanVersionFiles).mockReturnValue(new Map([["package.json", "{}"]]));
        vi.spyOn(console, "log").mockImplementation(() => {});
        vi.spyOn(console, "error").mockImplementation(() => {});
        vi.stubGlobal("process", Object.create(process, { stdin: { value: { isTTY: true } } }));
        vi.spyOn(console, "warn").mockImplementation(() => {});
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        rmSync(root, {recursive: true, force: true});
    });

    it.each(["n", "no"])("remembers %s across launches and skips scanning", async (answer) => {
        vi.mocked(prompt).mockResolvedValue(answer);
        await ensureMiseConfig(project);
        expect(existsSync(marker(project))).toBe(true);
        expect(readdirSync(project)).toEqual([]);
        await ensureMiseConfig(join(project, "."));
        expect(prompt).toHaveBeenCalledTimes(1);
        expect(scanVersionFiles).toHaveBeenCalledTimes(1);
        expect(spawnSync).not.toHaveBeenCalled();
        rmSync(marker(project));
        await ensureMiseConfig(project);
        expect(prompt).toHaveBeenCalledTimes(2);
    });

    it("isolates different project paths with the same basename", async () => {
        const other = join(root, "other", "project");
        mkdirSync(other, {recursive: true});
        await ensureMiseConfig(project);
        await ensureMiseConfig(other);
        expect(prompt).toHaveBeenCalledTimes(2);
        expect(marker(other)).not.toBe(marker(project));
        expect(existsSync(marker(other))).toBe(true);
    });

    it.each(["mise.toml", ".mise.toml", "mise/config.toml", ".config/mise.toml", ".config/mise/config.toml", ".tool-versions"])("preserves existing %s with or without a decline", async (filename) => {
        mkdirSync(dirname(join(project, filename)), {recursive: true});
        writeFileSync(join(project, filename), "[tools]\n");
        await ensureMiseConfig(project);
        mkdirSync(join(state.dataDir, "mise-prompt-skipped"), {recursive: true});
        writeFileSync(marker(project), "");
        await ensureMiseConfig(project);
        expect(prompt).not.toHaveBeenCalled();
        expect(scanVersionFiles).not.toHaveBeenCalled();
        expect(spawnSync).not.toHaveBeenCalled();
    });

    it.skipIf(process.platform === "win32")("never writes through a link that leads to no file yet", async () => {
        const elsewhere = join(root, "elsewhere");
        symlinkSync(elsewhere, join(project, "mise.toml"));
        await ensureMiseConfig(project);
        expect(prompt).not.toHaveBeenCalled();
        expect(existsSync(elsewhere)).toBe(false);
        // The same while the question is open.
        rmSync(join(project, "mise.toml"));
        vi.mocked(prompt).mockImplementation(async () => { symlinkSync(elsewhere, join(project, "mise.toml")); return "y"; });
        await ensureMiseConfig(project);
        expect(prompt).toHaveBeenCalledTimes(1);
        expect(existsSync(elsewhere)).toBe(false);
    });

    it("does not offer or save a preference without version files", async () => {
        vi.mocked(scanVersionFiles).mockReturnValue(new Map());
        await ensureMiseConfig(project);
        expect(prompt).not.toHaveBeenCalled();
        expect(existsSync(marker(project))).toBe(false);
    });

    it.each(["", "y", "yes"])("retains generation for acceptance %j", async (answer) => {
        vi.mocked(prompt).mockResolvedValue(answer);
        await ensureMiseConfig(project);
        expect(spawnSync).not.toHaveBeenCalled();
        expect(readFileSync(join(project, "mise.toml"), "utf-8")).toMatch(/^\[tools\]\nnode = "24" # .*change it.*\n$/);
        expect(vi.mocked(console.error).mock.calls.flat().join("\n")).toContain("No version found for node");
        expect(existsSync(marker(project))).toBe(false);
        expect(prompt).toHaveBeenCalledWith(expect.stringContaining("[Y/n]"), true);
    });

    it.each([{isTTY: false}, {}])("leaves input that is meant for the command alone", async (stdin) => {
        vi.stubGlobal("process", Object.create(process, {stdin: {value: stdin}}));
        await ensureMiseConfig(project);
        expect(prompt).not.toHaveBeenCalled();
        expect(readdirSync(project)).toEqual([]);
        expect(existsSync(marker(project))).toBe(false);
    });

    it("takes the end of the input for no answer", async () => {
        vi.mocked(prompt).mockResolvedValue(undefined);
        await ensureMiseConfig(project);
        expect(readdirSync(project)).toEqual([]);
        expect(existsSync(marker(project))).toBe(false);
    });

    it("does not remember unrelated responses", async () => {
        vi.mocked(prompt).mockResolvedValue("later");
        await ensureMiseConfig(project);
        await ensureMiseConfig(project);
        expect(prompt).toHaveBeenCalledTimes(2);
        expect(existsSync(marker(project))).toBe(false);
        expect(spawnSync).not.toHaveBeenCalled();
    });

    it("warns and continues if the preference cannot be saved", async () => {
        mkdirSync(state.dataDir);
        writeFileSync(join(state.dataDir, "mise-prompt-skipped"), "not a directory");
        await expect(ensureMiseConfig(project)).resolves.toBeUndefined();
        expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("Could not save"));
        expect(spawnSync).not.toHaveBeenCalled();
        await ensureMiseConfig(project);
        expect(prompt).toHaveBeenCalledTimes(2);
    });

    it("writes the versions of a fresh scan after confirmation without starting a program", async () => {
        vi.mocked(prompt).mockResolvedValue("yes");
        vi.mocked(scanVersionFiles)
            .mockReturnValueOnce(new Map([[".python-version", "3.11"]]))
            .mockReturnValueOnce(new Map([[".node-version", "20.11.0"], [".npmrc", "_authToken=secret"]]));
        await ensureMiseConfig(project);
        expect(scanVersionFiles).toHaveBeenCalledTimes(2);
        expect(scanVersionFiles).toHaveBeenNthCalledWith(1, project);
        expect(scanVersionFiles).toHaveBeenNthCalledWith(2, project);
        expect(prompt).toHaveBeenCalledExactlyOnceWith("Create mise.toml? (auto-detect tools) [Y/n]: ", true);
        expect(spawnSync).not.toHaveBeenCalled();
        expect(readFileSync(join(project, "mise.toml"), "utf-8")).toBe('[tools]\nnode = "20.11.0"\n');
        expect(vi.mocked(console.error).mock.calls.flat().join("\n")).not.toContain("secret");
        // The output of the command that follows stays clean.
        expect(console.log).not.toHaveBeenCalled();
    });

    it("writes the existing default when no tool is found", async () => {
        vi.mocked(prompt).mockResolvedValue("y");
        vi.mocked(scanVersionFiles).mockReturnValue(new Map([["Makefile", "all:"]]));
        await expect(ensureMiseConfig(project)).resolves.toBeUndefined();
        expect(readFileSync(join(project, "mise.toml"), "utf-8")).toBe(
            '[tools]\n# No tools detected - add your tools here\n# node = "24"\n',
        );
        expect(spawnSync).not.toHaveBeenCalled();
        expect(existsSync(marker(project))).toBe(false);
    });
});
