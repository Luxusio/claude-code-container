import { execFile, spawnSync, type ChildProcess } from "child_process";
import { createHash } from "crypto";
import { promises as fs, readFileSync } from "fs";
import { canonicalWindowsPowerShellPath, canonicalWindowsPowerShellPathAsync, hiddenWindowsPowerShellArgs, windowsStartTokenExpression } from "./windows-system-powershell.js";

export type DeviceRuntimeProcessIdentity = {
    pid: number;
    startToken: string;
    commandHash: string;
    /** Only in what a process records about itself: the same facts in a fixed locale and
     *  time zone. `ps` words the other two in those of its caller, so a live process
     *  looked like a different one to a caller with other settings. */
    stable?: string;
};

export type DeviceRuntimeProcessObservation = {
    status: "match" | "mismatch" | "exited" | "unavailable";
    current: DeviceRuntimeProcessIdentity | null;
    liveness?: "alive" | "exited" | "unknown";
};

type ProcessIdentityOptions = {
    platform?: NodeJS.Platform;
    remainingMs?: () => number;
    readIdentity?: (pid: number) => DeviceRuntimeProcessIdentity | null;
    probeLiveness?: (pid: number) => "alive" | "exited" | "unknown";
    kill?: (pid: number, signal: NodeJS.Signals) => void;
    /** Whether a thread of this process still holds the expected process as its child. */
    childHeld?: () => boolean;
};

export type ProcessIdentityAsyncOptions = Omit<ProcessIdentityOptions, "readIdentity"> & {
    readIdentity?: (pid: number) => DeviceRuntimeProcessIdentity | null | PromiseLike<DeviceRuntimeProcessIdentity | null>;
};

function validPid(pid: unknown): pid is number {
    return typeof pid === "number" && Number.isInteger(pid) && pid > 0;
}

function processIdentityProbeTimeoutMs(remainingMs?: () => number): number {
    if (!remainingMs) return 5000;
    const remaining = remainingMs();
    return Number.isFinite(remaining) && remaining >= 1 ? Math.min(5000, Math.floor(remaining)) : 0;
}

function linuxProcessStartToken(pid: number, remainingMs?: () => number): string | null {
    if (!processIdentityProbeTimeoutMs(remainingMs)) return null;
    try {
        return parseLinuxProcessStartToken(readFileSync(`/proc/${pid}/stat`, "utf8"));
    } catch {
        return null;
    }
}

function parseLinuxProcessStartToken(stat: string): string | null {
    const close = stat.lastIndexOf(")");
    if (close < 0) return null;
    const fields = stat.slice(close + 1).trim().split(/\s+/);
    return fields[19] ? `linux:${fields[19]}` : null;
}

function linuxCommandLine(command: Buffer): string {
    return command.toString("utf8").split("\0").filter(Boolean).join(" ");
}

function psExecutable(platform: NodeJS.Platform): string {
    return platform === "darwin" ? "/bin/ps" : "ps";
}

function psArgs(pid: number, field: "lstart=" | "command="): string[] {
    return ["-p", String(pid), "-o", field];
}

function identityProbeOptions(timeout: number) {
    return { encoding: "utf8" as const, timeout, killSignal: "SIGKILL" as const, windowsHide: true };
}

/** A normal user may not ask a service or an elevated program for its start. Windows still lists when it was made, to the microsecond. */
const windowsListedStart = (row: string) => `${row}.CreationDate.ToUniversalTime().ToString('o')`;
function windowsProcessStartScript(pid: number): string {
    return `$P = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($P) { $S = try { ${windowsStartTokenExpression("$P")} } catch { $null }; `
        + `if (-not $S) { $C = Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}' -ErrorAction SilentlyContinue; if ($C.CreationDate) { $S = ${windowsListedStart("$C")} } }; [Console]::Out.Write($S) }`;
}

function windowsProcessStartToken(pid: number, remainingMs?: () => number): string | null {
    if (ownOnWindows && isOwnOnWindows(pid)) return ownOnWindows.startToken;
    const powershell = canonicalWindowsPowerShellPath();
    if (!powershell) return null;
    const script = windowsProcessStartScript(pid);
    const timeout = processIdentityProbeTimeoutMs(remainingMs);
    if (!timeout) return null;
    const result = spawnSync(powershell, hiddenWindowsPowerShellArgs(["-NoProfile", "-NonInteractive", "-Command", script]), identityProbeOptions(timeout));
    const value = result.status === 0 ? result.stdout?.trim() : "";
    return value ? `windows:${value}` : null;
}

