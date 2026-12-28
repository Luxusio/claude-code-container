import type { RuntimeName } from "./container-runtime.js";
import { foreseen } from "./failure/adapters/incidents.js";
import { CccError } from "./failure/domain/index.js";
import { DEFAULT_PROFILE_NAME } from "./home/domain/profile-request.js";

/** Expected refusal: the running container cannot be joined or safely replaced. */
export class ContainerRestartRequiredError extends Error {
    constructor(
        readonly reason: string,
        readonly workspacePath: string,
        readonly runtime: RuntimeName,
        readonly profile?: string,
    ) {
        super(`Running container contract failed safety validation (${reason}); preserving the existing running container without joining it.`);
        this.name = "ContainerRestartRequiredError";
    }
}

/** Names the shell of a command and sets it apart, so that it can be copied. */
function copyable(shell: string, command: string) {
    let fence = "```";
    while (command.includes(fence)) fence += "`";
    return `${shell}:\n${fence}\n${command}\n${fence}`;
}

/** A copyable command scoped to the selected workspace, profile and runtime. */
export function formatContainerLifecycleCommandHint(request: {
    workspacePath: string;
    runtime: RuntimeName;
    profile?: string;
    operation: "stop" | "rm";
    force?: true;
}, platform = process.platform): string {
    const quote = (value: string) => `'${value.replace(
        platform === "win32" ? /['\u2018-\u201B]/g : /'/g,
        platform === "win32" ? "$&$&" : "'\\''",
    )}'`;
    const profile = quote(request.profile || DEFAULT_PROFILE_NAME);
    const workspace = quote(request.workspacePath);
    const invocation = `ccc --runtime ${request.runtime} ${request.operation}${request.force === true ? " --force" : ""}`;
    const command = platform === "win32"
        ? "& { $cccHadProfile = Test-Path Env:CCC_PROFILE; $cccPreviousProfile = $env:CCC_PROFILE; "
            + `Push-Location -LiteralPath ${workspace} -ErrorAction Stop; `
            + `try { $env:CCC_PROFILE = ${profile}; ${invocation} } `
            + "finally { if ($cccHadProfile) { $env:CCC_PROFILE = $cccPreviousProfile } "
            + "else { Remove-Item Env:CCC_PROFILE -ErrorAction SilentlyContinue }; Pop-Location } }"
        : `(cd ${workspace} && CCC_PROFILE=${profile} ${invocation})`;
    return copyable(platform === "win32" ? "PowerShell" : "a POSIX shell", command);
}

/** Refusals of CCC that have no code. Their message is for the user as well, and a stack would hide it. They are known by name,
 *  so that this file does not load what defines them. */
const refusals = ["ContainerEngineUnavailableError", "ContainerReplacementDeclinedError", "ContainerRestartRequiredError", "ContainerSilentError",
    "DamagedWorkspaceMetadataError", "FolderAttachError", "FolderInUseError"];

/** The error that CCC raised on purpose or foresaw, also when a step around it added its own. */
function cause(error: unknown): unknown {
    for (let one = error, depth = 0; one instanceof Error && depth < 5; one = one.cause, depth++) {
        if (refusals.includes(one.name)) return one;
        const known = foreseen(one);
        // What the disk refused says only the message of the step.
        if (known) return known.code === "disk" && known !== one ? new CccError("disk", `${known.message}\n${(error as Error).message}`) : known;
    }
    return error;
}

/** Keep unexpected failures and explicitly requested debug stacks intact. */
export function formatContainerStartupError(failed: unknown, debug = false, platform = process.platform): unknown {
    const error = debug ? failed : cause(failed);
    if (!debug && !(error instanceof ContainerRestartRequiredError) && error instanceof Error && (error instanceof CccError || refusals.includes(error.name))) {
        const damaged = error instanceof CccError && error.code === "state-unreadable";
        return `[ccc] ${error.message}${damaged ? "\nRepair this file, or move it to another place. Without it, CCC starts with none of the settings it holds." : ""}`;
    }
    if (debug || !(error instanceof ContainerRestartRequiredError)) return error;
    return `[ccc] Container restart required: ${error.reason}.\n`
        + `Close the other CCC sessions for this workspace, then run in ${formatContainerLifecycleCommandHint({
            workspacePath: error.workspacePath, runtime: error.runtime, profile: error.profile, operation: "stop",
        }, platform)}\n`
        + "Then retry your original command.";
}
