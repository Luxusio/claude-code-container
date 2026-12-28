export type DoctorSeverity = "ok" | "warn" | "error";
export interface DoctorRuntimeInfo {
    runtime: string;
    version?: string | null;
    flavor: string;
}
/** `problem`: a sentence that begins with the name of the engine. */
export interface DoctorEngineTrouble {
    problem: string;
    help: string;
}
export interface DoctorRequest {
    projectId: string;
    containerName: string;
}
export type DoctorImageObservation =
    | { kind: "missing" }
    | { kind: "local" }
    | { kind: "registry"; version: string };
export type DoctorLauncherObservation =
    | { kind: "ready"; description: string }
    | { kind: "update-unmanaged"; description: string }
    | { kind: "missing" };
export type DoctorCheck =
    | { kind: "runtime"; status: "ok"; info: DoctorRuntimeInfo; version: string | null }
    | { kind: "runtime"; status: "error"; info: DoctorRuntimeInfo } & DoctorEngineTrouble
    /** Which engine it is could not be found out, or CCC cannot work with it as this user. */
    | { kind: "runtime-unknown"; status: "error"; reason: string }
    | { kind: "image"; status: DoctorSeverity; image: DoctorImageObservation; expectedVersion: string }
    | { kind: "container"; status: "ok" | "warn"; state: "running" | "stopped" | "missing"; name: string }
    | { kind: "mise-cache"; status: "ok" | "warn"; volumeName: string; exists: boolean }
    | { kind: "sessions"; status: "ok"; count: number }
    | { kind: "stale-locks"; status: "warn"; count: number }
    | { kind: "claude"; status: "ok" | "warn"; launcher: DoctorLauncherObservation };
export interface DoctorReport {
    ok: boolean;
    checks: DoctorCheck[];
}
