import { describe, expect, it } from "vitest";
import { execFile, spawnSync } from "child_process";
import { createServer } from "http";
import type { AddressInfo } from "net";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { fileURLToPath } from "url";

const shimsDir = fileURLToPath(new URL("../../scripts/clipboard-shims/", import.meta.url));
const shims = [
    { name: "xclip", args: ["-selection", "clipboard", "-o"] },
    { name: "xsel", args: ["--clipboard", "--output"] },
    { name: "wl-paste", args: [] },
    { name: "wl-copy", args: [] },
    { name: "pbpaste", args: [] },
];

const records = [
    { state: "readable", record: "43123:mounted-file-token" },
    { state: "unreadable", record: "43123:mounted-file-token" },
    { state: "missing" },
    { state: "a directory" },
    ...["", "43123", "0:token", "65536:token", "999999999999:token", "abc:token", "43123:", "43123:bad token", "43123:token:extra", "43123:token\n43124:other", "43123:token\r"].map(record => ({ state: `invalid ${JSON.stringify(record)}`, record })),
];
const cases = ["clipboard.invalid", "172.28.96.1", "[fd00::1]"].flatMap(host => records.map(record => ({ ...record, host })));

describe.skipIf(process.platform === "win32").each(shims)("$name mounted clipboard endpoint", ({ name, args }) => {
    it.each(cases)("keeps URL and auth paired for $host when the port file is $state", ({ state, record, host }) => {
        const directory = mkdtempSync(join(tmpdir(), "ccc-clipboard-shim-"));
        const portFile = join(directory, "clipboard.port");
        const captureFile = join(directory, "authorization");
        const shimFile = join(directory, name);
        // Root can read mode-000 files, so run its fixture as an unprivileged UID.
        const identity = process.getuid?.() === 0 ? { uid: 65534, gid: 65534 } : {};
        if (identity.uid !== undefined) chmodSync(directory, 0o777);
        try {
            const source = readFileSync(join(shimsDir, name), "utf-8");
            expect(source).toContain("/run/ccc/clipboard.port");
            const isolated = source.replaceAll("/run/ccc/clipboard.port", '"$CCC_TEST_PORT_FILE"');
            expect(isolated).not.toContain("/run/ccc/clipboard.port");
            writeFileSync(shimFile, isolated);
            chmodSync(shimFile, 0o644);
            if (state === "a directory") {
                mkdirSync(portFile);
            } else if (state !== "missing") {
                writeFileSync(portFile, record!, { mode: 0o644 });
                chmodSync(portFile, state === "unreadable" ? 0o000 : 0o644);
            }

            // Observe actual outgoing curl arguments; no request reaches the network.
            writeFileSync(join(directory, "curl"), `#!/bin/sh
printf '%s\\n' "$@" > "$CCC_TEST_AUTH_CAPTURE"
case "$*" in *http_code*) /bin/cat >/dev/null; printf '200';; *)
    while [ "$#" -gt 0 ] && [ "$1" != -o ]; do shift; done
    if [ "$#" -gt 1 ]; then exec > "$2"; fi
    printf 'fixture clipboard text';; esac
`, { mode: 0o755 });
            chmodSync(join(directory, "curl"), 0o755);

            const options = {
                cwd: directory,
                encoding: "utf-8" as const,
                env: {
                    ...process.env,
                    PATH: `${directory}:/usr/bin:/bin`,
                    ENV: "",
                    BASH_ENV: "",
                    CCC_CLIPBOARD_URL: `http://${host}:42000`,
                    CCC_CLIPBOARD_TOKEN: "current-session-token",
                    CCC_CLIPBOARD_GENERATION: "",
                    CCC_TEST_PORT_FILE: portFile,
                    CCC_TEST_AUTH_CAPTURE: captureFile,
                },
                timeout: 1000,
                ...identity,
            };
            if (state === "unreadable") {
                expect(existsSync(portFile)).toBe(true);
                const unreadable = spawnSync("/bin/sh", ["-c", '[ ! -r "$CCC_TEST_PORT_FILE" ]'], options);
                expect(unreadable.error).toBeUndefined();
                expect(unreadable.status).toBe(0);
            }

            const result = spawnSync("/bin/sh", [shimFile, ...args], {
                ...options,
                ...(name === "wl-copy" ? { input: "copy fixture input" } : {}),
            });
            expect(result.error).toBeUndefined();
            expect(result.status).toBe(0);
            expect(result.stderr).toBe("");
            const token = state === "readable" ? "mounted-file-token" : "current-session-token";
            expect(readFileSync(captureFile, "utf-8").split("\n")).toContain(`Authorization: Bearer ${token}`);
            expect(readFileSync(captureFile, "utf-8").split("\n")).toContain(`http://${host}:${state === "readable" ? "43123" : "42000"}/clipboard/text`);
            expect(result.stdout).toBe(name === "wl-copy" ? "" : "fixture clipboard text");
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    });
});

it.runIf(process.platform === "linux")("reaches the clipboard server past the proxy of the user", async () => {
    const seen: string[] = [], server = createServer((request, response) => {
        seen.push(`${request.method} ${request.url}`);
        response.statusCode = request.url === "/host/open-url" ? 204 : 200;
        request.resume().on("end", () => response.end(request.url === "/health" ? '{"valid":true}' : "text"));
    });
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`, proxy = "http://127.0.0.1:1";
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, http_proxy: proxy, all_proxy: proxy, CCC_CLIPBOARD_URL: url, CCC_CLIPBOARD_TOKEN: "t", CCC_CLIPBOARD_GENERATION: "0123456789ab" };
    const run = (file: string, args: string[], input = "") => new Promise<string | undefined>(done => {
        const child = execFile(file, args, { env, timeout: 10000 }, error => { done(error ? `${args.join(" ")}: ${error.message}` : undefined); });
        child.stdin!.on("error", () => undefined).end(input);
    });
    const directory = mkdtempSync(join(tmpdir(), "ccc-clipboard-proxy-"));
    try {
        for (const { name, args } of [...shims, { name: "xclip", args: ["-selection", "clipboard", "-t", "image/png", "-o"] }, { name: "wl-paste", args: ["-t", "image/png"] },
            { name: "xclip", args: ["-selection", "clipboard"] }, { name: "xsel", args: ["--clipboard", "--input"] }, { name: "ccc-open-url", args: ["https://example.com"] }])
            expect(await run("/bin/sh", [join(shimsDir, name), ...args], "copied")).toBeUndefined();
        const bridge = join(shimsDir, "../ccc-x11-bridge");
        expect(await run("bash", ["-c", 'source "$1"; bridge_tmp=$2 url=$CCC_CLIPBOARD_URL token=t host_marker=1; printf x > "$2/local"; '
            + 'bridge_endpoint_answers "$url" t && bridge_http_get text "$2/out" && bridge_upload_local && bridge_wait_for_change', "test", bridge, directory])).toBeUndefined();
        expect(seen).toHaveLength(shims.length + 9);
    } finally {
        server.close(); server.closeAllConnections();
        rmSync(directory, { recursive: true, force: true });
    }
});
