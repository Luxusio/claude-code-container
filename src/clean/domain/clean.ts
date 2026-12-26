/** Existing public clean options; no force or claim-bypass option is introduced. */
export interface CleanOptions {
    volumes?: boolean;
    all?: boolean;
    dryRun?: boolean;
    yes?: boolean;
}

export interface ContainerInfo {
    id: string;
    name: string;
    /** Native status text is retained only for display. */
    status: string;
    running: boolean;
}

export interface ImageInfo {
    repository: string;
    /** One name of the image. The runtime removes no image by its ID while several names lead to it. */
    reference: string;
    id: string;
    size: string;
}

export interface CleanMutationResult {
    ok: boolean;
}

/** Work of sessions that only this container had. `left`: some is still in it. */
export type CleanRescueResult = { kind: "saved" } | { kind: "left"; reason: string };

export type CleanInventoryResult<T> =
    | { kind: "observed"; items: T[] }
    | { kind: "unavailable" };

/** Cleanup decisions supplied to the outward progress renderer. */
export type CleanProgress =
    | { kind: "nothing-to-clean" | "containers-to-stop" | "containers-to-remove" | "images-to-remove" | "volumes-to-remove" | "dry-run" | "aborted" }
    | { kind: "container-selected"; name: string; status: string }
    | { kind: "image-selected"; repository: string; id: string; size: string }
    | { kind: "volume-selected"; name: string }
    | { kind: "container-claimed"; name: string; claimCount: number }
    | { kind: "container-kept"; name: string; reason: string }
    | { kind: "stopping-container" | "removing-container"; name: string }
    | { kind: "removing-image" | "image-kept"; repository: string; id: string }
    | { kind: "removing-volume"; name: string }
    | { kind: "completed"; removed: number };

/** Cleanup refusal/failure decisions; native adapters construct their errors. */
export type CleanFailure =
    | { kind: "inventory-unavailable"; inventory: "containers" | "images" | "volumes" }
    | { kind: "unmanaged-container" | "stop-container-failed" | "remove-container-failed"; name: string }
    | { kind: "remove-volume-failed"; name: string };

/** Expected cleanup completion, independent of the caller's process lifetime. */
export type CleanOutcome =
    | { kind: "nothing-to-clean" | "dry-run" | "aborted" }
    | { kind: "completed"; removed: number }
    | { kind: "failed"; failure: CleanFailure; removed: number };