function psProcessStartToken(pid: number, platform: NodeJS.Platform, remainingMs?: () => number): string | null {
    const executable = psExecutable(platform);
    const timeout = processIdentityProbeTimeoutMs(remainingMs);
    if (!timeout) return null;
    const result = spawnSync(executable, psArgs(pid, "lstart="), identityProbeOptions(timeout));
    const value = result.status === 0 ? result.stdout?.trim() : "";
    return value ? `ps:${value}` : null;
}

export function readDeviceRuntimeProcessStartToken(pid: unknown, options: Pick<ProcessIdentityOptions, "platform" | "remainingMs"> = {}): string | null {
    if (!validPid(pid) || !processIdentityProbeTimeoutMs(options.remainingMs)) return null;
    const platform = options.platform || process.platform;
    const token = platform === "linux" ? linuxProcessStartToken(pid, options.remainingMs)
        : platform === "win32" ? windowsProcessStartToken(pid, options.remainingMs)
            : psProcessStartToken(pid, platform, options.remainingMs);
    return token && processIdentityProbeTimeoutMs(options.remainingMs) ? token : null;
}

function identity(pid: number, startToken: string | null, commandLine: string | null): DeviceRuntimeProcessIdentity | null {
    if (!startToken || !commandLine) return null;
    return {
        pid,
        startToken,
        commandHash: createHash("sha256").update(commandLine).digest("hex"),
    };
}

function linuxProcessIdentity(pid: number, remainingMs?: () => number): DeviceRuntimeProcessIdentity | null {
    try {
        const command = linuxCommandLine(readFileSync(`/proc/${pid}/cmdline`));
        return identity(pid, linuxProcessStartToken(pid, remainingMs), command);
    } catch {
        return null;
    }
}

function windowsProcessIdentity(pid: number, remainingMs?: () => number): DeviceRuntimeProcessIdentity | null {
    const powershell = canonicalWindowsPowerShellPath();
    if (!powershell) return null;
    const script = windowsProcessIdentityScript(pid);
    const timeout = processIdentityProbeTimeoutMs(remainingMs);
    if (!timeout) return null;
    const result = spawnSync(powershell, hiddenWindowsPowerShellArgs(["-NoProfile", "-NonInteractive", "-Command", script]), identityProbeOptions(timeout));
    if (result.status !== 0 || !result.stdout?.trim()) return null;
    return parseWindowsProcessIdentity(pid, result.stdout);
}

function windowsProcessIdentityScript(pid: number): string {
    return `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $P = Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}' -ErrorAction SilentlyContinue; $H = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($P -and $H) { $S = try { ${windowsStartTokenExpression("$H")} } catch { $null }; $R = @{ startToken = $S; commandLine = [string]$P.CommandLine }; if (-not $S -or -not $P.CommandLine) { $R = @{ listed = ${windowsListedStart("$P")} } }; [pscustomobject]$R | ConvertTo-Json -Compress }`;
}

export const windowsProcessIdentityScriptForTest = windowsProcessIdentityScript;

/** In the place of the command of a process that this user may not look into. It equals no recorded one. */
const unreadable = "unreadable";
/** A process that denies the look is another one if it began at another time. If the times agree, it may be the expected one, started by an administrator. */
const mayBeExpected = (expected: unknown, current: DeviceRuntimeProcessIdentity) => {
    const start = (expected as Partial<DeviceRuntimeProcessIdentity> | null | undefined)?.startToken, exact = "windows:2026-01-01T00:00:00.000000".length;
    return typeof start !== "string" || start.slice(0, exact) === current.startToken.slice(0, exact);
};

function parseWindowsProcessIdentity(pid: number, output: string): DeviceRuntimeProcessIdentity | null {
    try {
        const parsed = JSON.parse(output) as { startToken?: unknown; commandLine?: unknown; listed?: unknown };
        if (typeof parsed.listed === "string") return { pid, startToken: `windows:${parsed.listed.trim()}`, commandHash: unreadable };
        return identity(
            pid,
            // Trimmed like the standalone reader trims its stdout. Nothing `o` emits can carry
            // whitespace, so this bites nothing today — but the two paths normalising
            // differently is how a harmless script edit becomes a token mismatch.
            typeof parsed.startToken === "string" ? `windows:${parsed.startToken.trim()}` : null,
            typeof parsed.commandLine === "string" ? parsed.commandLine : null,
        );
    } catch {
        return null;
    }
}

