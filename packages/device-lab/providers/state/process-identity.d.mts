/** Native process birth and command-line identity, independent of a PID alone. */
export interface ProcessIdentity {
    pid: number;
    startToken: string;
    commandHash: string;
    /** macOS only: one hash of both facts. Older versions recognise a process of another locale only by this. */
    stable?: string;
}

export interface RuntimeProcessRecord {
    runtimeId?: string;
    pid?: number;
    processIdentity?: ProcessIdentity | null;
    [field: string]: unknown;
}

export type ProcessLiveness = "alive" | "exited" | "unknown";
export type ProcessObservation =
    | { status: "match"; current: ProcessIdentity; liveness: "alive" }
    | { status: "mismatch"; current: ProcessIdentity | null; liveness: "alive" }
    | { status: "exited"; current: null; liveness: "exited" }
    | { status: "unavailable"; current: ProcessIdentity | null; liveness: "alive" | "unknown" };

/** Local monotonic time and a parent allowance that may only shorten this operation. */
export interface ProcessIdentityBudgetOptions {
    now?: () => number;
    remainingMs?: () => number;
}

export interface ProcessIdentityReadOptions extends ProcessIdentityBudgetOptions {
    readIdentity?: (pid: number) => ProcessIdentity | null | undefined;
}

export interface ProcessObservationOptions extends ProcessIdentityReadOptions {
    probeLiveness?: (pid: number) => ProcessLiveness;
}

/** The wait function forwards its raw PID to injected readers before validation. */
export interface ProcessIdentityWaitOptions<Pid = unknown> extends ProcessIdentityBudgetOptions {
    readIdentity?: (pid: Pid) => ProcessIdentity | null | undefined;
    probeLiveness?: (pid: Pid) => ProcessLiveness;
    sleep?: (milliseconds: number) => void | PromiseLike<void>;
}

export type ProcessSignal = string | number;
export interface ProcessSignalOptions extends ProcessObservationOptions {
    /** Synchronous effect; the native caller ignores its return value. */
    kill?: (pid: number, signal: ProcessSignal) => boolean | void;
}

export type ProcessSignalReason =
    | "runtime-process-identity-missing"
    | "runtime-process-identity-mismatch"
    | "runtime-process-identity-unavailable"
    | "runtime-process-exited"
    | "runtime-process-signal-failed";

interface ProcessSignalFields {
    attempted: boolean;
    signaled: boolean;
    exited?: boolean;
    reason?: ProcessSignalReason;
    pid?: number;
    signal?: ProcessSignal;
    current?: ProcessIdentity;
    observation?: ProcessObservation;
    error?: string;
}

export type ProcessSignalResult = ProcessSignalFields & (
    | { attempted: false; signaled: false; reason: "runtime-process-identity-missing" }
    | {
        attempted: false; signaled: false;
        reason: "runtime-process-identity-mismatch" | "runtime-process-identity-unavailable";
        observation: Exclude<ProcessObservation, { status: "match" | "exited" }>;
    }
    | {
        attempted: false; signaled: false; exited: true; reason: "runtime-process-exited";
        observation: Extract<ProcessObservation, { status: "exited" }>;
    }
    | { attempted: true; signaled: true; pid: number; signal: ProcessSignal }
    | {
        attempted: true; signaled: false; exited: true; pid: number; signal: ProcessSignal;
        reason: "runtime-process-exited"; error: string;
    }
    | {
        attempted: true; signaled: false; exited: false; pid: number; signal: ProcessSignal;
        reason: "runtime-process-signal-failed"; error: string;
    }
);

export interface ProcessTerminationOptions extends ProcessSignalOptions {
    timeoutMs?: unknown;
    sleep?: (milliseconds: number) => void | PromiseLike<void>;
    /** Exit-only evidence after an admitted native signal failure; never signal authority. */
    waitForExit?: (expectedIdentity: ProcessIdentity, timeoutMs: number) =>
        "ended" | "still-running" | "unavailable" | PromiseLike<"ended" | "still-running" | "unavailable">;
}

/** Only these taskkill fields are consumed; native spawn results fit this shape. */
export interface ProcessTaskkillResult {
    status?: number | null;
    stdout?: string | Buffer | null;
    stderr?: string | Buffer | null;
    error?: unknown;
}

export interface ProcessTreeTerminationOptions extends ProcessTerminationOptions {
    platform?: NodeJS.Platform;
    /** POSIX receives the negative process-group PID. */
    killTree?: (processGroupPid: number, signal: ProcessSignal) => boolean | void;
    taskkill?: (pid: number) => ProcessTaskkillResult | null | undefined;
}

