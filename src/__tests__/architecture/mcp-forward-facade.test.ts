import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fileSymlinkOrSkip } from "../helpers/file-symlink-fixture.js";

const f = vi.hoisted(() => ({ home: "", faults: new Map<string, unknown>(), writes: [] as string[] }));
vi.mock("os", async original => ({ ...await original<typeof import("os")>(), homedir: () => f.home }));
vi.mock("fs", async original => {
    const actual = await original<typeof import("fs")>();
    function fail(name: string, path: unknown) { const key = `${name}:${String(path)}`; if (f.faults.has(key)) throw f.faults.get(key); }
    return { ...actual,
        existsSync: (path: import("fs").PathLike) => { fail("exists", path); return actual.existsSync(path); },
        mkdirSync: ((path: import("fs").PathLike, options: import("fs").MakeDirectoryOptions) => { fail("mkdir", path); return actual.mkdirSync(path, options); }) as typeof actual.mkdirSync,
        readFileSync: ((path: import("fs").PathOrFileDescriptor, options: unknown) => { fail("read", path); return actual.readFileSync(path, options as BufferEncoding); }) as typeof actual.readFileSync,
        writeFileSync: ((path: import("fs").PathOrFileDescriptor, data: string, options: unknown) => { fail("write", path); f.writes.push(String(path)); return actual.writeFileSync(path, data, options as import("fs").WriteFileOptions); }) as typeof actual.writeFileSync,
    };
});

vi.mock("@ccc/safe-files", async original => {
    const actual = await original<typeof import("@ccc/safe-files")>();
    return { ...actual, overwriteBelow: (root: string, name: string, ...rest: [string]) => {
        const path = join(root, name), key = `write:${path}`;
        if (f.faults.has(key)) throw f.faults.get(key);
        f.writes.push(path);
        actual.overwriteBelow(root, name, ...rest);
    } };
});

let api: typeof import("../../mcp-forward.js");
let utils: typeof import("../../utils.js");
let layout: typeof import("../../home-layout.js");
beforeEach(async () => {
    f.home = mkdtempSync(join(tmpdir(), "ccc-mcp-native-")); f.faults.clear(); f.writes = [];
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
        expect(statSync(codex).ino).toBe(inode); expect(f.writes).not.toContain(codex); expect(f.writes).toContain(claude);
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
        expect(message.includes("sudo chown")).toBe(code !== "EIO"); expect(existsSync(claude)).toBe(false); expect(existsSync(lockPath())).toBe(false);
    });

});