async function windowsProcessIdentityAsync(pid: number, remainingMs?: () => number): Promise<DeviceRuntimeProcessIdentity | null> {
    const powershell = await canonicalWindowsPowerShellPathAsync();
    if (!powershell) return null;
    const output = await execFileText(powershell,
        hiddenWindowsPowerShellArgs(["-NoProfile", "-NonInteractive", "-Command", windowsProcessIdentityScript(pid)]), remainingMs);
    return output ? parseWindowsProcessIdentity(pid, output) : null;
}

const stablePsEnvironment = { LC_ALL: "C", TZ: "UTC" };
const stablePsArgs = (pid: number) => ["-p", String(pid), "-o", "lstart=", "-o", "command=", "-ww"];
const factsHash = (output: string | undefined) => output?.trim() ? createHash("sha256").update(output.trim()).digest("hex") : undefined;

function stableProcessFacts(pid: number, remainingMs?: () => number): string | undefined {
    const timeout = processIdentityProbeTimeoutMs(remainingMs);
    if (process.platform !== "darwin" || !timeout) return undefined;
    const result = spawnSync("/bin/ps", stablePsArgs(pid), { ...identityProbeOptions(timeout), env: stablePsEnvironment });
    return result.status === 0 ? factsHash(result.stdout) : undefined;
}

// Read again until it succeeds: a record without it cannot be recognised from another locale.
let ownFacts: string | undefined;
/** Adds `stable` to the identity of this process. Others stay as they are. */
export function withOwnFacts(identity: DeviceRuntimeProcessIdentity | null, remainingMs?: () => number): DeviceRuntimeProcessIdentity | null {
    if (!identity || identity.pid !== process.pid) return identity;
    ownFacts ??= stableProcessFacts(process.pid, remainingMs);
    return ownFacts ? { ...identity, stable: ownFacts } : identity;
}
export async function withOwnFactsAsync(identity: DeviceRuntimeProcessIdentity | null, remainingMs?: () => number): Promise<DeviceRuntimeProcessIdentity | null> {
    if (!identity || identity.pid !== process.pid || process.platform !== "darwin") return identity;
    ownFacts ??= factsHash(await execFileText("/bin/ps", stablePsArgs(process.pid), remainingMs, stablePsEnvironment));
    return ownFacts ? { ...identity, stable: ownFacts } : identity;
}

/** macOS still lists a process that exits or waits for its parent, with another command line than before. */
export function deviceRuntimeProcessHasEnded(pid: number, remainingMs?: () => number): boolean {
    const timeout = processIdentityProbeTimeoutMs(remainingMs);
    if (process.platform !== "darwin" || !timeout) return false;
    const state = spawnSync("/bin/ps", ["-p", String(pid), "-o", "stat="], identityProbeOptions(timeout));
    return state.status === 0 ? /[ZE]/.test(state.stdout) : probeDeviceRuntimeProcessLiveness(pid) === "exited";
}

type OwnChild = Pick<ChildProcess, "pid" | "exitCode" | "signalCode" | "once">;
/** `seen` has every program that was observed in the place of this child, so a record of any of them is its own. */
const ownChildren = new Map<number, { child: OwnChild; seen: DeviceRuntimeProcessIdentity[] }>();

/** Keeps what was recorded about a child of this process until it exits. A launcher such as
 *  `env` or `xcrun` runs the final program in its own place: same process, other command line. */
export function rememberOwnChild(child: OwnChild, identity: DeviceRuntimeProcessIdentity): void {
    if (child.pid !== identity.pid) return;
    const entry = { child, seen: [identity] };
    ownChildren.set(identity.pid, entry);
    child.once("exit", () => {
        if (ownChildren.get(identity.pid) === entry) ownChildren.delete(identity.pid);
    });
}

