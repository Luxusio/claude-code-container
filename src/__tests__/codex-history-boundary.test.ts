import { afterEach, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runtimePackages } from "../../scripts/workspace-build.mjs";
import { trialHome } from "../../scripts/real-tests/trial-home.cjs";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

it("package assembly removes stale executable history repair artifacts and preserves other runtime files", () => {
    const root = mkdtempSync(join(tmpdir(), "ccc-history-package-boundary-"));
    roots.push(root);
    const put = (path: string, bytes: string) => {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), bytes);
    };
    put("package.json", JSON.stringify({ name: "ccc-history-boundary-fixture", version: "1.0.0", type: "module", files: ["dist/"] }));
    put("dist/index.js", 'export const nativeExit = 1;\n');
    put("dist/codex-launch.js", 'export const retained = true;\n');
    put("dist/unrelated-runtime.cjs", 'module.exports = "preserve";\n');
    for (const name of runtimePackages) {
        put(`packages/${name}/package.json`, JSON.stringify({ name: `@ccc/${name}`, version: "1.0.0", type: "module", exports: "./dist/index.js" }));
        put(`packages/${name}/dist/index.js`, "export {};\n");
        mkdirSync(join(root, "packages", name, "powershell"));
    }
    for (const directory of ["src", "providers", "appium-runtime"]) mkdirSync(join(root, "packages/device-lab", directory));
    const removed = [
        "codex-resume-recovery", "codex-resume-recovery-entry", "codex-resume-recovery-runtime",
        "codex-resume-diagnostics", "codex-resume-metadata", "codex-resume-process",
        "application/tool-session/codex-resume-recovery", "ports/tool-session/codex-resume-recovery",
        "domain/tool-session/codex-resume",
    ].flatMap(module => [".js", ".js.map", ".d.ts", ".d.ts.map"].map(extension => `dist/${module}${extension}`));
    removed.push("dist/codex-resume-runtime.cjs", "dist/codex-resume-runtime.cjs.map");
    for (const file of removed) put(file, "// obsolete executable repair artifact\n");
    const script = fileURLToPath(new URL("../../scripts/workspace-build.mjs", import.meta.url));
    const assembly = spawnSync(process.execPath, ["--input-type=module", "-e", `
        const { assembleWorkspaceRuntime } = await import(process.argv[1]);
        assembleWorkspaceRuntime(process.argv[2]);
    `, pathToFileURL(script).href, root], { cwd: root, encoding: "utf8", timeout: 30_000 });
    expect(assembly.error).toBeUndefined();
    expect(assembly.status, assembly.stderr).toBe(0);
    for (const file of removed) expect(existsSync(join(root, file)), file).toBe(false);
    expect(readFileSync(join(root, "dist/codex-launch.js"), "utf8")).toBe('export const retained = true;\n');
    expect(readFileSync(join(root, "dist/unrelated-runtime.cjs"), "utf8")).toBe('module.exports = "preserve";\n');
    const npmCli = process.env.npm_execpath || join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
    const packed = spawnSync(process.platform === "win32" ? process.execPath : "npm", [
        ...(process.platform === "win32" ? [npmCli] : []),
        "pack", "--dry-run", "--json", "--ignore-scripts", "--cache", join(root, "npm-cache"),
    ], {
        cwd: root, encoding: "utf8", timeout: 120000,
        env: { ...process.env, ...trialHome(root) },
    });
    expect(packed.error).toBeUndefined();
    expect(packed.status, packed.stderr).toBe(0);
    const files = (JSON.parse(packed.stdout) as Array<{ files: Array<{ path: string }> }>)[0].files.map(file => file.path);
    expect(files).toContain("dist/index.js");
    expect(files).toContain("dist/codex-launch.js");
    for (const file of removed) expect(files, file).not.toContain(file);
});
