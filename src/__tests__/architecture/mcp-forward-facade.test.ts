import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readWithCopy } from "../../mcp/adapters/kept-copy.js";
import { fileSymlinkOrSkip } from "../helpers/file-symlink-fixture.js";

const f = vi.hoisted(() => ({ home: "", faults: new Map<string, unknown>(), cuts: new Map<string, number>(), writes: [] as string[] }));
vi.mock("os", async original => ({ ...await original<typeof import("os")>(), homedir: () => f.home }));
vi.mock("fs", async original => {
    const actual = await original<typeof import("fs")>();
    function fail(name: string, path: unknown) { const key = `${name}:${String(path)}`; if (f.faults.has(key)) throw f.faults.get(key); }
    return { ...actual,
        existsSync: (path: import("fs").PathLike) => { fail("exists", path); return actual.existsSync(path); },
        mkdirSync: ((path: import("fs").PathLike, options: import("fs").MakeDirectoryOptions) => { fail("mkdir", path); return actual.mkdirSync(path, options); }) as typeof actual.mkdirSync,
        readFileSync: ((path: import("fs").PathOrFileDescriptor, options: unknown) => { fail("read", path); return actual.readFileSync(path, options as BufferEncoding); }) as typeof actual.readFileSync,
        writeFileSync: ((path: import("fs").PathOrFileDescriptor, data: string, options: unknown) => {
            fail("write", path); f.writes.push(String(path));
            const left = f.cuts.get(String(path)) ?? 0;
            if (left > 0) { f.cuts.set(String(path), left - 1); actual.writeFileSync(path, data.slice(0, 20), options as import("fs").WriteFileOptions); throw new Error("disk full"); }
            return actual.writeFileSync(path, data, options as import("fs").WriteFileOptions);
        }) as typeof actual.writeFileSync,
    };
});

vi.mock("@ccc/safe-files", async original => {
    const actual = await original<typeof import("@ccc/safe-files")>();
    return { ...actual, overwriteBelow: (root: string, name: string, ...rest: [string]) => {
        const path = join(root, name), key = `write:${path}`;
        if (f.faults.has(key)) throw f.faults.get(key);
        f.writes.push(path);
        const left = f.cuts.get(path) ?? 0;
        if (left > 0) {
            f.cuts.set(path, left - 1);
            actual.overwriteBelow(root, name, rest[0].slice(0, 20));
            throw new Error("disk full");
        }
        actual.overwriteBelow(root, name, ...rest);
    } };
});

let api: typeof import("../../mcp-forward.js");
let utils: typeof import("../../utils.js");
let layout: typeof import("../../home-layout.js");
beforeEach(async () => {
    f.home = mkdtempSync(join(tmpdir(), "ccc-mcp-native-")); f.faults.clear(); f.cuts.clear(); f.writes = [];
    vi.stubEnv("container", ""); vi.resetModules();
    api = await import("../../mcp-forward.js"); utils = await import("../../utils.js"); layout = await import("../../home-layout.js");
});
afterEach(() => { rmSync(f.home, { recursive: true, force: true }); vi.unstubAllEnvs(); });
function prepare(profile?: string) {
    const claude = utils.getClaudeJsonFile(profile); const codex = utils.getCodexConfigFile(profile);
    mkdirSync(dirname(claude), { recursive: true });
    writeFileSync(join(f.home, ".claude.json"), '{"mcpServers":{"host":{"url":"http://localhost:9"}}}');
    return { claude, codex };
}
function lockPath(profile?: string) {
    return profile ? join(layout.locksDir(), `codex-config-${createHash("sha256").update(utils.getCodexConfigFile(profile)).digest("hex")}.lock`) : join(layout.cccHome(), "codex-config.lock");
}