/** The system gives the PID of a child to no other process before its parent has seen the exit. */
function isOwnChildAfterLauncher(expected: unknown, current: DeviceRuntimeProcessIdentity): boolean {
    const entry = ownChildren.get(current.pid);
    if (!entry || entry.child.exitCode !== null || entry.child.signalCode !== null) return false;
    if (!sameDeviceRuntimeProcessStart(entry.seen[0], current)) return false;
    if (!entry.seen.some(identity => deviceRuntimeProcessIdentityMatches(identity, expected))) return false;
    if (!entry.seen.some(identity => deviceRuntimeProcessIdentityMatches(identity, current))) entry.seen.push(current);
    return true;
}

/** Second look before a recorded process is taken for a different one. */
function secondLook(expected: unknown, pid: number, facts: string | undefined): "same" | "different" | "unknown" {
    const record = expected as Partial<DeviceRuntimeProcessIdentity> | null;
    if (record?.pid !== pid || typeof record.stable !== "string") return "different";
    return facts === undefined ? "unknown" : facts === record.stable ? "same" : "different";
}
const recordedFacts = (expected: unknown) => typeof (expected as Partial<DeviceRuntimeProcessIdentity> | null)?.stable === "string";

/** For lock records: `unavailable` keeps a lock whose holder could not be looked at. */
export async function compareDeviceRuntimeProcess(expected: unknown, current: unknown, remainingMs?: () => number): Promise<"match" | "mismatch" | "unavailable"> {
    if (deviceRuntimeProcessIdentityMatches(expected, current)) return "match";
    const pid = (current as { pid?: unknown } | null)?.pid;
    if (!validPid(pid) || !recordedFacts(expected)) return "mismatch";
    const look = secondLook(expected, pid, factsHash(await execFileText("/bin/ps", stablePsArgs(pid), remainingMs, stablePsEnvironment)));
    return look === "same" ? "match" : look === "different" ? "mismatch" : "unavailable";
}

function psProcessIdentity(pid: number, platform: NodeJS.Platform, remainingMs?: () => number): DeviceRuntimeProcessIdentity | null {
    const executable = psExecutable(platform);
    const timeout = processIdentityProbeTimeoutMs(remainingMs);
    if (!timeout) return null;
    const command = spawnSync(executable, psArgs(pid, "command="), identityProbeOptions(timeout));
    const commandLine = command.status === 0 ? command.stdout?.trim() : "";
    return identity(pid, psProcessStartToken(pid, platform, remainingMs), commandLine || null);
}

function execFileText(executable: string, args: string[], remainingMs?: () => number, env?: NodeJS.ProcessEnv): Promise<string> {
    const timeout = processIdentityProbeTimeoutMs(remainingMs);
    if (!timeout) return Promise.resolve("");
    return new Promise((resolve) => {
        execFile(executable, args, {
            ...identityProbeOptions(timeout),
            maxBuffer: 64 * 1024,
            ...(env ? { env } : {}),
        }, (error, stdout) => resolve(error ? "" : stdout?.trim() || ""));
    });
}

async function psProcessIdentityAsync(pid: number, platform: NodeJS.Platform, remainingMs?: () => number): Promise<DeviceRuntimeProcessIdentity | null> {
    const executable = psExecutable(platform);
    const commandLine = await execFileText(executable, psArgs(pid, "command="), remainingMs);
    const startToken = await execFileText(executable, psArgs(pid, "lstart="), remainingMs);
    return identity(pid, startToken ? `ps:${startToken}` : null, commandLine || null);
}

async function linuxProcessIdentityAsync(pid: number, remainingMs?: () => number): Promise<DeviceRuntimeProcessIdentity | null> {
    try {
        const command = linuxCommandLine(await fs.readFile(`/proc/${pid}/cmdline`));
        if (!processIdentityProbeTimeoutMs(remainingMs)) return null;
        const stat = await fs.readFile(`/proc/${pid}/stat`, "utf8");
        return identity(pid, parseLinuxProcessStartToken(stat), command);
    } catch {
        return null;
    }
}

/** Of this process itself. Windows never runs another program in its place, so one look is enough for as long as it lives.
 *  Every look starts a PowerShell, and whoever waits for a lock would pay for it out of that time. */
let ownOnWindows: DeviceRuntimeProcessIdentity | undefined;
const isOwnOnWindows = (pid: number) => pid === process.pid && process.platform === "win32";
function keepOwn(current: DeviceRuntimeProcessIdentity | null): DeviceRuntimeProcessIdentity | null {
    if (current && isOwnOnWindows(current.pid) && current.commandHash !== unreadable) ownOnWindows = { ...current };
    return current;
}

