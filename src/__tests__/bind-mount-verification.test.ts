import { describe, expect, it } from "vitest";
import {
    combineMountVerification,
    verifyMountSet,
    type LiveSourceProof,
    type MountEvidence,
    type ObservedMountContract,
    type RequiredMountContract,
} from "../bind-mount-verification.js";

const regularBind: RequiredMountContract = {
    containerPath: "/home/ccc/.claude",
    readonly: false,
    type: "bind",
    sourceKind: "filesystem",
};

function verifyRegularBind(
    sourcePathMatches: boolean,
    liveProof?: LiveSourceProof,
) {
    const evidence = new Map<string, MountEvidence>([[
        regularBind.containerPath,
        { sourcePathMatches, liveProof },
    ]]);
    return verifyMountSet(
        [regularBind],
        [{
            sourceState: "present" as const,
            containerPath: regularBind.containerPath,
            type: "bind",
            writable: true,
        }],
        evidence,
    );
}

describe("bind mount verification", () => {
    it("honors mandatory daemon identity evidence even for an exact source", () => {
        const path = "/var/run/docker.sock";
        const contract: RequiredMountContract = { containerPath: path, readonly: false, type: "bind", sourceKind: "daemon" };
        const observed = { sourceState: "present" as const, containerPath: path, type: "bind", writable: true };
        for (const proof of [
            { kind: "verified", via: "daemon" },
            { kind: "mismatch", reason: "foreign daemon" },
            { kind: "retryable", reason: "daemon unavailable" },
        ] as const) {
            const result = verifyMountSet([contract], [observed], new Map([[path, { sourcePathMatches: true, liveProof: proof }]]));
            expect(result).toEqual(proof.kind === "verified" ? proof : { ...proof, containerPath: path });
        }
    });
    it("accepts a recognized lexical source alias only after live identity proof", () => {
        expect(verifyRegularBind(true, { kind: "verified", via: "identity" }))
            .toEqual({ kind: "verified", via: "identity" });
    });

    it("rejects an arbitrary source mismatch even when file contents match", () => {
        expect(verifyRegularBind(false, { kind: "verified", via: "identity" }))
            .toEqual({
                kind: "mismatch",
                reason: `bind source changed for ${regularBind.containerPath}`,
                containerPath: regularBind.containerPath,
            });
    });

    it("rejects a lexical source alias when the live marker is wrong", () => {
        expect(verifyRegularBind(true, { kind: "mismatch", reason: "bind marker content changed" }))
            .toEqual({
                kind: "mismatch",
                reason: "bind marker content changed",
                containerPath: regularBind.containerPath,
            });
    });

    it("keeps transient proof unavailability distinct from mismatch", () => {
        expect(verifyRegularBind(true, { kind: "retryable", reason: "container exec unavailable" }))
            .toEqual({
                kind: "retryable",
                reason: "container exec unavailable",
                containerPath: regularBind.containerPath,
            });
    });

    it("does not let a live proof override changed host filesystem identity", () => {
        const result = verifyMountSet(
            [regularBind],
            [{ sourceState: "present" as const, containerPath: regularBind.containerPath, type: "bind", writable: true }],
            new Map([[regularBind.containerPath, {
                authoritativeMismatch: `bind source identity changed for ${regularBind.containerPath}`,
                sourcePathMatches: true,
                liveProof: { kind: "verified", via: "identity" } as const,
            }]]),
        );
        expect(result).toEqual({
            kind: "mismatch",
            reason: `bind source identity changed for ${regularBind.containerPath}`,
            containerPath: regularBind.containerPath,
        });
    });

    it.each([
        ["type", { type: "volume", writable: true }, "mount type changed"],
        ["access", { type: "bind", writable: false }, "mount access changed"],
    ])("does not let identity proof override %s mismatch", (_name, shape, reason) => {
        const result = verifyMountSet(
            [regularBind],
            [{ sourceState: "present" as const, containerPath: regularBind.containerPath, ...shape }],
            new Map([[regularBind.containerPath, {
                sourcePathMatches: true,
                liveProof: { kind: "verified", via: "identity" } as const,
            }]]),
        );
        expect(result.kind).toBe("mismatch");
        expect("reason" in result ? result.reason : "").toContain(reason);
    });

    it("names a later substitution as well as an earlier missing mount", () => {
        const missing = { ...regularBind, containerPath: "/home/ccc/.gemini" };
        const result = verifyMountSet(
            [missing, regularBind],
            [{ sourceState: "present" as const, containerPath: regularBind.containerPath, type: "bind", writable: true }],
            new Map([[regularBind.containerPath, {
                sourcePathMatches: true,
                liveProof: { kind: "mismatch", reason: "bind marker content changed" },
            }]]),
        );
        expect(result.kind).toBe("mismatch");
    });


    it.each(["empty", "invalid"] as const)("keeps %s normalized source distinct from a valid filesystem bind", sourceState => {
        const result = verifyMountSet(
            [regularBind],
            [{ sourceState, containerPath: regularBind.containerPath, type: "bind", writable: true }],
            new Map([[regularBind.containerPath, {
                sourcePathMatches: true,
                liveProof: { kind: "verified", via: "identity" } as const,
            }]]),
        );
        expect(result).toEqual({
            kind: "mismatch",
            reason: sourceState === "empty"
                ? "bind source missing for " + regularBind.containerPath
                : "unexpected mount <malformed:" + regularBind.containerPath + ">",
            containerPath: regularBind.containerPath,
        });
    });

    it("uses explicit aggregation precedence", () => {
        const verified = { kind: "verified", via: "source" } as const;
        const retryable = { kind: "retryable", reason: "not ready", containerPath: "/b" } as const;
        const mismatch = { kind: "mismatch", reason: "wrong", containerPath: "/c" } as const;
        expect(combineMountVerification(verified, retryable)).toBe(retryable);
        expect(combineMountVerification(retryable, mismatch)).toBe(mismatch);
        expect(combineMountVerification(mismatch, verified)).toBe(mismatch);
    });
});

describe("optional volume mounts", () => {
    const optionalVolume: RequiredMountContract = {
        containerPath: "/home/ccc/.ccc/labs",
        readonly: false,
        type: "volume",
        optional: true,
        sourceKind: "volume",
    };
    const verify = (
        observed: ObservedMountContract[],
        volumeSourceMatches: boolean,
    ) => verifyMountSet(
        [optionalVolume],
        observed,
        new Map<string, MountEvidence>(observed.length ? [[optionalVolume.containerPath, { volumeSourceMatches }]] : []),
    );

    it("accepts an absent optional volume", () => {
        expect(verify([], false)).toEqual({ kind: "verified", via: "shape" });
    });

    it("accepts the exact optional volume when present", () => {
        // The native binding has already established the exact named volume match.
        expect(verify([{ sourceState: "present" as const, containerPath: "/home/ccc/.ccc/labs", type: "volume", writable: true }], true))
            .toEqual({ kind: "verified", via: "source" });
    });

    it("rejects a different volume, a bind, or read-only access at that path", () => {
        expect(verify([{ sourceState: "present" as const, containerPath: "/home/ccc/.ccc/labs", type: "volume", writable: true }], false).kind).toBe("mismatch");
        expect(verify([{ sourceState: "present" as const, containerPath: "/home/ccc/.ccc/labs", type: "bind", writable: true }], false).kind).toBe("mismatch");
        expect(verify([{ sourceState: "present" as const, containerPath: "/home/ccc/.ccc/labs", type: "volume", writable: false }], true).kind).toBe("mismatch");
    });
});
