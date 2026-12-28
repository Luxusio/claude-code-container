import { spawnSync } from "child_process";
import { mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";

const vmPackages = [
    "qemu-system-x86",
    "qemu-utils",
    "ovmf",
    "cpu-checker",
];

function readRepoFile(path: string): string {
    return readFileSync(resolve(process.cwd(), path), "utf-8");
}

describe("container VM image prerequisites", () => {
    it.each(["Dockerfile", "Containerfile"])("%s includes QEMU/KVM userland packages", (path) => {
        const content = readRepoFile(path);

        for (const packageName of vmPackages) {
            expect(content).toContain(packageName);
        }
    });

    it.each(["Dockerfile", "Containerfile"])("%s bakes bundled CCC MCP servers into /opt/ccc/dist", (path) => {
        const content = readRepoFile(path);

        expect(content).toContain("FROM node:24-slim AS mcp-builder");
        expect(content).toContain("npm run build:device-lab-mcp");
        expect(content).toContain("COPY --from=mcp-builder --chown=ccc:ccc /build/dist/device-lab-mcp /opt/ccc/dist/device-lab-mcp");
        expect(content).not.toContain("x11-mcp");
        expect(content).not.toContain("/dist/lab-mcp");
    });

    it.skipIf(process.platform !== "linux").each(["Dockerfile", "Containerfile", "Dockerfile.distribution"])("%s lets every user add browsers, and nobody change its Chromium", (path) => {
        const [, copy, run] = /^(COPY --from=chromium-dl.*)\n(?:#.*\n)*RUN ((?:.*\\\n)*.*)$/m.exec(readRepoFile(path))!;
        // Playwright deletes a browser that no project names if the files belong to the user.
        expect(copy).toBe("COPY --from=chromium-dl /opt/browsers /opt/browsers");
        const root = mkdtempSync(join(tmpdir(), "ccc-browsers-"));
        try {
            const browsers = join(root, "browsers"), chrome = join(browsers, "chromium-1/chrome-linux/chrome"), link = join(root, "chromium");
            mkdirSync(join(chrome, ".."), { recursive: true });
            mkdirSync(join(browsers, ".links"));
            writeFileSync(chrome, "");
            const mode = (file: string) => (statSync(file).mode & 0o7777).toString(8), kept = [chrome, join(browsers, "chromium-1")], before = kept.map(mode);
            const script = run.replaceAll("/opt/browsers", browsers).replaceAll("/usr/bin/chromium", link);
            expect(spawnSync("/bin/sh", ["-c", script], { encoding: "utf-8" })).toMatchObject({ status: 0, stderr: "" });
            expect(readlinkSync(link)).toBe(chrome);
            // Any numeric UID: a derived image can give ccc another one.
            for (const shared of [browsers, join(browsers, ".links")]) expect(mode(shared)).toBe("1777");
            expect(kept.map(mode)).toEqual(before);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    it.each(["Dockerfile", "Containerfile"])("%s keeps current-display and clipboard dependencies", (path) => {
        const content = readRepoFile(path);
        for (const dependency of ["xvfb", "xdotool", "scrot", "ccc-x11-bridge"]) {
            expect(content).toContain(dependency);
        }
    });
});
