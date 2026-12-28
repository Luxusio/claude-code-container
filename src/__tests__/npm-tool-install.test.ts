import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildNpmCacheProbe, buildNpmWrapperProbe, NPM_RUNTIME_INSTALL, SHARE_MISE_RECORDS } from "../container-setup.js";
import { getNpmTools, getToolByName } from "../tool-registry.js";
import { buildNpmToolInstallScript } from "../tooling/domain/npm-tool-script.js";

const getNpmUpdate = (name: string) => {
    const [shell, option, script] = getToolByName(name)!.updateCommand;
    expect([shell, option]).toEqual(["sh", "-c"]);
    return script;
};
const tool = { cmd: "codex", pkg: "@openai/codex" };

/** Runs the container's scripts with a stand-in for mise that keeps its state in a temporary home. */
describe.skipIf(process.platform !== "linux")("installing npm tools into the shared volume", () => {
    let home: string;
    const nodeDir = (version: string) => join(home, ".local/share/mise/installs/node", version);
    const log = () => existsSync(join(home, "log")) ? readFileSync(join(home, "log"), "utf-8").trim().split("\n") : [];
    const env = () => ({ PATH: "/usr/bin:/bin", HOME: home });
    const run = (script: string) => spawnSync("/bin/sh", ["-c", script.replaceAll("/home/ccc", home)], { encoding: "utf-8", env: env() });
    const addNode = (version: string) => {
        mkdirSync(join(nodeDir(version), "bin"), { recursive: true });
        for (const program of ["node", "npm"]) writeFileSync(join(nodeDir(version), "bin", program), "", { mode: 0o755 });
        mkdirSync(join(nodeDir(version), "lib/node_modules/@openai"), { recursive: true });
    };
    const record = (version: string) => join(nodeDir(version), ".ccc-codex");
    const unfinished = (version: string) => join(home, ".local/state/mise/incomplete-installs/node", version, "incomplete");
    const addTool = (version: string, script = "") => writeFileSync(join(nodeDir(version), "bin/codex"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    const addPackage = (version: string) => {
        mkdirSync(join(nodeDir(version), "lib/node_modules/@openai/codex"));
        writeFileSync(join(nodeDir(version), "lib/node_modules/@openai/codex/current"), "");
    };

    beforeEach(() => {
        home = mkdtempSync(join(tmpdir(), "ccc-npm-install-"));
        mkdirSync(join(home, ".local/bin"), { recursive: true });
        mkdirSync(join(home, ".local/share/mise/shims"), { recursive: true });
        writeFileSync(join(home, ".local/bin/mise"), `#!/bin/sh
nodes="$HOME/.local/share/mise/installs/node"
newest=$(for v in $(ls "$nodes" 2>/dev/null); do [ -e "$HOME/.local/state/mise/incomplete-installs/node/$v/incomplete" ] || echo "$v"; done | sort -V | tail -1)
case "$*" in
    "where node@24") [ -n "$newest" ] && echo "$nodes/$newest" ;;
    "install node@24") echo node >> "$HOME/log"; mkdir -p "$nodes/24.9.0/bin" "$nodes/24.9.0/lib/node_modules"
        for program in node npm; do : > "$nodes/24.9.0/bin/$program"; chmod +x "$nodes/24.9.0/bin/$program"; done
        rm -f "$HOME/.local/state/mise/incomplete-installs/node/24.9.0/incomplete" ;;
    "exec node@24 -- npm root -g") echo "$nodes/$newest/lib/node_modules" ;;
    "exec node@24 -- npm install -g @openai/codex"|"exec node@24 -- npm install -g @openai/codex@latest")
        echo npm-start >> "$HOME/log"; sleep 0.3
        [ ! -e "$HOME/fail" ] || exit 9
        if [ -e "$HOME/cut" ]; then rm "$HOME/cut"; printf '#!/bin/sh\\n' > "$nodes/$newest/bin/codex"; chmod +x "$nodes/$newest/bin/codex"; kill -KILL $PPID; exit; fi
        # npm leaves a package alone that has the wanted version already.
        if [ -e "$nodes/$newest/lib/node_modules/@openai/codex/current" ]; then echo npm-kept >> "$HOME/log"; exit 0; fi
        printf '#!/bin/sh\\n' > "$nodes/$newest/bin/codex"; chmod +x "$nodes/$newest/bin/codex"
        echo npm-end >> "$HOME/log" ;;
    reshim) echo reshim >> "$HOME/log" ;;
    *) echo "unexpected: $*" >&2; exit 99 ;;
esac
`, { mode: 0o755 });
        writeFileSync(join(home, ".local/bin/codex"), "#!/bin/sh\nexec ~/.local/bin/mise exec node@24 -- codex \"$@\"\n", { mode: 0o755 });
    });
    afterEach(() => { rmSync(home, { recursive: true, force: true }); });

    it("misses the tool when a newer Node without it was installed by another project", () => {
        addNode("24.1.0"); addTool("24.1.0");
        expect(run(buildNpmWrapperProbe(tool))).toMatchObject({ status: 0, stdout: "unchecked\n" });
        expect(run(buildNpmToolInstallScript(tool)).status).toBe(0);
        expect(run(buildNpmWrapperProbe(tool))).toMatchObject({ status: 0, stdout: "" });
        addNode("24.2.0");
        expect(run(buildNpmWrapperProbe(tool))).toMatchObject({ status: 0, stdout: "codex\n" });
    });

    it("misses the tool when no Node is installed at all", () => {
        expect(run(buildNpmWrapperProbe(tool))).toMatchObject({ status: 0, stdout: "codex\n" });
    });

    it("downloads Node only when none is installed", () => {
        expect(run(NPM_RUNTIME_INSTALL).status).toBe(0);
        expect(run(NPM_RUNTIME_INSTALL).status).toBe(0);
        expect(log()).toEqual(["node"]);
    });

    it("replaces a Node whose download was cut off unnoticed, and leaves one that is still arriving", () => {
        mkdirSync(join(nodeDir("24.9.0"), "lib"), { recursive: true });
        mkdirSync(nodeDir("24.8.0"));
        mkdirSync(join(unfinished("24.8.0"), ".."), { recursive: true }); writeFileSync(unfinished("24.8.0"), "");
        expect(run(NPM_RUNTIME_INSTALL)).toMatchObject({ status: 0, stderr: "" });
        expect(log()).toEqual(["node"]);
        expect(existsSync(join(nodeDir("24.9.0"), "bin/node"))).toBe(true);
        expect([existsSync(unfinished("24.9.0")), existsSync(unfinished("24.8.0"))]).toEqual([false, true]);
        expect(existsSync(join(home, ".cache/mise/node/24.9.0/incomplete"))).toBe(false);
    });

    it("does not take a Node that another container finished for unfinished because of an old mark here", () => {
        addNode("24.9.0"); mkdirSync(nodeDir("24.8.0"));
        for (const version of ["24.9.0", "24.8.0"]) { mkdirSync(join(unfinished(version), ".."), { recursive: true }); writeFileSync(unfinished(version), ""); }
        expect(run(SHARE_MISE_RECORDS)).toMatchObject({ status: 0, stderr: "" });
        expect([existsSync(unfinished("24.9.0")), existsSync(unfinished("24.8.0"))]).toEqual([false, true]);
    });

    it("installs Node and the tool where the only Node was left unfinished", () => {
        addNode("24.9.0"); addTool("24.9.0");
        const marks = [unfinished("24.9.0"), join(home, ".cache/mise/node/24.9.0/incomplete")];
        expect(run(SHARE_MISE_RECORDS).status).toBe(0);
        for (const mark of marks) { mkdirSync(join(mark, ".."), { recursive: true }); writeFileSync(mark, ""); }
        expect(run(buildNpmCacheProbe(tool))).toMatchObject({ status: 0, stdout: "MISSING\n" });
        expect(run(NPM_RUNTIME_INSTALL).status).toBe(0);
        expect(log()).toEqual(["node"]);
        expect(marks.map(existsSync)).toEqual([false, false]);
        expect(run(buildNpmCacheProbe(tool)).stdout).toBe("READY\n");
    });

    it("keeps an earlier whole Node when a newer one was cut off", () => {
        addNode("24.1.0"); mkdirSync(nodeDir("24.9.0"));
        expect(run(NPM_RUNTIME_INSTALL).status).toBe(0);
        expect(log()).toEqual([]);
        expect(existsSync(unfinished("24.9.0"))).toBe(true);
    });

    it("lets every container see an unfinished installation of mise and its locks, but not what is trusted", () => {
        mkdirSync(join(unfinished("24.9.0"), ".."), { recursive: true }); writeFileSync(unfinished("24.9.0"), "");
        mkdirSync(join(home, ".local/state/mise/trusted-configs")); mkdirSync(join(home, ".cache/mise/lockfiles"), { recursive: true });
        for (let start = 0; start < 2; start++) expect(run(SHARE_MISE_RECORDS)).toMatchObject({ status: 0, stderr: "" });
        for (const path of [".cache/mise", ".local/state/mise/incomplete-installs"]) expect(lstatSync(join(home, path)).isSymbolicLink()).toBe(true);
        expect(existsSync(unfinished("24.9.0"))).toBe(true);
        const volume = join(home, ".local/share/mise");
        expect(readdirSync(volume).sort()).toEqual([".mise-cache", ".mise-incomplete", "shims"]);
        const other = mkdtempSync(join(tmpdir(), "ccc-npm-other-"));
        try {
            cpSync(volume, join(other, ".local/share/mise"), { recursive: true });
            expect(spawnSync("/bin/sh", ["-c", SHARE_MISE_RECORDS], { env: { ...env(), HOME: other } }).status).toBe(0);
            expect(existsSync(join(other, ".local/state/mise/incomplete-installs/node/24.9.0/incomplete"))).toBe(true);
            expect(existsSync(join(other, ".local/state/mise/trusted-configs"))).toBe(false);
        } finally { rmSync(other, { recursive: true, force: true }); }
    });

    it("does not count an installation that was cut off as done, even if the tool answers", () => {
        addNode("24.1.0"); writeFileSync(join(home, "cut"), "");
        expect(run(buildNpmToolInstallScript(tool)).signal).toBe("SIGKILL");
        expect(readFileSync(record("24.1.0"), "utf-8")).toBe("partial\n");
        expect(run(buildNpmWrapperProbe(tool)).stdout).toBe("unchecked\n");
        for (let container = 0; container < 2; container++) expect(run(buildNpmToolInstallScript(tool)).status).toBe(0);
        expect(readFileSync(record("24.1.0"), "utf-8")).toBe("ready\n");
        expect(log()).toEqual(["npm-start", "npm-start", "npm-end", "reshim"]);
    });

    it("goes back to the tool that ran when its update was cut off, without a download", () => {
        addNode("24.1.0"); addTool("24.1.0", "echo earlier"); addPackage("24.1.0"); writeFileSync(join(home, "cut"), "");
        expect(run(getNpmUpdate("codex")).signal).toBe("SIGKILL");
        rmSync(join(nodeDir("24.1.0"), "lib/node_modules/@openai/codex/current")); writeFileSync(join(home, "fail"), "");
        expect(run(buildNpmToolInstallScript(tool))).toMatchObject({ status: 0, stderr: "" });
        expect(spawnSync(join(nodeDir("24.1.0"), "bin/codex"), { encoding: "utf-8" }).stdout).toBe("earlier\n");
        expect(existsSync(join(nodeDir("24.1.0"), "lib/node_modules/@openai/codex/current"))).toBe(true);
        expect(readFileSync(record("24.1.0"), "utf-8")).toBe("ready\n");
        rmSync(join(home, "fail"));
        expect(run(getNpmUpdate("codex")).status).toBe(0);
        expect(readdirSync(nodeDir("24.1.0")).filter(name => name.startsWith(".ccc"))).toEqual([".ccc-codex"]);
    });

    it("keeps a tool that runs when npm refuses its update", () => {
        addNode("24.1.0"); addTool("24.1.0"); addPackage("24.1.0"); writeFileSync(join(home, "fail"), "");
        expect(run(getNpmUpdate("codex")).status).toBe(9);
        expect(readFileSync(record("24.1.0"), "utf-8")).toBe("ready\n");
        expect(existsSync(join(nodeDir("24.1.0"), "bin/codex"))).toBe(true);
    });

    it("removes leftovers of an interrupted installation and installs", () => {
        addNode("24.1.0");
        mkdirSync(join(nodeDir("24.1.0"), "lib/node_modules/@openai/.codex-Ab12"));
        writeFileSync(join(home, ".local/share/mise/shims/codex"), "");
        expect(run(buildNpmToolInstallScript(tool))).toMatchObject({ status: 0, stderr: "" });
        expect(readdirSync(join(nodeDir("24.1.0"), "lib/node_modules/@openai"))).toEqual([]);
        expect(existsSync(join(home, ".local/share/mise/shims/codex"))).toBe(false);
        expect(log()).toEqual(["npm-start", "npm-end", "reshim"]);
    });

    it("replaces a tool that does not run, once for all containers", () => {
        addNode("24.1.0"); addTool("24.1.0", "exit 3"); addPackage("24.1.0");
        for (let container = 0; container < 2; container++) expect(run(buildNpmToolInstallScript(tool))).toMatchObject({ status: 0, stderr: "" });
        expect(log()).toEqual(["npm-start", "npm-end", "reshim"]);
        expect(spawnSync(join(nodeDir("24.1.0"), "bin/codex")).status).toBe(0);
    });

    it.each([["", ["npm-start", "npm-kept", "reshim"]], ["exit 3", ["npm-start", "npm-end", "reshim"]]])(
        "updates a tool that says %j and leaves one that runs", (script, steps) => {
            addNode("24.1.0"); addTool("24.1.0", script); addPackage("24.1.0");
            expect(run(getNpmUpdate("codex"))).toMatchObject({ status: 0, stderr: "", stdout: "codex \n" });
            expect(log()).toEqual(steps);
        });

    it("updates every npm tool this way and never by a word that it could take for a question", () => {
        for (const { cmd, pkg } of getNpmTools()) expect(getNpmUpdate(cmd)).toBe(buildNpmToolInstallScript({ cmd, pkg }, "update"));
        expect(getNpmTools().map(({ cmd }) => cmd)).toEqual(["gemini", "codex", "opencode"]);
    });

    it("reports a failed installation", () => {
        addNode("24.1.0"); writeFileSync(join(home, "fail"), "");
        expect(run(buildNpmToolInstallScript(tool)).status).toBe(9);
        expect(log()).toEqual(["npm-start"]);
    });

    it("installs once when two containers start together", async () => {
        addNode("24.1.0");
        const codes = await Promise.all([1, 2].map(() => new Promise(resolve => {
            spawn("/bin/sh", ["-c", buildNpmToolInstallScript(tool)], { env: env(), stdio: "ignore" }).on("exit", resolve);
        })));
        expect(codes).toEqual([0, 0]);
        expect(log()).toEqual(["npm-start", "npm-end", "reshim"]);
    });
});