function readNativeDeviceRuntimeProcessIdentity(pid: unknown, options: ProcessIdentityOptions): DeviceRuntimeProcessIdentity | null {
    if (!validPid(pid) || !processIdentityProbeTimeoutMs(options.remainingMs)) return null;
    const platform = options.platform || process.platform;
    return platform === "linux" ? linuxProcessIdentity(pid, options.remainingMs)
        : platform === "win32" ? ownOnWindows && isOwnOnWindows(pid) ? { ...ownOnWindows } : keepOwn(windowsProcessIdentity(pid, options.remainingMs))
            : psProcessIdentity(pid, platform, options.remainingMs);
}

export function readDeviceRuntimeProcessIdentity(pid: unknown, options: ProcessIdentityOptions = {}): DeviceRuntimeProcessIdentity | null {
    const current = readNativeDeviceRuntimeProcessIdentity(pid, options);
    return current && processIdentityProbeTimeoutMs(options.remainingMs) ? current : null;
}

async function readNativeDeviceRuntimeProcessIdentityAsync(pid: number, options: ProcessIdentityAsyncOptions): Promise<DeviceRuntimeProcessIdentity | null> {
    const platform = options.platform || process.platform;
    return platform === "linux" ? linuxProcessIdentityAsync(pid, options.remainingMs)
        : platform === "win32" ? ownOnWindows && isOwnOnWindows(pid) ? { ...ownOnWindows } : keepOwn(await windowsProcessIdentityAsync(pid, options.remainingMs))
            : psProcessIdentityAsync(pid, platform, options.remainingMs);
}

export async function readDeviceRuntimeProcessIdentityAsync(pid: unknown, options: ProcessIdentityAsyncOptions = {}): Promise<DeviceRuntimeProcessIdentity | null> {
    if (!validPid(pid) || !processIdentityProbeTimeoutMs(options.remainingMs)) return null;
    const current = await (options.readIdentity || ((value: number) => readNativeDeviceRuntimeProcessIdentityAsync(value, options)))(pid);
    return current && processIdentityProbeTimeoutMs(options.remainingMs) ? current : null;
}

/** What this process stores about itself for others to recognise it by, see `stable`. */
export function ownProcessRecord(remainingMs?: () => number): DeviceRuntimeProcessIdentity | null {
    let own = readDeviceRuntimeProcessIdentity(process.pid, { remainingMs });
    // Right after the login or below a virus scanner the first PowerShell can take longer than it may.
    for (let tries = 0; !own && process.platform === "win32" && tries < 2 && processIdentityProbeTimeoutMs(remainingMs); tries++) own = readDeviceRuntimeProcessIdentity(process.pid, { remainingMs });
    const current = withOwnFacts(own, remainingMs);
    return current && processIdentityProbeTimeoutMs(remainingMs) ? current : null;
}

/** Same PID and start, whatever program runs. Alone this proves neither the same process, as the start
 *  can be as coarse as a second, nor a different one, as a launcher runs the final program in its place. */
export function sameDeviceRuntimeProcessStart(expected: unknown, current: unknown): boolean {
    const expectedIdentity = expected as Partial<DeviceRuntimeProcessIdentity> | null | undefined;
    const currentIdentity = current as Partial<DeviceRuntimeProcessIdentity> | null | undefined;
    return validPid(expectedIdentity?.pid)
        && expectedIdentity.pid === currentIdentity?.pid
        && typeof expectedIdentity.startToken === "string"
        && expectedIdentity.startToken === currentIdentity.startToken;
}

export function deviceRuntimeProcessIdentityMatches(expected: unknown, current: unknown): boolean {
    if (!expected || typeof expected !== "object" || Array.isArray(expected)
        || !current || typeof current !== "object" || Array.isArray(current)) return false;
    const expectedIdentity = expected as Partial<DeviceRuntimeProcessIdentity>;
    const currentIdentity = current as Partial<DeviceRuntimeProcessIdentity>;
    return validPid(expectedIdentity.pid)
        && expectedIdentity.pid === currentIdentity.pid
        && typeof expectedIdentity.startToken === "string"
        && expectedIdentity.startToken === currentIdentity.startToken
        && typeof expectedIdentity.commandHash === "string"
        && expectedIdentity.commandHash === currentIdentity.commandHash;
}

