import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workspaceMark } from "../../workspace/adapters/workspace-command.js";
import type { MultiRemovalRequest } from "../../workspace/ports/multi-removal.js";
const interception = vi.hoisted(() => ({ calls: [] as MultiRemovalRequest[], refuseFinalScan: false, beforeRegistration: undefined as (() => void) | undefined, refuseDeletionOf: undefined as string | undefined }));
vi.mock("../../workspace/application/multi-removal.js", async () => {
    const actual = await vi.importActual<typeof import("../../workspace/application/multi-removal.js")>("../../workspace/application/multi-removal.js");
    const wrapped: typeof actual.createMultiWorkspaceRemoval = ports => {
        const operation = actual.createMultiWorkspaceRemoval({ ...ports, captureRegistration(...args) { interception.beforeRegistration?.(); interception.beforeRegistration = undefined; return ports.captureRegistration(...args); }, quarantineCopiedEntry(...args) { if (args[1] === interception.refuseDeletionOf) throw new Error("in use"); ports.quarantineCopiedEntry(...args); }, remainingNames(request) {
            if (interception.refuseFinalScan && !existsSync(join(request.destinationPath, "alpha"))) {
                const foreign = join(request.destinationPath, "stray"); init(foreign);
            }
            return ports.remainingNames(request);
        } });
        return (request, identity) => { interception.calls.push(request); return operation(request, identity); };
    };
    return { ...actual, createMultiWorkspaceRemoval: wrapped };
});
import { assertRemovableWorkspace } from "../../workspace/application/cli-removal.js";
import { assertWorkspaceBranch, assertWorkspaceReady, createWorkspace, getWorkspacePath, removeWorkspace } from "../../worktree.js";
function git(repository: string, ...args: string[]): string {
    const result = spawnSync("git", args, { cwd: repository, encoding: "utf8", timeout: 120000, windowsHide: true });
    expect(result.error).toBeUndefined(); expect(result.status, result.stderr).toBe(0); return result.stdout.trim();
}
function init(repository: string): void {
    mkdirSync(repository); git(repository, "init"); git(repository, "config", "user.name", "Removal fixture"); git(repository, "config", "user.email", "test@example.invalid"); git(repository, "config", "commit.gpgsign", "false");
    writeFileSync(join(repository, "tracked.txt"), "original\n"); git(repository, "add", "tracked.txt"); git(repository, "commit", "-m", "initial");
}
describe("multi removal facade retains native ownership", () => {
    let root: string, source: string;
    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), "ccc-multi-removal-")); const home = join(root, "home"); mkdirSync(home);
        vi.stubEnv("HOME", home); vi.stubEnv("USERPROFILE", home); vi.stubEnv("GIT_CONFIG_GLOBAL", join(home, "gitconfig")); vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
        source = join(root, "source"); mkdirSync(source); init(join(source, "alpha")); init(join(source, "beta")); writeFileSync(join(source, "plain.txt"), "plain\n");
        interception.calls.length = 0; interception.refuseFinalScan = false; interception.beforeRegistration = undefined; interception.refuseDeletionOf = undefined;
    });
    afterEach(() => { interception.refuseFinalScan = false; rmSync(root, { recursive: true, force: true }); vi.unstubAllEnvs(); });
    it("composes actual native removal with original options and preserves source files/config/refs", () => {
        const branch = "remove-success"; createWorkspace(source, branch); const destination = getWorkspacePath(source, branch); const options = { force: false };
        const before = ["alpha", "beta"].map(name => ({ head: git(join(source, name), "rev-parse", "HEAD"), refs: git(join(source, name), "show-ref"), config: readFileSync(join(source, name, ".git", "config"), "utf8") }));
        const result = removeWorkspace(source, branch, options);
        expect(interception.calls).toEqual([{ repositoryPath: source, destinationPath: destination, branch, options }]); expect(interception.calls[0].options).toBe(options);
        expect(result).toEqual({ removed: ["alpha", "beta", "plain.txt"], errors: [] }); expect(existsSync(destination)).toBe(false);
        for (const [index, name] of ["alpha", "beta"].entries()) {
            expect(git(join(source, name), "rev-parse", "HEAD")).toBe(before[index].head); expect(git(join(source, name), "show-ref")).toBe(before[index].refs);
            expect(readFileSync(join(source, name, ".git", "config"), "utf8")).toBe(before[index].config); expect(readFileSync(join(source, name, "tracked.txt"), "utf8")).toBe("original\n");
            expect(git(join(source, name), "worktree", "list", "--porcelain")).not.toContain(destination);
        }
        expect(readFileSync(join(source, "plain.txt"), "utf8")).toBe("plain\n"); result.removed.push("mutable"); result.errors = ["mutable"];
    });
    it("refuses a foreign replacement before entering application even with force", () => {
        const branch = "foreign"; createWorkspace(source, branch); const destination = getWorkspacePath(source, branch);
        git(join(source, "alpha"), "worktree", "remove", join(destination, "alpha")); init(join(destination, "alpha"));
        expect(() => removeWorkspace(source, branch, { force: true })).toThrow(/not owned by its source repository/);
        expect(interception.calls).toEqual([]); expect(readFileSync(join(destination, "alpha", "tracked.txt"), "utf8")).toBe("original\n"); expect(existsSync(join(destination, "beta"))).toBe(true);
    });
    it("keeps dirty registered worktrees until force is explicitly true", () => {
        const branch = "dirty"; createWorkspace(source, branch); const destination = getWorkspacePath(source, branch); writeFileSync(join(destination, "alpha", "tracked.txt"), "dirty\n");
        const refused = removeWorkspace(source, branch); expect(refused).toEqual({ removed: [], errors: ["alpha: contains modified or untracked files, use --force to delete it"] });
        for (const name of ["alpha", "beta", "plain.txt"]) expect(existsSync(join(destination, name))).toBe(true);
        expect(readFileSync(join(destination, "alpha", "tracked.txt"), "utf8")).toBe("dirty\n");
        expect(() => assertWorkspaceReady(destination, spawnSync, source)).not.toThrow();
        expect(removeWorkspace(source, branch, { force: true }).errors).toEqual([]); expect(existsSync(destination)).toBe(false);
    });
    it("removes nothing while a file was added at the top of the workspace", () => {
        const branch = "notes"; createWorkspace(source, branch); const destination = getWorkspacePath(source, branch); writeFileSync(join(destination, "notes.md"), "mine\n");
        const refused = removeWorkspace(source, branch); expect(refused.removed).toEqual([]); expect(refused.errors).toEqual([expect.stringMatching(/^notes\.md: is not in /)]);
        expect(existsSync(join(destination, "alpha"))).toBe(true);
        expect(removeWorkspace(source, branch, { force: true }).errors).toEqual([]); expect(existsSync(destination)).toBe(false);
    });
    it.each([false, true])("removes nothing while one worktree is locked, with force %s", force => {
        const branch = "locked"; createWorkspace(source, branch); const destination = getWorkspacePath(source, branch);
        git(join(source, "beta"), "worktree", "lock", join(destination, "beta"));
        const refused = removeWorkspace(source, branch, { force }); expect(refused.removed).toEqual([]); expect(refused.errors).toEqual([expect.stringMatching(/^beta: worktree is locked/)]);
        expect(existsSync(join(destination, "alpha"))).toBe(true);
        git(join(source, "beta"), "worktree", "unlock", join(destination, "beta")); expect(removeWorkspace(source, branch).errors).toEqual([]);
    });
    it("removes nothing without force while one repository has a submodule, as Git would refuse it", () => {
        const beta = join(source, "beta");
        const branch = "submodule"; createWorkspace(source, branch); const destination = getWorkspacePath(source, branch);
        init(join(destination, "beta", "module")); git(join(destination, "beta"), "update-index", "--add", "--cacheinfo", `160000,${git(join(destination, "beta", "module"), "rev-parse", "HEAD")},module`); git(join(destination, "beta"), "commit", "-m", "module");
        expect(spawnSync("git", ["worktree", "remove", join(destination, "beta")], { cwd: beta, encoding: "utf8" }).stderr).toContain("submodules");
        expect(removeWorkspace(source, branch)).toEqual({ removed: [], errors: ["beta: contains submodules, use --force to delete it"] });
        expect(removeWorkspace(source, branch, { force: true })).toEqual({ removed: [], errors: [expect.stringMatching(/^beta[\\/]module: .*nowhere else/)] });
        const elsewhere = join(source, "beta-module.git"); git(source, "clone", "-q", "--bare", join(destination, "beta", "module"), elsewhere);
        git(join(destination, "beta", "module"), "remote", "add", "origin", elsewhere); git(join(destination, "beta", "module"), "fetch", "-q", "origin");
        expect(removeWorkspace(source, branch, { force: true }).errors).toEqual([]); expect(existsSync(destination)).toBe(false);
    });
    it.each([
        ["one repository was removed", (destination: string) => git(join(source, "alpha"), "worktree", "remove", join(destination, "alpha"))],
    ])("finishes a removal after %s, and says what is missing when it is opened", (_title, start) => {
        const branch = "halfway"; createWorkspace(source, branch); const destination = getWorkspacePath(source, branch); start(destination);
        writeFileSync(join(destination, "notes.md"), "mine\n");
        expect(() => assertWorkspaceReady(destination, spawnSync, source)).toThrow(/^Workspace repository 'alpha' is missing: [^]*worktree add [^]*ccc rm "?@<branch>/);
        expect(() => assertRemovableWorkspace(destination, branch, source, (path, name, from, options) => { assertWorkspaceBranch(path, name, spawnSync, from, options); return undefined; })).not.toThrow();
        expect(removeWorkspace(source, branch).errors).toEqual([expect.stringMatching(/^notes\.md: /)]);
        expect(removeWorkspace(source, branch, { force: true }).errors).toEqual([]); expect(existsSync(destination)).toBe(false);
    });
    it("names a way to delete the rest that works after the folder of a repository was emptied", () => {
        createWorkspace(source, "emptied"); const folder = getWorkspacePath(source, "emptied"), alpha = join(folder, "alpha");
        rmSync(alpha, { recursive: true }); mkdirSync(alpha);
        expect(() => removeWorkspace(source, "emptied")).toThrow(/delete the folder/);
        const said = () => { try { assertWorkspaceReady(folder, spawnSync, source); return ""; } catch (error) { return (error as Error).message; } };
        expect(said()).toContain(`To delete the rest of the workspace, first delete what is empty (${JSON.stringify(alpha)}), then run: ccc rm ${workspaceMark("<branch>")}`);
        rmSync(alpha, { recursive: true });
        expect(said()).toContain(`To delete the rest of the workspace: ccc rm ${workspaceMark("<branch>")}`);
        expect(removeWorkspace(source, "emptied").errors).toEqual([]); expect(existsSync(folder)).toBe(false);
    });
    it.each([
        ["a plain folder", (folder: string) => mkdirSync(folder), /contains no worktree of [^]*delete its content yourself/],
        ["a repository of its own", (folder: string) => init(folder), /is a Git repository of its own/],
        ["the rest of a workspace without its repositories", (folder: string) => { createWorkspace(source, "mine"); for (const name of ["alpha", "beta"]) git(join(source, name), "worktree", "remove", join(folder, name)); }, /contains no worktree of/],
        ["a folder in the place of a workspace that was deleted by hand and that Git still lists", (folder: string) => { createWorkspace(source, "mine"); rmSync(folder, { recursive: true }); mkdirSync(folder); }, /contains no worktree of/],
    ])("never removes %s that only has the name of a workspace, also not with force", (_title, make, reason) => {
        const folder = getWorkspacePath(source, "mine"); make(folder); writeFileSync(join(folder, "draft.md"), "only here\n");
        for (const force of [false, true]) expect(() => removeWorkspace(source, "mine", { force })).toThrow(reason);
        expect(readFileSync(join(folder, "draft.md"), "utf8")).toBe("only here\n");
    });
    it("removes an empty folder that is left of a workspace, so that its container goes too", () => {
        createWorkspace(source, "empty"); const folder = getWorkspacePath(source, "empty");
        for (const name of ["alpha", "beta"]) git(join(source, name), "worktree", "remove", join(folder, name));
        expect(() => assertWorkspaceReady(folder, spawnSync, source)).toThrow(/no worktree left[^]*delete its content yourself/);
        rmSync(join(folder, "plain.txt"));
        expect(removeWorkspace(source, "empty").errors).toEqual([]); expect(existsSync(folder)).toBe(false);
    });
    it.each(["plain.txt", "made-in-container"])("keeps the repositories while %s cannot be deleted, and finishes later", (name) => {
        createWorkspace(source, "locked"); const folder = getWorkspacePath(source, "locked"); if (name !== "plain.txt") writeFileSync(join(folder, name), "x");
        interception.refuseDeletionOf = join(folder, name);
        expect(removeWorkspace(source, "locked", { force: true }).errors).toEqual([expect.stringContaining(name + ": ")]);
        expect(existsSync(join(folder, "alpha", "tracked.txt"))).toBe(true);
        interception.refuseDeletionOf = undefined;
        expect(removeWorkspace(source, "locked", { force: true })).toMatchObject({ errors: [] }); expect(existsSync(folder)).toBe(false);
    });
    it("never removes a workspace around which somebody made a repository", () => {
        createWorkspace(source, "mine"); const folder = getWorkspacePath(source, "mine"); git(folder, "init");
        expect(() => removeWorkspace(source, "mine", { force: true })).toThrow(/a Git repository was made in/);
        expect(existsSync(join(folder, "alpha", "tracked.txt"))).toBe(true);
    });
    it("keeps every repository while one has only ignored files, until force", () => {
        const branch = "ignored"; writeFileSync(join(source, "beta", ".gitignore"), ".env\n"); git(join(source, "beta"), "add", ".gitignore"); git(join(source, "beta"), "commit", "-m", "ignore");
        createWorkspace(source, branch); const destination = getWorkspacePath(source, branch); const env = join(destination, "beta", ".env"); writeFileSync(env, "secret\n");
        expect(removeWorkspace(source, branch)).toEqual({ removed: [], errors: ["beta: worktree contains ignored files, use --force to delete it"] });
        expect(readFileSync(env, "utf8")).toBe("secret\n"); expect(existsSync(join(destination, "alpha", "tracked.txt"))).toBe(true);
        expect(removeWorkspace(source, branch, { force: true })).toEqual({ removed: ["alpha", "beta", "plain.txt"], errors: [] }); expect(existsSync(destination)).toBe(false);
    });
    it("keeps ignored files that appear after the first check", () => {
        const branch = "late-ignored"; writeFileSync(join(source, "alpha", ".gitignore"), ".env\n"); git(join(source, "alpha"), "add", ".gitignore"); git(join(source, "alpha"), "commit", "-m", "ignore");
        createWorkspace(source, branch); const env = join(getWorkspacePath(source, branch), "alpha", ".env"); interception.beforeRegistration = () => writeFileSync(env, "secret\n");
        expect(removeWorkspace(source, branch).errors).toEqual(["alpha: worktree contains ignored files, use --force to delete it"]); expect(readFileSync(env, "utf8")).toBe("secret\n");
    });
    it("force removes a complete dirty workspace through native registered removal", () => {
        const branch = "dirty-force"; createWorkspace(source, branch); const destination = getWorkspacePath(source, branch); writeFileSync(join(destination, "alpha", "tracked.txt"), "dirty\n");
        expect(removeWorkspace(source, branch, { force: true })).toEqual({ removed: ["alpha", "beta", "plain.txt"], errors: [] }); expect(existsSync(destination)).toBe(false);
        expect(readFileSync(join(source, "alpha", "tracked.txt"), "utf8")).toBe("original\n");
        expect(git(join(source, "alpha"), "worktree", "list", "--porcelain")).not.toContain(destination);
    });
    it("uses a fresh native final scan to preserve a Git repository appearing after child removals", () => {
        const branch = "late-repository"; createWorkspace(source, branch); const destination = getWorkspacePath(source, branch); interception.refuseFinalScan = true;
        expect(removeWorkspace(source, branch, { force: true })).toEqual({ removed: ["alpha", "beta", "plain.txt"], errors: ["Workspace ownership changed before deletion (stray)."] });
        expect(interception.calls).toHaveLength(1); expect(readFileSync(join(destination, "stray", "tracked.txt"), "utf8")).toBe("original\n"); expect(existsSync(join(destination, "stray", ".git"))).toBe(true);
    });
    it("keeps unified dispatch outside multi application", () => {
        const unified = join(root, "unified"); init(unified); const branch = "unified-remove"; createWorkspace(unified, branch);
        expect(removeWorkspace(unified, branch).errors).toEqual([]); expect(interception.calls).toEqual([]); expect(existsSync(getWorkspacePath(unified, branch))).toBe(false);
    });
});
