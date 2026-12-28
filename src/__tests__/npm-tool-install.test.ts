import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildNpmWrapperProbe, NPM_RUNTIME_INSTALL } from "../container-setup.js";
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
        mkdirSync(join(nodeDir(version), "lib/node_modules/@openai"), { recursive: true });
    };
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
newest=$(ls "$nodes" 2>/dev/null | sort -V | tail -1)
case "$*" in
    "where node@24") [ -n "$newest" ] && echo "$nodes/$newest" ;;
    "install node@24") echo node >> "$HOME/log"; mkdir -p "$nodes/24.9.0/bin" "$nodes/24.9.0/lib/node_modules" ;;
    "exec node@24 -- npm root -g") echo "$nodes/$newest/lib/node_modules" ;;
    "exec node@24 -- npm install -g @openai/codex"|"exec node@24 -- npm install -g @openai/codex@latest")
        echo npm-start >> "$HOME/log"; sleep 0.3
        [ ! -e "$HOME/fail" ] || exit 9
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
        expect(run(buildNpmToolInstallScript(tool))).toMatchObject({ status: 0 });
        expect(log()).toEqual([]);
        for (let container = 0; container < 2; container++) expect(run(buildNpmToolInstallScript(tool, "repair"))).toMatchObject({ status: 0, stderr: "" });
        expect(log()).toEqual(["npm-start", "npm-end", "reshim"]);
        expect(spawnSync(join(nodeDir("24.1.0"), "bin/codex")).status).toBe(0);
    });

    it.each([["", ["npm-start", "npm-kept", "reshim"]], ["exit 3", ["npm-start", "npm-kept", "npm-start", "npm-end", "reshim"]]])(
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