export function probeDeviceRuntimeProcessLiveness(pid: unknown): "alive" | "exited" | "unknown" {
    if (!validPid(pid)) return "unknown";
    try {
        process.kill(pid, 0);
        return "alive";
    } catch (error) {
        const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : null;
        if (code === "ESRCH") return "exited";
        if (code === "EPERM") return "alive";
        return "unknown";
    }
}

/** The identity takes a further program there, for half a second and more. A number that nobody has needs none. */
const endedOnWindows = (pid: number, options: ProcessIdentityAsyncOptions) => (options.platform || process.platform) === "win32" && !options.readIdentity && !options.probeLiveness
    && probeDeviceRuntimeProcessLiveness(pid) === "exited";

export function inspectDeviceRuntimeProcessIdentity(
    expected: unknown,
    pid: unknown,
    options: ProcessIdentityOptions = {},
): DeviceRuntimeProcessObservation {
    if (!validPid(pid) || !processIdentityProbeTimeoutMs(options.remainingMs)) return { status: "unavailable", current: null, liveness: "unknown" };
    if (endedOnWindows(pid, options)) return { status: "exited", current: null, liveness: "exited" };
    const readIdentity = options.readIdentity || ((value: number) => readNativeDeviceRuntimeProcessIdentity(value, options));
    const current = readIdentity(pid);
    const observation = classifyCurrentIdentity(expected, current, options);
    return observation || inspectMissingIdentity(pid, options);
}

function classifyCurrentIdentity(
    expected: unknown,
    current: DeviceRuntimeProcessIdentity | null,
    { remainingMs, childHeld }: Pick<ProcessIdentityOptions, "remainingMs" | "childHeld">,
): DeviceRuntimeProcessObservation | null {
    const hasTime = processIdentityProbeTimeoutMs(remainingMs) > 0;
    if (current?.commandHash === unreadable && mayBeExpected(expected, current)) return hasTime ? null : { status: "unavailable", current: null, liveness: "unknown" };
    if (current) {
        let matches = deviceRuntimeProcessIdentityMatches(expected, current)
            || isOwnChildAfterLauncher(expected, current)
            || (sameDeviceRuntimeProcessStart(expected, current) && childHeld?.() === true);
        if (!matches && recordedFacts(expected)) {
            const look = secondLook(expected, current.pid, stableProcessFacts(current.pid, remainingMs));
            // Not having looked is not proof of a different process.
            if (look === "unknown") return { status: "unavailable", current: null, liveness: "unknown" };
            matches = look === "same";
        }
        if (matches && !hasTime) return { status: "unavailable", current: null, liveness: "unknown" };
        return {
            status: matches ? "match" : "mismatch",
            current,
            liveness: "alive",
        };
    }
    if (!hasTime) return { status: "unavailable", current: null, liveness: "unknown" };
    return null;
}

function inspectMissingIdentity(pid: number, options: Pick<ProcessIdentityOptions, "remainingMs" | "probeLiveness">): DeviceRuntimeProcessObservation {
    const liveness = (options.probeLiveness || probeDeviceRuntimeProcessLiveness)(pid);
    if (!processIdentityProbeTimeoutMs(options.remainingMs)) return { status: "unavailable", current: null, liveness: "unknown" };
    return { status: liveness === "exited" ? "exited" : "unavailable", current: null, liveness };
}

export async function inspectDeviceRuntimeProcessIdentityAsync(
    expected: unknown,
    pid: unknown,
    options: ProcessIdentityAsyncOptions = {},
): Promise<DeviceRuntimeProcessObservation> {
    if (!validPid(pid) || !processIdentityProbeTimeoutMs(options.remainingMs)) return { status: "unavailable", current: null, liveness: "unknown" };
    const expectedRecord = expected as Partial<DeviceRuntimeProcessIdentity> | null;
    const saved = expectedRecord && typeof expectedRecord === "object" && !Array.isArray(expectedRecord)
        ? { pid: expectedRecord.pid, startToken: expectedRecord.startToken, commandHash: expectedRecord.commandHash, stable: expectedRecord.stable } : expected;
    if (endedOnWindows(pid, options)) return { status: "exited", current: null, liveness: "exited" };
    const readIdentity = options.readIdentity || ((value: number) => readNativeDeviceRuntimeProcessIdentityAsync(value, options));
    const current = await readIdentity(pid);
    const observation = classifyCurrentIdentity(saved, current, options);
    return observation || inspectMissingIdentity(pid, options);
}