interface ProcessTerminationFields {
    exited: boolean;
    signaled: boolean;
    reason?: ProcessSignalReason;
    error?: string;
    /** Original admitted signal failure, retained even when independent exit is proved. */
    signalError?: string;
    method?: "taskkill-tree";
    status?: number | null;
}

export type ProcessTerminationResult = ProcessTerminationFields & (
    | { exited: true; signaled: false; reason: "runtime-process-exited" }
    | { exited: true; signaled: true }
    | { exited: false; signaled: false; reason: ProcessSignalReason; error: string }
    | { exited: false; signaled: true; error: string }
);

export type ProcessTreeTerminationResult = ProcessTerminationResult | (ProcessTerminationFields & (
    | { exited: true; signaled: false; reason: "runtime-process-exited" }
    | {
        exited: false; signaled: false;
        reason: "runtime-process-identity-mismatch" | "runtime-process-identity-unavailable"; error: string;
    }
    | { exited: true; signaled: boolean; method: "taskkill-tree"; status: number | null }
    | { exited: false; signaled: boolean; method: "taskkill-tree"; status: number | null; error: string }
));

export type RefreshedRuntimeProcessRecord<Runtime> = Runtime extends object
    ? Runtime | (Omit<Runtime, "processIdentity"> & { processIdentity: ProcessIdentity })
    : Runtime;

/** What Windows PowerShell is asked about one process. */
export function windowsProcessIdentityScript(pid: number): string;
export function readProcessIdentity(pid: unknown, options?: ProcessIdentityBudgetOptions): ProcessIdentity | null;
export function readProcessIdentityAsync(pid: unknown, options?: ProcessIdentityBudgetOptions): Promise<ProcessIdentity | null>;
export function waitForProcessIdentity(pid: unknown, timeoutMs?: unknown): Promise<ProcessIdentity | null>;
export function waitForProcessIdentity<Pid>(pid: Pid, timeoutMs?: unknown, options?: ProcessIdentityWaitOptions<Pid>): Promise<ProcessIdentity | null | undefined>;
/** A child of this process whose launcher may still run the final program in its place. */
export function rememberOwnChild(child: Pick<import("node:child_process").ChildProcess, "pid" | "exitCode" | "signalCode" | "once">, identity: ProcessIdentity): void;
/** Whether the holder of a number ended, also while its parent did not collect it yet. */
export function processHasEnded(pid: number, remainingMs?: () => number): boolean;
/** Same PID and start, whatever program runs: proof of neither the same process nor a different one. */
export function sameProcessStart(expected: unknown, current: unknown): boolean;
/** The start of a process alone. `like` is a recorded token to compare with. */
export function readProcessStartToken(pid: unknown, options?: ProcessIdentityBudgetOptions & { platform?: NodeJS.Platform; like?: string | null }): string | null;
/** Whether a token that somebody recorded names the start that was observed for this process now. */
export function startTokenAgrees(pid: number, recorded: string | null | undefined, observed: string | null | undefined): boolean;
export function recordedStartEnded(pid: unknown, startToken: unknown): boolean;
/** Whether an observation proves that the recorded process ended. A mismatch alone does not. */
export function recordedRuntimeProcessEnded(expected: unknown, observation: ProcessObservation): boolean;
/** The one answer for a number alone. No permission to signal it means that it lives. */
export function probeProcessLiveness(pid: unknown): ProcessLiveness;
export function processIdentityMatches(expected: unknown, current: unknown): boolean;
export function refreshOwnedRuntimeProcessIdentity<Runtime>(runtime: Runtime, options?: ProcessIdentityReadOptions): RefreshedRuntimeProcessRecord<Runtime>;
export function inspectProcessIdentity(expected: unknown, pid: unknown, options?: ProcessObservationOptions): ProcessObservation;
export function signalOwnedRuntimeProcess(runtime: unknown, signal?: ProcessSignal, options?: ProcessSignalOptions): ProcessSignalResult;
export function terminateOwnedRuntimeProcess(runtime: unknown, label: string, options?: ProcessTerminationOptions): Promise<ProcessTerminationResult>;
export function terminateOwnedRuntimeProcessTree(runtime: unknown, label: string, options?: ProcessTreeTerminationOptions): Promise<ProcessTreeTerminationResult>;
export function compareProcess(expected: unknown, current: unknown, remainingMs?: () => number): Promise<"match" | "mismatch" | "unavailable">;