describe("private native facade, real lock and direct filesystem publication", () => {

    it("restores native managed commands and authentication after prior configuration edits", () => {
        const { claude, codex } = prepare();
        api.buildMcpConfig();
        const document = JSON.parse(readFileSync(claude, "utf8"));
        document.mcpServers["chrome-devtools"].args.push("--fixture-stale-argument");
        document.mcpServers["device-lab"].env.CCC_DEVICE_BROKER_AUTH_FILE = "/fixture/stale-auth";
        writeFileSync(claude, JSON.stringify(document));
        api.buildMcpConfig();
        const servers = JSON.parse(readFileSync(claude, "utf8")).mcpServers;
        expect(servers["chrome-devtools"].command).toBe("mise");
        expect(servers["chrome-devtools"].args.slice(0, 7)).toEqual(["--no-config", "exec", "node@24", "--", "sh", "-c", expect.stringContaining("exec npx -y chrome-devtools-mcp")]);
        expect(servers["chrome-devtools"].args).toContain("--executablePath=/usr/bin/chromium");
        expect(servers["chrome-devtools"].args).not.toContain("--fixture-stale-argument");
        expect(servers["device-lab"]).toEqual({
            command: "mise",
            args: ["--no-config", "exec", "node@24", "--", "node", "/opt/ccc/dist/device-lab-mcp/server.mjs"],
            env: { CCC_DEVICE_BROKER_AUTH_FILE: "/run/ccc-device-broker-auth/owner.json" },
        });
        const codexText = readFileSync(codex, "utf8");
        expect(codexText).toContain('"/run/ccc-device-broker-auth/owner.json"');
        expect(codexText).not.toContain("stale-auth");
        expect(codexText).not.toContain("stale-argument");
    });

    it.each([undefined, "work"])("publishes both consumers under profile %s and invokes restore within the actual fence", profile => {
        const { claude, codex } = prepare(profile);
        expect(api.buildMcpConfig(profile, () => { expect(existsSync(lockPath(profile))).toBe(true); expect(existsSync(codex)).toBe(false); })).toEqual(["host"]);
        expect(existsSync(lockPath(profile))).toBe(false);
        if (process.platform !== "win32") {
            expect(statSync(claude).mode & 0o777).toBe(0o600); expect(statSync(codex).mode & 0o777).toBe(0o600);
        }
        expect(JSON.parse(readFileSync(claude, "utf8")).mcpServers.host.url).toBe("http://host.docker.internal:9");
        expect(readFileSync(codex, "utf8")).toContain('url = "http://host.docker.internal:9"');
        expect(f.writes.filter(path => path === claude || path === codex)).toEqual([codex, claude]);
        const inode = statSync(codex).ino; f.writes = []; api.buildMcpConfig(profile);
        expect(statSync(codex).ino).toBe(inode); expect(f.writes).not.toContain(codex); expect(f.writes).not.toContain(claude);
    });
    it("direct writes retain existing regular-file inode and mode", () => {
        const { claude, codex } = prepare("existing"); mkdirSync(dirname(codex), { recursive: true });
        writeFileSync(codex, 'model = "keep"\n'); writeFileSync(claude, '{"theme":"keep"}');
        chmodSync(codex, 0o640); chmodSync(claude, 0o644);
        const codexBefore = statSync(codex); const claudeBefore = statSync(claude);
        api.buildMcpConfig("existing");
        expect(lstatSync(codex).isSymbolicLink()).toBe(false); expect(lstatSync(claude).isSymbolicLink()).toBe(false);
        expect(statSync(codex).ino).toBe(codexBefore.ino); expect(statSync(claude).ino).toBe(claudeBefore.ino);
        expect(statSync(codex).mode).toBe(codexBefore.mode); expect(statSync(claude).mode).toBe(claudeBefore.mode);
        if (process.platform !== "win32") {
            expect(statSync(codex).mode & 0o777).toBe(0o640); expect(statSync(claude).mode & 0o777).toBe(0o644);
        }
        expect(readFileSync(codex, "utf8")).toContain('model = "keep"'); expect(JSON.parse(readFileSync(claude, "utf8")).theme).toBe("keep");
    });
    it("direct writes of the Claude state, which only the user can link, retain inode and mode through the link", context => {
        const { claude } = prepare("linked");
        const claudeTarget = join(f.home, "claude-target");
        writeFileSync(claudeTarget, '{"theme":"keep"}'); chmodSync(claudeTarget, 0o644);
        fileSymlinkOrSkip(context, claudeTarget, claude);
        const claudeBefore = statSync(claudeTarget);
        api.buildMcpConfig("linked");
        expect(lstatSync(claude).isSymbolicLink()).toBe(true);
        expect(statSync(claudeTarget).ino).toBe(claudeBefore.ino); expect(statSync(claudeTarget).mode).toBe(claudeBefore.mode);
        expect(JSON.parse(readFileSync(claudeTarget, "utf8")).theme).toBe("keep");
    });
    it("neither reads nor writes a Codex config through a link, which a container can make, and starts without it", context => {
        const { claude, codex } = prepare("linked"); mkdirSync(dirname(codex), { recursive: true });
        const target = join(f.home, "codex-target"); writeFileSync(target, 'model = "keep"\n');
        fileSymlinkOrSkip(context, target, codex);
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        expect(api.buildMcpConfig("linked")).toEqual(["host"]);
        expect(warn.mock.calls).toEqual([[expect.stringMatching(/is a link.*Replace the link/)]]);
        expect(warn.mock.calls[0][0]).toContain(codex);
        warn.mockRestore();
        expect(readFileSync(target, "utf8")).toBe('model = "keep"\n');
        expect(lstatSync(codex).isSymbolicLink()).toBe(true);
        expect(JSON.parse(readFileSync(claude, "utf8")).mcpServers.host).toBeDefined();
        expect(existsSync(lockPath("linked"))).toBe(false);
    });
    const servers = (file: string) => Object.keys((JSON.parse(readFileSync(file, "utf8")) as { mcpServers: object }).mcpServers).sort();
    const atHome = (mcpServers: object) => { writeFileSync(join(f.home, ".claude.json"), JSON.stringify({ mcpServers })); };
    it("keeps a server that was added in the container, and takes back only what an earlier start copied", () => {
        const { claude } = prepare();
        api.buildMcpConfig();
        const state = JSON.parse(readFileSync(claude, "utf8")) as { mcpServers: Record<string, object> };
        state.mcpServers.mine = { command: "npx", args: ["mine"], env: { KEY: "k" } };
        writeFileSync(claude, JSON.stringify(state));
        atHome({ other: { command: "npx" } });
        api.buildMcpConfig();
        expect(servers(claude)).toEqual(["chrome-devtools", "device-lab", "mine", "other"]);
        expect((JSON.parse(readFileSync(claude, "utf8")) as typeof state).mcpServers.mine).toEqual({ command: "npx", args: ["mine"], env: { KEY: "k" } });
    });
    it("keeps a server of the profile whose name at home is one that only Windows can start", () => {
        const { claude } = prepare();
        api.buildMcpConfig();
        const state = JSON.parse(readFileSync(claude, "utf8")) as { mcpServers: Record<string, object> };
        state.mcpServers.tool = { command: "npx", args: ["tool"] };
        writeFileSync(claude, JSON.stringify(state));
        atHome({ tool: { command: "C:\\Tools\\tool.exe" } });
        const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        api.buildMcpConfig(); api.buildMcpConfig();
        warned.mockRestore();
        expect((JSON.parse(readFileSync(claude, "utf8")) as typeof state).mcpServers.tool).toEqual({ command: "npx", args: ["tool"] });
    });
    it("keeps the servers of the last start while the file of the home folder cannot be read, and names the file", () => {
        const { claude, codex } = prepare(), home = join(f.home, ".claude.json");
        api.buildMcpConfig();
        writeFileSync(home, '{"mcpServers":{"host":');
        const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        for (let start = 0; start < 2; start++) expect(api.buildMcpConfig()).toEqual(["host"]);
        expect(warned.mock.calls.flat().join()).toContain(home);
        warned.mockRestore();
        expect(JSON.parse(readFileSync(claude, "utf8")).mcpServers.host).toBeDefined();
        expect(readFileSync(codex, "utf8")).toContain("[mcp_servers.host]");
        writeFileSync(home, "{}");
        expect(api.buildMcpConfig()).toEqual([]);
        expect(JSON.parse(readFileSync(claude, "utf8")).mcpServers.host).toBeUndefined();
    });
    it("reads files that an editor of Windows saved with a mark at the start", () => {
        const { claude } = prepare(), home = join(f.home, ".claude.json");
        writeFileSync(home, "\uFEFF" + readFileSync(home, "utf8"));
        writeFileSync(claude, '\uFEFF{"theme":"dark","mcpServers":{"mine":{"command":"npx"}}}');
        expect(api.buildMcpConfig()).toEqual(["host"]);
        const written = JSON.parse(readFileSync(claude, "utf8"));
        expect(written.theme).toBe("dark");
        expect(Object.keys(written.mcpServers)).toEqual(expect.arrayContaining(["mine", "host"]));
    });
    it("keeps what the user set in Codex for a server that CCC writes", () => {
        const { codex } = prepare();
        api.buildMcpConfig();
        const set = 'enabled = false\ntool_timeout_sec = 90\ndisabled_tools = [\n  "a",\n  "b",\n]\n', allowed = '[mcp_servers.host.tools.look]\napproval_mode = "approve"\n';
        writeFileSync(codex, readFileSync(codex, "utf8").replace(/(\[mcp_servers\.host\]\n(?:[^\n]+\n)*)/, (_all, table: string) => table + set + "\n" + allowed + "\n"));
        api.buildMcpConfig();
        const once = readFileSync(codex, "utf8");
        api.buildMcpConfig();
        expect(readFileSync(codex, "utf8")).toBe(once);
        const host = once.slice(once.indexOf("[mcp_servers.host]"));
        for (const text of [set, allowed.trimEnd(), "url = "]) expect(host.split(text)).toHaveLength(2);
        expect(host.indexOf(set)).toBeLessThan(host.indexOf(allowed.trimEnd()));
    });
    it("does not know what an earlier CCC copied, and still takes its former servers away", () => {
        const { claude } = prepare("before");
        const before = (playwright: object) => { writeFileSync(claude, JSON.stringify({ mcpServers: { playwright, mine: { command: "npx" }, retired: { command: "/opt/ccc/x11-mcp/server.mjs" } } })); };
        before({ command: "npx", args: ["-y", "@playwright/mcp@latest", "--headless", "--caps=vision", "--executable-path", "/usr/bin/chromium"] });
        api.buildMcpConfig("before");
        expect(servers(claude)).toEqual(["chrome-devtools", "device-lab", "host", "mine"]);
        const other = prepare("other").claude;
        writeFileSync(other, JSON.stringify({ mcpServers: { playwright: { command: "npx", args: ["@playwright/mcp"] } } }));
        api.buildMcpConfig("other");
        expect(servers(other)).toEqual(["chrome-devtools", "device-lab", "host", "playwright"]);
    });
    it("reads a state that Claude is still saving again, and never shows an empty or cut off one", () => {
        const { claude } = prepare();
        writeFileSync(claude, JSON.stringify({ theme: "keep", mcpServers: { "chrome-devtools": { long: "x".repeat(5000) } } }, null, 2));
        const whole = readFileSync(claude, "utf8"), states: string[] = [];
        writeFileSync(claude, whole.slice(0, 100));
        const wait = vi.spyOn(Atomics, "wait").mockImplementation(() => { writeFileSync(claude, whole); return "timed-out"; });
        try { api.buildMcpConfig(); } finally { wait.mockRestore(); }
        states.push(readFileSync(claude, "utf8"));
        expect(JSON.parse(states[0])).toMatchObject({ theme: "keep", mcpServers: { host: {} } });
        expect(states[0]).toBe(states[0].trimEnd());
        expect(readdirSync(dirname(claude)).filter(name => name.includes("unreadable"))).toEqual([]);
    });
    it("leaves programs for Windows out with a reason, and unwraps those that only start another one", () => {
        const { claude, codex } = prepare(), warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        atHome({ wrapped: { type: "stdio", command: "cmd", args: ["/c", "npx", "-y", "tool"] }, whole: { command: "C:\\Windows\\System32\\cmd.exe", args: ["/d", "/C", "npx.cmd -y tool"] }, windows: { command: "C:\\tools\\x.exe" }, plain: { command: "node", args: ["a.js"] } });
        try {
            expect(api.buildMcpConfig()).toEqual(["wrapped", "whole", "plain"]);
            expect(warn.mock.calls.flat().join()).toContain("windows runs C:\\tools\\x.exe");
        } finally { warn.mockRestore(); }
        const { mcpServers } = JSON.parse(readFileSync(claude, "utf8")) as { mcpServers: Record<string, object> };
        for (const name of ["wrapped", "whole"]) expect(mcpServers[name]).toMatchObject({ command: "npx", args: ["-y", "tool"] });
        expect(readFileSync(codex, "utf8")).not.toContain("windows");
    });
    it("starts without a server that is not written as one, and leaves it in the list of a separate profile", async () => {
        const { claude, codex } = prepare("apart"), warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const wrong = { nothing: null, text: "npx tool", list: [], address: { url: 5 }, program: { command: ["npx"] }, values: { command: "cmd", args: ["/c", 7] } };
        atHome({ ...wrong, plain: { command: "node" } });
        try {
            expect(api.buildMcpConfig("apart")).toEqual(["plain"]);
            for (const name of Object.keys(wrong)) expect(warn.mock.calls.flat().join("\n")).toContain("MCP server " + name + " ");
            expect(servers(claude)).toEqual(["chrome-devtools", "device-lab", "plain"]);
            const { connectionStore } = await import("../../account/adapters/store.js");
            connectionStore.update(state => { state.profiles.push({ name: "apart", accounts: [], separate: true }); });
            writeFileSync(claude, JSON.stringify({ mcpServers: { ...wrong, own: { command: "node" } } }));
            expect(api.buildMcpConfig("apart")).toEqual(["own"]);
        } finally { warn.mockRestore(); }
        expect(JSON.parse(readFileSync(claude, "utf8")).mcpServers).toMatchObject({ ...wrong, own: { command: "node" } });
        expect(readFileSync(codex, "utf8")).not.toMatch(/nothing|address|values/);
    });
    it("tells Codex the headers of a server under the name it reads", () => {
        const { claude, codex } = prepare();
        atHome({ api: { type: "http", url: "https://a.test/mcp", headers: { Authorization: "Bearer x" } } });
        api.buildMcpConfig();
        const text = readFileSync(codex, "utf8");
        expect(text).toContain('http_headers = { Authorization = "Bearer x" }');
        expect(text).not.toMatch(/^(headers|type) =/m);
        expect(JSON.parse(readFileSync(claude, "utf8")).mcpServers.api).toMatchObject({ type: "http", headers: { Authorization: "Bearer x" } });
    });
    it("tells Codex which variables hold the headers and the environment of a server", () => {
        const { claude, codex } = prepare();
        const home = {
            api: { type: "http", url: "https://a.test/mcp", headers: { Authorization: "Bearer ${A_TOKEN}", "X-Key": "${A_KEY}", "X-Plain": "b", "X-Mixed": "id-${A_ID}" } },
            tool: { command: "npx", args: ["tool"], env: { T_KEY: "${T_KEY}", MODE: "x", OTHER: "${T_KEY}" } },
        };
        atHome(home);
        api.buildMcpConfig();
        const text = readFileSync(codex, "utf8"), table = (name: string) => text.split(`[mcp_servers.${name}]\n`)[1].split("\n\n")[0].split("\n");
        expect(table("api")).toEqual(['url = "https://a.test/mcp"', 'bearer_token_env_var = "A_TOKEN"', 'env_http_headers = { X-Key = "A_KEY" }', 'http_headers = { X-Plain = "b", X-Mixed = "id-${A_ID}" }']);
        expect(table("tool")).toEqual(['command = "npx"', 'args = ["tool"]', 'env = { MODE = "x", OTHER = "${T_KEY}" }', 'env_vars = ["T_KEY"]']);
        expect(JSON.parse(readFileSync(claude, "utf8")).mcpServers).toMatchObject(home);
        // A block of an earlier CCC has the variable among the fixed headers, and does not name its servers.
        writeFileSync(codex, '# ccc-managed-mcp begin\n\n[mcp_servers.api]\nurl = "https://a.test/mcp"\nhttp_headers = { Authorization = "Bearer ${A_TOKEN}", X-Key = "${A_KEY}", X-Plain = "b", X-Mixed = "id-${A_ID}" }\n\n# ccc-managed-mcp end\n');
        atHome({});
        api.buildMcpConfig();
        expect(readFileSync(codex, "utf8")).not.toContain("mcp_servers.api");
    });
    it.each(["[mcp_servers.host]\nurl = \"https://mine\"\n", "[mcp_servers]\nhost = { url = \"https://mine\" }\n", "mcp_servers.host.url = \"https://mine\"\n", "[mcp_servers.'host'.env]\nA = \"1\"\n"])("keeps the server that the user gave Codex under the same name: %s", own => {
        const { codex } = prepare(); mkdirSync(dirname(codex), { recursive: true });
        writeFileSync(codex, own);
        api.buildMcpConfig(); api.buildMcpConfig();
        const text = readFileSync(codex, "utf8");
        expect(text.startsWith(own.trimEnd())).toBe(true);
        expect(text).not.toContain("host.docker.internal");
        expect(text.match(/# ccc-managed-mcp (begin|end)/g)).toHaveLength(2);
    });
    it.each(["mcp_servers = { mine = { url = \"https://mine\" } }\n", "model = \"x\"\n\"mcp_servers\" = {}\n[tui]\nx = 1\n"])("adds nothing to a list of servers that TOML does not let grow, and says so: %s", own => {
        const { codex } = prepare(); mkdirSync(dirname(codex), { recursive: true }); writeFileSync(codex, own);
        const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        api.buildMcpConfig(); api.buildMcpConfig();
        const text = readFileSync(codex, "utf8");
        expect(text.startsWith(own.trimEnd())).toBe(true); expect(text).not.toMatch(/^\[mcp_servers/m);
        expect(warned.mock.calls.flat().join()).toContain("Codex starts without them");
        warned.mockRestore();
    });
    it("keeps the servers that Codex added inside the block of an earlier CCC", () => {
        const { codex } = prepare(), end = "# ccc-managed-mcp end";
        api.buildMcpConfig();
        writeFileSync(codex, readFileSync(codex, "utf8").replace(/# ccc-managed-mcp servers.*\n/, "").replace(end, '[mcp_servers.added]\ncommand = "mine"\n' + end));
        api.buildMcpConfig(); api.buildMcpConfig();
        const text = readFileSync(codex, "utf8");
        expect(text.match(/\[mcp_servers\.added\]\ncommand = "mine"/g)).toHaveLength(1);
        for (const name of ["host", "device-lab", "chrome-devtools"]) expect(text.split(`[mcp_servers.${name}]`)).toHaveLength(2);
    });
    it("drops a server that the computer lost before CCC named the ones in its block", () => {
        const { codex } = prepare(), end = "# ccc-managed-mcp end";
        atHome({ gone: { command: "npx", args: ["gone"] }, header: { type: "http", url: "https://example.org", headers: { A: "b" } }, changed: { command: "npx" } });
        api.buildMcpConfig();
        const text = readFileSync(codex, "utf8").replace(/# ccc-managed-mcp servers.*\n/, "").replace("http_headers", "headers");
        writeFileSync(codex, text.replace(/(headers = .*\n)/, '$1type = "http"\n').replace(end, '[mcp_servers.changed.env]\nA = "1"\n\n[mcp_servers.added]\ncommand = "mine"\n' + end));
        atHome({});
        api.buildMcpConfig(); api.buildMcpConfig();
        expect(readFileSync(codex, "utf8").match(/(?<=^\[mcp_servers\.)[^\]]+/gm)).toEqual(["changed", "changed.env", "added", "chrome-devtools", "device-lab"]);
    });
    it("keeps what Codex wrote at the end of the file, which is before the last line of the block", () => {
        const { codex } = prepare(), end = "# ccc-managed-mcp end";
        api.buildMcpConfig();
        const added = '[mcp_servers.added]\ncommand = "npx"\n\n[mcp_servers.added.env]\nA = "1"\n\n[projects."/project/x"]\ntrust_level = "trusted"\n';
        writeFileSync(codex, readFileSync(codex, "utf8").replace(end, added + "\n" + end));
        api.buildMcpConfig();
        const once = readFileSync(codex, "utf8");
        for (const line of added.split("\n").filter(Boolean)) expect(once.split(line)).toHaveLength(2);
        expect(once.match(/\[mcp_servers\.host\]/g)).toHaveLength(1);
        api.buildMcpConfig();
        expect(readFileSync(codex, "utf8")).toBe(once);
        // A block of an earlier CCC does not name its servers.
        writeFileSync(codex, once.replace(/# ccc-managed-mcp servers.*\n/, "").replace(end, '[projects."/project/y"]\ntrust_level = "trusted"\n' + end));
        api.buildMcpConfig();
        expect(readFileSync(codex, "utf8")).toContain("/project/y");
        expect(readFileSync(codex, "utf8").match(/\[mcp_servers\.host\]/g)).toHaveLength(1);
    });
    describe.each(["claude", "codex"] as const)("a write of the %s settings that is cut off", which => {
        const own = { claude: '{"projects":{"/project/x":{"history":["much"]}}}', codex: 'model = "gpt-5"\n[projects."/project/x"]\ntrust_level = "trusted"\n' }[which];
        const copies = (file: string) => readdirSync(dirname(file)).filter(name => name.includes("copy"));
        it("leaves the earlier content", () => {
            const file = prepare()[which]; mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, own);
            f.cuts.set(file, 1);
            expect(() => api.buildMcpConfig()).toThrow("disk full");
            expect(readFileSync(file, "utf8").trimEnd()).toBe(own.trimEnd()); expect(copies(file)).toEqual([]);
        });
        it("is undone at the next start if nothing could be written any more", () => {
            const file = prepare()[which]; mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, own);
            f.cuts.set(file, 2);
            expect(() => api.buildMcpConfig()).toThrow("disk full");
            expect(copies(file)).toHaveLength(1);
            if (process.platform !== "win32") expect(statSync(join(dirname(file), copies(file)[0])).mode & 0o777).toBe(0o600);
            // Claude's text can by chance be whole again, because the rest of the file is not cut off first.
            if (which === "claude") writeFileSync(file, "{\"projects\":");
            const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            api.buildMcpConfig();
            const text = readFileSync(file, "utf8");
            expect(text).toContain(which === "claude" ? '"much"' : 'trust_level = "trusted"'); expect(text).toContain("device-lab");
            expect(copies(file)).toEqual([]); expect(warned).toHaveBeenCalledOnce();
            warned.mockRestore();
        });
        it("is undone wherever it stopped, also if the mixture can be read, and what others wrote since stays", () => {
            const file = prepare()[which]; mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, own);
            f.cuts.set(file, 2);
            expect(() => api.buildMcpConfig()).toThrow("disk full");
            const copy = readFileSync(file + ".ccc-copy"), head = copy.indexOf("\n") + 1, before = Buffer.from(own), next = copy.subarray(head + before.length);
            const read = () => readWithCopy(file, 1e6, readFileSync(file, "utf8"), () => true, text => { writeFileSync(file, text); });
            const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            for (let cut = 0; cut < next.length; cut += 7) {
                const mixed = Buffer.concat([next.subarray(0, cut), which === "claude" ? before.subarray(cut) : Buffer.alloc(0)]);
                writeFileSync(file, mixed); writeFileSync(file + ".ccc-copy", copy);
                expect(read().trimEnd()).toBe(own.trimEnd());
            }
            const others = own.replace("/project/x", "/project/other");
            for (const text of [next.toString(), others, others + "\n"]) {
                writeFileSync(file, text); writeFileSync(file + ".ccc-copy", copy);
                expect(read()).toBe(text); expect(readFileSync(file, "utf8")).toBe(text); expect(copies(file)).toEqual([]);
            }
            warned.mockRestore();
        });
        it("does not bring back what is out of date", () => {
            const file = prepare()[which]; mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, own);
            api.buildMcpConfig();
            writeFileSync(file + ".ccc-copy", "old");
            api.buildMcpConfig();
            expect(readFileSync(file, "utf8")).toContain("/project/x"); expect(copies(file)).toEqual([]);
        });
    });
    it("refuses exact container marker with no Codex publication or restoration", () => {
        const { claude, codex } = prepare(); vi.stubEnv("container", "docker"); const restore = vi.fn();
        expect(() => api.buildMcpConfig(undefined, restore)).toThrow("host configuration lock is unavailable");
        expect(restore).not.toHaveBeenCalled(); expect(existsSync(codex)).toBe(false); expect(existsSync(claude)).toBe(false);
    });
    it.each(["null", "1", "true", '"text"'])("keeps Codex bytes after valid Claude scalar %s fails", value => {
        const { claude, codex } = prepare(); writeFileSync(claude, value);
        expect(() => api.buildMcpConfig()).toThrow(TypeError);
        expect(readFileSync(codex, "utf8")).toContain("# ccc-managed-mcp end"); expect(readFileSync(claude, "utf8")).toBe(value);
        expect(existsSync(lockPath())).toBe(false);
    });
    it("preserves successful Codex bytes and raw Claude write failure", () => {
        const { claude, codex } = prepare(); const cause = { code: "EACCES", detail: "Claude" }; f.faults.set(`write:${claude}`, cause);
        let thrown: unknown; try { api.buildMcpConfig(); } catch (error) { thrown = error; }
        expect(thrown).toBe(cause); expect(readFileSync(codex, "utf8")).toContain("# ccc-managed-mcp end"); expect(existsSync(claude)).toBe(false);
        expect(readFileSync(codex, "utf8")).toContain('url = "http://host.docker.internal:9"');
        expect(existsSync(lockPath())).toBe(false);
    });
    it.each(["EACCES", "EPERM", "EIO"])("retains contextual Codex write error and permission-only hint for %s", code => {
        const { claude, codex } = prepare(); f.faults.set(`write:${codex}`, Object.assign(new Error("fixture denied"), { code }));
        let message = ""; try { api.buildMcpConfig(); } catch (error) { message = (error as Error).message; }
        expect(message).toContain(`Unable to write Codex config at ${codex}: fixture denied.`);
        expect(message.includes("sudo chown")).toBe(code !== "EIO" && process.platform !== "win32"); expect(existsSync(claude)).toBe(false); expect(existsSync(lockPath())).toBe(false);
    });

});
