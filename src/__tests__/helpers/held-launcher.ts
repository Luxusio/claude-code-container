import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, vi } from "vitest";

const quoted = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;

/** A launcher that runs a Node program in its own place, as `env` and `xcrun` do, but not before the test allows it. */
export function heldLauncher(directory: string, name: string, program: string) {
    const executable = join(directory, name);
    const source = join(directory, `${name}.cjs`);
    const released = join(directory, `${name}.released`);
    const running = join(directory, `${name}.running`);
    writeFileSync(source, `${program}\nrequire("node:fs").writeFileSync(${JSON.stringify(running)}, "");\n`);
    writeFileSync(executable, [
        "#!/bin/sh",
        `while [ ! -e ${quoted(released)} ]; do sleep 0.05; done`,
        `exec ${quoted(process.execPath)} ${quoted(source)} "$@"`,
        "",
    ].join("\n"));
    chmodSync(executable, 0o755);
    return {
        executable,
        /** Returns once the final program runs. */
        async release() {
            expect(existsSync(running)).toBe(false);
            writeFileSync(released, "");
            await vi.waitFor(() => expect(existsSync(running)).toBe(true));
        },
    };
}
