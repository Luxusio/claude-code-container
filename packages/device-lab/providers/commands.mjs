import { batchInvocation, quoteBatchArgument } from "@ccc/device-lab/windows-batch.js";
import { deviceProgram } from "@ccc/device-lab/program-search.js";
import { spawnSync } from "child_process";
import { existsSync } from "fs";
import { join } from "path";
import { DISPLAY, PACKAGE_ROOT } from "./context.mjs";
import { hiddenWindowsPowerShellArgs } from "./state/windows-system-powershell.mjs";

export const DEVICE_COMMAND_TIMEOUT_MS = 120_000;
export const DEVICE_COMMAND_MAX_TIMEOUT_MS = 600_000;
export const DEVICE_COMMAND_MAX_BUFFER_BYTES = 8 * 1024 * 1024;
export const DEVICE_COMMAND_MAX_BUFFER_LIMIT_BYTES = 64 * 1024 * 1024;

function boundedPositiveInteger(value, fallback, maximum) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
    return Math.min(Math.max(1, Math.trunc(parsed)), maximum);
}

function textCommandOptions(options = {}) {
    return {
        encoding: "utf-8",
        env: { ...process.env, DISPLAY, ...(options.env || {}) },
        timeout: boundedPositiveInteger(options.timeout, DEVICE_COMMAND_TIMEOUT_MS, DEVICE_COMMAND_MAX_TIMEOUT_MS),
        maxBuffer: boundedPositiveInteger(options.maxBuffer, DEVICE_COMMAND_MAX_BUFFER_BYTES, DEVICE_COMMAND_MAX_BUFFER_LIMIT_BYTES),
        windowsHide: true,
    };
}

function spawnInvocation(cmd, args = []) {
    if (process.platform === "win32" && /^(?:powershell|pwsh)(?:\.exe)?$/i.test(String(cmd).split(/[\\/]/).at(-1) || "")) {
        return { cmd, args: hiddenWindowsPowerShellArgs(args) };
    }
    if (process.platform === "win32" && /\.(bat|cmd)$/i.test(String(cmd))) {
        const { executable, args: line, windowsVerbatimArguments } = batchInvocation(String(cmd), args.map(String));
        return { cmd: executable, args: line, windowsVerbatimArguments };
    }
    return { cmd, args };
}

export { quoteBatchArgument };

/** adb puts these behind one another with a space, and the shell of the device reads the result. So each argument says itself where it ends.
 * @param {...unknown} args */
export function deviceShell(...args) {
    return ["shell", ...args.map(arg => {
        const text = String(arg);
        return /^[\w@%+=:,./\u0080-\uffff-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;
    })];
}

/** Every `input` command takes a while to start, so the second one starts before the first one is done.
 * @param {{x:unknown,y:unknown}} point */
export function androidDoubleTap(point) {
    const tap = deviceShell("input", "tap", point.x, point.y).slice(1).join(" ");
    return ["shell", `${tap} & first=$!; sleep 0.1; ${tap} && wait $first`];
}

/** `input text` reads %s as a space, so a %s of the text itself is typed in two commands. @param {string} text */
export function androidTypeText(text) {
    return ["shell", text.split(/(?<=%)(?=s)/).map(part => deviceShell("input", "text", part.replace(/\s/g, "%s")).slice(1).join(" ")).join(" && ")];
}

export function run(cmd, args, options = {}) {
    const invocation = spawnInvocation(cmd, args);
    return spawnSync(invocation.cmd, invocation.args, { ...textCommandOptions(options), windowsVerbatimArguments: invocation.windowsVerbatimArguments });
}

export function runWithTimeout(cmd, args, timeoutMs, options = {}) {
    const invocation = spawnInvocation(cmd, args);
    return spawnSync(invocation.cmd, invocation.args, { ...textCommandOptions({ ...options, timeout: timeoutMs }), windowsVerbatimArguments: invocation.windowsVerbatimArguments });
}

export function runWithInput(cmd, args, input, options = {}) {
    const invocation = spawnInvocation(cmd, args);
    return spawnSync(invocation.cmd, invocation.args, {
        windowsVerbatimArguments: invocation.windowsVerbatimArguments,
        ...textCommandOptions(options),
        input,
    });
}

export function runBuffer(cmd, args, options = {}) {
    const invocation = spawnInvocation(cmd, args);
    return spawnSync(invocation.cmd, invocation.args, {
        windowsVerbatimArguments: invocation.windowsVerbatimArguments,
        env: { ...process.env, DISPLAY },
        timeout: boundedPositiveInteger(options.timeout, DEVICE_COMMAND_TIMEOUT_MS, DEVICE_COMMAND_MAX_TIMEOUT_MS),
        maxBuffer: boundedPositiveInteger(options.maxBuffer, DEVICE_COMMAND_MAX_BUFFER_BYTES, DEVICE_COMMAND_MAX_BUFFER_LIMIT_BYTES),
        windowsHide: true,
    });
}

export function commandPath(command) {
    return typeof command === "string" ? deviceProgram(command) : null;
}

export function localBinPath(command) {
    const candidates = [
        join(PACKAGE_ROOT, "node_modules/.bin", command),
        join(PACKAGE_ROOT, "appium-runtime/node_modules/.bin", command),
    ];
    return candidates.find((candidate) => existsSync(candidate)) || null;
}