function admitRuntimeSignal(runtime: unknown) {
    if (!runtime || typeof runtime !== "object" || Array.isArray(runtime)) {
        return { refusal: { attempted: false, ok: false, reason: "runtime-process-metadata-missing" } };
    }
    const record = runtime as Record<string, unknown>;
    if (typeof record.runtimeId !== "string" || !validPid(record.pid) || !record.processIdentity) {
        return { refusal: { attempted: false, ok: false, reason: "runtime-process-identity-missing" } };
    }
    return { record: { pid: record.pid, processIdentity: record.processIdentity } };
}

function signalObservedRuntimeProcess(
    pid: number,
    signal: NodeJS.Signals,
    observation: DeviceRuntimeProcessObservation,
    options: Pick<ProcessIdentityOptions, "remainingMs" | "kill">,
) {
    if (observation.status !== "match") {
        if (observation.status === "exited") {
            return { attempted: false, ok: true, stale: true, reason: "runtime-process-exited", observation };
        }
        return {
            attempted: false,
            ok: false,
            reason: observation.status === "mismatch"
                ? "runtime-process-identity-mismatch"
                : "runtime-process-identity-unavailable",
            observation,
        };
    }
    if (!processIdentityProbeTimeoutMs(options.remainingMs)) {
        const unavailable: DeviceRuntimeProcessObservation = { status: "unavailable", current: null, liveness: "unknown" };
        return { attempted: false, ok: false, reason: "runtime-process-identity-unavailable", observation: unavailable };
    }
    try {
        (options.kill || process.kill)(pid, signal);
        return { attempted: true, ok: true, pid, signal };
    } catch (error) {
        const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : null;
        return {
            attempted: true,
            ok: code === "ESRCH",
            stale: code === "ESRCH",
            pid,
            signal,
            error: error instanceof Error ? error.message : String(error),
        };
    }
}

export function signalDeviceRuntimeProcess(runtime: unknown, signal: NodeJS.Signals = "SIGINT", options: ProcessIdentityOptions = {}) {
    const admitted = admitRuntimeSignal(runtime);
    if (admitted.refusal) return admitted.refusal;
    const { pid, processIdentity } = admitted.record;
    return signalObservedRuntimeProcess(pid, signal, inspectDeviceRuntimeProcessIdentity(processIdentity, pid, options), options);
}

export async function signalDeviceRuntimeProcessAsync(runtime: unknown, signal: NodeJS.Signals = "SIGINT", options: ProcessIdentityAsyncOptions = {}) {
    const admitted = admitRuntimeSignal(runtime);
    if (admitted.refusal) return admitted.refusal;
    const { pid, processIdentity } = admitted.record;
    const observation = await inspectDeviceRuntimeProcessIdentityAsync(processIdentity, pid, options);
    // No yield between the final allowance check and the caller's authority-checking kill.
    return signalObservedRuntimeProcess(pid, signal, observation, options);
}

/** The same without waiting for the program that has to be asked on Windows and macOS. */
export async function readStableProcessStartAsync(pid: number): Promise<string | null> {
    if (process.platform === "linux") return readDeviceRuntimeProcessStartToken(pid);
    if (process.platform === "darwin") {
        const value = await execFileText("/bin/ps", psArgs(pid, "lstart="), undefined, stablePsEnvironment);
        return value ? `utc:${value}` : null;
    }
    if (ownOnWindows && isOwnOnWindows(pid)) return ownOnWindows.startToken;
    const powershell = await canonicalWindowsPowerShellPathAsync();
    const value = powershell && await execFileText(powershell, hiddenWindowsPowerShellArgs(["-NoProfile", "-NonInteractive", "-Command", windowsProcessStartScript(pid)]));
    return value ? `windows:${value}` : null;
}

/** Start time of a process, the same for every caller. For values that this version alone writes. */
export function readStableProcessStart(pid: number): string | null {
    if (process.platform !== "darwin") return readDeviceRuntimeProcessStartToken(pid);
    const result = spawnSync("/bin/ps", psArgs(pid, "lstart="), { ...identityProbeOptions(5000), env: stablePsEnvironment });
    const value = result.status === 0 ? result.stdout?.trim() : "";
    return value ? `utc:${value}` : null;
}
