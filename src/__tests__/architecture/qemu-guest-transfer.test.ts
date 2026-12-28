import { describe, expect, it, vi } from "vitest";
import { createQemuGuestTransferApplication } from "../../../packages/device-lab/providers/application/qemu-guest-transfer.mjs";
import type { QemuGuestTransferPorts, QemuLab } from "../../../packages/device-lab/providers/ports/qemu-guest-transfer.mjs";

function transferPorts(): QemuGuestTransferPorts {
    const lab: QemuLab = {
        id: "lab", name: "Guest", ownerId: "owner", runtimeState: "running",
        resources: { memoryMb: 1024, cpus: 1 }, image: { diskImage: "/lab/disk" },
        paths: { labDir: "/lab", workspaceDir: "/lab/workspace", artifactsDir: "/lab/artifacts", snapshotsDir: "/lab/snapshots", exportsDir: "/lab/exports" },
    };
    return {
        ownerId: () => "owner", readLab: () => ({ ok: true, lab }), allowedGuestRoots: () => ["/workspace", "/artifacts"],
        pathWithinRoots: (roots, path) => roots.some(root => path === root || path.startsWith(`${root}/`)),
        workspaceRoot: () => "/source", sourcePathFacts: path => ({ sourcePath: path, allowedRoots: ["/source"], withinRoots: true }),
        pushStage: () => "/lab/.push-1",
        defaultPullDestination: (_lab, name) => `/lab/artifacts/${name}`, destinationTimestamp: () => "time",
        resolvePullDestination: () => ({ ok: true, destinationPath: "/lab/artifacts/current" }),
        scanCopySource: path => ({ ok: true, sourceRoot: path, rootIsFile: false, files: [{ absPath: `${path}/file`, relPath: "file", size: 4 }], totalBytes: 4 }),
        copyPlan: (_plan, destination) => ({ ok: true, destinationPath: destination, files: 1, bytes: 4 }),
        transportRunner: () => () => ({ ok: true }), preflightTransport: () => ({ ok: true }),
        exists: () => false, removeDirectory: () => undefined, ensureDirectory: () => undefined,
        pullStage: destination => `${destination}.stage`, publishDirectory: () => undefined, removeSkipped: () => undefined,
        writeLab: () => undefined, clock: () => "completed",
    };
}

describe("QEMU guest transfer policy", () => {
    it.each([{ answer: { ok: true }, ok: true }, { answer: { ok: false }, ok: false }, { answer: null, ok: false }])("pushes through a folder of its own, and removes it again: $answer", ({ answer, ok }) => {
        const ports = transferPorts(), steps: string[] = [];
        ports.copyPlan = (_plan, destination) => { steps.push(`copy ${destination}`); return { ok: true, destinationPath: destination, files: 1, bytes: 4 }; };
        ports.transportRunner = () => transport => { steps.push(`push ${transport.stagedPath}`); return answer; };
        ports.removeDirectory = path => { steps.push(`remove ${path}`); return undefined; };
        const result = createQemuGuestTransferApplication(ports).push({ labId: "lab", sourcePath: "/source/app", guestPath: "/workspace/app", replace: false });
        expect(result.ok).toBe(ok);
        expect(JSON.stringify(result)).not.toContain(".push-");
        expect(steps).toEqual(["copy /lab/.push-1", "push /lab/.push-1", "remove /lab/.push-1"]);
    });

    it("removes only the allocated pull destination when transport returns null without recording completion", () => {
        const ports = transferPorts();
        ports.transportRunner = () => () => null;
        const remove = vi.fn(ports.removeDirectory), publish = vi.fn(ports.writeLab);
        ports.removeDirectory = remove; ports.writeLab = publish;
        expect(createQemuGuestTransferApplication(ports).pull({ labId: "lab", guestPath: "/artifacts/run", destinationPath: "current" })).toMatchObject({
            ok: false, error: "guest-transport-unavailable", cleanedDestination: true,
        });
        expect(remove).toHaveBeenCalledWith("/lab/artifacts/current.stage");
        expect(publish).not.toHaveBeenCalled();
    });

    it("preserves an existing destination when replacement is explicitly refused", () => {
        const ports = transferPorts();
        ports.exists = () => true;
        ports.transportRunner = () => { throw new Error("unexpected transport selection"); };
        ports.removeDirectory = () => { throw new Error("unexpected removal"); };
        expect(createQemuGuestTransferApplication(ports).pull({ labId: "lab", guestPath: "/artifacts/run", destinationPath: "current", replace: false })).toMatchObject({
            ok: false, error: "guest-pull-destination-exists", destinationPath: "/lab/artifacts/current",
        });
    });

    it("propagates failed cleanup without fabricating a failed-operation publication", () => {
        const ports = transferPorts(), fault = new Error("removal refused");
        ports.transportRunner = () => () => ({ ok: false });
        ports.removeDirectory = () => { throw fault; };
        const publish = vi.fn(ports.writeLab); ports.writeLab = publish;
        let observed: unknown;
        try { createQemuGuestTransferApplication(ports).pull({ labId: "lab", guestPath: "/artifacts/run", destinationPath: "current" }); }
        catch (error) { observed = error; }
        expect(observed).toBe(fault);
        expect(publish).not.toHaveBeenCalled();
    });

    it("puts what arrived in place only after it was checked, without what may not be copied", () => {
        const ports = transferPorts(), steps: string[] = [];
        ports.transportRunner = () => transport => { steps.push(`pull ${transport.destinationPath}`); return { ok: true, note: "wrote /artifacts/run from /home/someone/x, token=abc" }; };
        ports.scanCopySource = path => { steps.push(`scan ${path}`); return { ok: true, sourceRoot: path, rootIsFile: false, files: [], totalBytes: 0, skipped: [{ path: ".env", reason: "copy-source-secret-looking-file" }] }; };
        ports.removeSkipped = (stage, path) => { steps.push(`remove ${stage}/${path}`); return undefined; };
        ports.publishDirectory = (stage, destination) => { steps.push(`publish ${stage} ${destination}`); return undefined; };
        expect(createQemuGuestTransferApplication(ports).pull({ labId: "lab", guestPath: "/artifacts/run", destinationPath: "current" })).toMatchObject({
            ok: true, skipped: [{ path: ".env" }], result: { note: "wrote /artifacts/run from <provider-internal>, token=<provider-internal>" },
        });
        const stage = "/lab/artifacts/current.stage";
        expect(steps).toEqual([`pull ${stage}`, `scan ${stage}`, `remove ${stage}/.env`, `publish ${stage} /lab/artifacts/current`]);
    });

    it("retains a successful destination when recording completion throws", () => {
        const ports = transferPorts(), fault = new Error("publication refused");
        const remove = vi.fn(ports.removeDirectory); ports.removeDirectory = remove;
        const publish = vi.fn((_lab: QemuLab): undefined => { throw fault; }); ports.writeLab = publish;
        let observed: unknown;
        try { createQemuGuestTransferApplication(ports).pull({ labId: "lab", guestPath: "/artifacts/run", destinationPath: "current" }); }
        catch (error) { observed = error; }
        expect(observed).toBe(fault);
        expect(remove).not.toHaveBeenCalled();
        expect(publish).toHaveBeenCalledWith(expect.objectContaining({ fileOperations: [expect.objectContaining({
            type: "guest_pull", destinationPath: "/lab/artifacts/current", files: 1, bytes: 4, completedAt: "completed",
        })] }));
    });
});
