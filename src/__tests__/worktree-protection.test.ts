import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { isolateGitFixture } from "./helpers/git-fixture.js";
import { getWorktreeGitMounts } from "../worktree.js";

let root: string;
let restore: () => void;
const workspace = "/project/checkout";
const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();

beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "ccc-worktree-guard-")));
    restore = isolateGitFixture(root);
    mkdirSync(join(root, "repos"));
    git("init", "-q", "repos/source");
    git("-C", "repos/source", "-c", "user.name=Fixture", "-c", "user.email=test@example.org", "commit", "--allow-empty", "-qm", "base");
    for (const topic of ["one", "two"]) {
        git("-C", "repos/source", "worktree", "add", "-q", "-b", topic, "../../" + topic);
    }
});

afterEach(async () => {
    restore();
    // Docker Desktop can release nested bind directories after docker run --rm returns.
    for (let attempt = 0; ; attempt++) {
        try {
            rmSync(root, { recursive: true, force: true });
            break;
        } catch (error) {
            if (attempt >= 5 || !["ENOTEMPTY", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
            await wait(200);
        }
    }
});

it("protects the checkout link, both source aliases and compatibility file while keeping the active index writable", () => {
    const mounts = getWorktreeGitMounts(join(root, "one"), true, workspace);
    const access = (containerPath: string) => mounts.find(mount => mount.containerPath === containerPath);
    for (const path of [workspace + "/.git", "/project/source/.git/worktrees", "/project/repos/source/.git/worktrees",
        ...["gitdir", "commondir", ".ccc-container-gitdir"].map(file => "/project/repos/source/.git/worktrees/one/" + file)]) {
        expect(access(path), path).toMatchObject({ readonly: true, presence: "core" });
    }
    expect(access("/project/repos/source/.git/worktrees/one")).toMatchObject({ hostPath: join(root, "repos/source/.git/worktrees/one") });
    expect(access("/project/repos/source/.git/worktrees/one")?.readonly).not.toBe(true);
    expect(mounts.some(mount => mount.containerPath.endsWith("/two"))).toBe(false);
    expect(git("-C", "repos/source", "worktree", "list", "--porcelain")).not.toContain("prunable");
});

it("refuses an ambiguous checkout destination that also mounts the common Git directory", () => {
    expect(() => getWorktreeGitMounts(join(root, "one"), true, "/project/source"))
        .toThrow("Conflicting Git mount sources");
});

it.skipIf(!process.env.CCC_TEST_WORKTREE_IMAGE)("supports commits while refusing path edits and sibling prune in Docker", () => {
    const local = join(root, "one");
    const mounts = getWorktreeGitMounts(local, true, workspace);
    const files = [join(local, ".git"), ...["one/gitdir", "one/commondir", "one/.ccc-container-gitdir", "two/gitdir"].map(
        file => join(root, "repos/source/.git/worktrees", file))];
    const snapshot = () => files.map(file => readFileSync(file, "utf8"));
    const before = snapshot();
    execFileSync("docker", ["run", "--pull=never", "--network=none", "--rm", "--entrypoint", "sh",
        "-e", "GIT_CONFIG_COUNT=1", "-e", "GIT_CONFIG_KEY_0=safe.directory", "-e", "GIT_CONFIG_VALUE_0=*",
        "-w", workspace, "-v", local + ":" + workspace,
        ...mounts.flatMap(m => ["-v", m.hostPath + ":" + m.containerPath + (m.readonly ? ":ro" : "")]),
        process.env.CCC_TEST_WORKTREE_IMAGE!, "-ec", `
        git status --short
        echo test > change
        git add change
        git -c user.name=Fixture -c user.email=test@example.org commit -qm protected
        for f in .git /project/repos/source/.git/worktrees/one/gitdir /project/repos/source/.git/worktrees/one/commondir /project/repos/source/.git/worktrees/one/.ccc-container-gitdir /project/source/.git/worktrees/one/gitdir /project/source/.git/worktrees/two/gitdir; do
            test -f "$f"
            if (echo changed > "$f") 2>/dev/null; then exit 12; fi
        done
        git worktree prune --expire now 2>/dev/null || true
        git worktree repair 2>/dev/null || true
        git status --short
        `], { timeout: 25000 });
    expect(snapshot()).toEqual(before);
    expect(git("-C", "one", "status", "--porcelain")).toBe("");
    expect(git("-C", "two", "status", "--porcelain")).toBe("");
    expect(git("-C", "repos/source", "log", "-1", "--format=%s", "one")).toBe("protected");
    expect(git("-C", "repos/source", "worktree", "list", "--porcelain")).not.toContain("prunable");
}, 30000);
