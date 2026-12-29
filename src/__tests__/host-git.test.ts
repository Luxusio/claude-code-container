import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { hostGit, requireGit } from "../git/adapters/host-git.js";
import { realProgram } from "./helpers/programs.js";

let home: string, root: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd();
const run = (...args: string[]) => hostGit("git", args, { cwd: root, encoding: "utf-8" });
beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), "ccc-host-git-")));
    root = join(home, "app");
    mkdirSync(root);
    for (const [name, value] of Object.entries({ HOME: home, USERPROFILE: home, GIT_CONFIG_GLOBAL: join(home, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1" })) vi.stubEnv(name, value);
    writeFileSync(join(home, "gitconfig"), "[user]\n\tname = t\n\temail = t@example.org\n[init]\n\tdefaultBranch = main\n");
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "first");
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });

it.skipIf(process.platform === "win32")("gives no change a hook of the settings that could run", () => {
    git("config", "hook.x.command", "touch evil");
    git("config", "hook.x.event", "reference-transaction");
    const bin = join(home, "bin"), log = join(home, "log"), real = realProgram("git");
    mkdirSync(bin);
    // What Git is told about the hook, by the command that it runs.
    writeFileSync(join(bin, "git"), `#!/bin/sh\ncase " $* " in *" branch "*|*" update-ref "*|*" worktree add "*) echo "$("${real}" config hook.x.command) $("${real}" config hook.x.enabled)" >> "${log}";; esac\nexec "${real}" "$@"\n`);
    chmodSync(join(bin, "git"), 0o755);
    vi.stubEnv("PATH", bin + delimiter + process.env.PATH);
    expect(run("branch", "--no-track", "new", "main").status).toBe(0);
    expect(run("update-ref", "refs/heads/other", "main").status).toBe(0);
    expect(run("worktree", "add", "--no-checkout", join(home, "copy"), "new").status).toBe(0);
    expect(readFileSync(log, "utf8").split("\n").filter(Boolean).filter((line) => line.trim() !== "" && !line.endsWith(" false"))).toEqual([]);
    vi.unstubAllEnvs();
    expect(git("for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n")).toEqual(["main", "new", "other"]);
    expect(readFileSync(join(home, "copy/.git"), "utf8")).toBe(`gitdir: ${join(root, ".git/worktrees/copy")}\n`);
});

it.skipIf(process.platform === "win32")("changes nothing through a link that leads out of the repository", () => {
    const logs = join(root, ".git/logs/refs/heads/new"), away = join(home, "away");
    symlinkSync(away, logs);
    const result = run("branch", "--no-track", "new", "main");
    expect(result).toMatchObject({ status: 128, stderr: expect.stringContaining(logs) });
    expect(existsSync(away)).toBe(false);
    // Questions go on.
    expect(run("rev-parse", "main").status).toBe(0);
    rmSync(logs);
    expect(run("branch", "--no-track", "new", "main").status).toBe(0);
});

it.skipIf(process.platform === "win32")("tells before a workspace that Git is missing or does not run", () => {
    const bin = join(home, "bin");
    mkdirSync(bin);
    expect(requireGit).not.toThrow();
    vi.stubEnv("PATH", bin);
    expect(requireGit).toThrow(expect.objectContaining({ code: "git-missing", message: expect.stringContaining("https://git-scm.com/downloads") }));
    writeFileSync(join(bin, "git"), "#!/bin/sh\necho 'Library not loaded' >&2\nexit 1\n");
    chmodSync(join(bin, "git"), 0o755);
    expect(requireGit).toThrow(expect.objectContaining({ code: "git-failed", message: expect.stringContaining("does not run (Library not loaded)") }));
});
