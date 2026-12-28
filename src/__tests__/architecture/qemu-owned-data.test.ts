import { describe, expect, it, vi } from "vitest";
import { createQemuOwnedDataApplication } from "../../../packages/device-lab/providers/application/qemu-owned-data.mjs";
import type { QemuOwnedDataPorts } from "../../../packages/device-lab/providers/ports/qemu-owned-data.mjs";
import type { QemuOwnedLab as QemuLab } from "../../../packages/device-lab/providers/domain/qemu-owned-data.mjs";

function dataPorts(): { ports: QemuOwnedDataPorts; lab: QemuLab } {
    const lab: QemuLab = { id: "lab", name: "Guest", ownerId: "owner", runtimeState: "stopped", resources: { memoryMb: 1024, cpus: 1 }, image: { diskImage: "/lab/disk" }, paths: { labDir: "/lab", workspaceDir: "/lab/workspace", artifactsDir: "/lab/artifacts", snapshotsDir: "/lab/snapshots", exportsDir: "/lab/exports" } };
    const ports: QemuOwnedDataPorts = {
        ownerId: () => "owner", readLab: () => ({ ok: true, lab }), writeLab: () => undefined, clock: () => "now",
        workspaceRoot: () => "/source", sourcePathFacts: path => ({ sourcePath: path, allowedRoots: ["/source"], withinRoots: true }),
        workspacePathFacts: () => ({ destinationPath: "/lab/workspace", withinLab: true }), artifactRoots: () => ({ artifactsDir: "/lab/artifacts", workspaceDir: "/lab/workspace" }),
        exportRoot: () => "/lab/exports", defaultExportName: () => "run", resolvePath: (base, path) => path.startsWith("/") ? path : `${base}/${path}`,
        pathWithinRoots: (roots, path) => roots.some(root => path === root || path.startsWith(`${root}/`)),
        scanCopySource: path => ({ ok: true, sourceRoot: path, rootIsFile: false, files: [{ absPath: `${path}/file`, relPath: "file", size: 6 }], totalBytes: 6 }),
        copyFiles: (_plan, destination) => ({ ok: true, destinationPath: destination, files: 1, bytes: 6 }),
        diskPath: () => ({ ok: true, diskPath: "/lab/disk" }), fileExists: () => true, qemuImgAvailable: () => true, commandTimeoutMs: () => 1000,
        executeSnapshot: () => ({ ok: true, status: 0 }),
        materializeDisk: () => ({ ok: true }),
    };
    return { ports, lab };
}

describe("QEMU owned data", () => {
    it("does not publish copy history when the bounded copy refuses", () => {
        const { ports } = dataPorts(); ports.copyFiles = () => ({ ok: false, error: "copy-destination-exists" });
        const publish = vi.fn(ports.writeLab); ports.writeLab = publish;
        expect(createQemuOwnedDataApplication(ports).syncWorkspace({ labId: "lab", sourcePath: "/source", replace: false })).toMatchObject({ ok: false, error: "copy-destination-exists" });
        expect(publish).not.toHaveBeenCalled();
    });

    it("records exported file and byte totals at the owned destination", () => {
        const { ports } = dataPorts(), publish = vi.fn(ports.writeLab); ports.writeLab = publish;
        expect(createQemuOwnedDataApplication(ports).exportArtifacts({ labId: "lab", sourcePath: "screens", destinationPath: "run" })).toMatchObject({ ok: true });
        expect(publish).toHaveBeenCalledWith(expect.objectContaining({ fileOperations: [expect.objectContaining({ type: "export_artifacts", destinationPath: "/lab/exports/run", files: 1, bytes: 6 })] }));
    });

    it("records no snapshot that was not made", () => {
        for (const missing of ["qemuImgAvailable", "fileExists"] as const) {
            const { ports } = dataPorts(); ports[missing] = () => false;
            const publish = vi.fn(ports.writeLab); ports.writeLab = publish;
            expect(createQemuOwnedDataApplication(ports).snapshotLab("create", { labId: "lab", snapshotName: "baseline" })).toMatchObject({
                ok: false, error: missing === "fileExists" ? "disk-image-not-found" : "qemu-img-unavailable", hint: expect.any(String),
            });
            expect(publish).not.toHaveBeenCalled();
        }
    });

    it("makes the disk of a machine that never started before its snapshot", () => {
        const { ports, lab } = dataPorts(); lab.image.sourceImage = "/images/base";
        let made = false; ports.fileExists = () => made; ports.materializeDisk = () => { made = true; return { ok: true }; };
        const execute = vi.fn(ports.executeSnapshot); ports.executeSnapshot = execute;
        expect(createQemuOwnedDataApplication(ports).snapshotLab("create", { labId: "lab", snapshotName: "baseline" })).toMatchObject({ ok: true });
        expect(execute).toHaveBeenCalledOnce();
    });

    it("names no deleted snapshot as the current one", () => {
        for (const [active, left] of [["old", null], ["other", "other"]] as const) {
            const { ports, lab } = dataPorts(), publish = vi.fn(ports.writeLab); ports.writeLab = publish;
            lab.snapshots = ["old", "other"].map(name => ({ id: name, name, createdAt: "then", diskSnapshot: true })); lab.activeSnapshot = active;
            expect(createQemuOwnedDataApplication(ports).snapshotLab("delete", { labId: "lab", snapshotName: "old" })).toMatchObject({ ok: true });
            expect(publish).toHaveBeenCalledWith(expect.objectContaining({ activeSnapshot: left }));
        }
    });

    it("deletes an old record without a snapshot, and refuses to restore it", () => {
        const { ports, lab } = dataPorts(); lab.snapshots = [{ id: "old", name: "old", createdAt: "then", diskSnapshot: false }];
        ports.executeSnapshot = () => { throw new Error("unexpected disk command"); };
        const data = createQemuOwnedDataApplication(ports);
        expect(data.snapshotLab("restore", { labId: "lab", snapshotName: "old" })).toMatchObject({ ok: false, error: "snapshot-without-disk", hint: expect.any(String) });
        expect(data.snapshotLab("delete", { labId: "lab", snapshotName: "old" })).toMatchObject({ ok: true });
    });

    it.each([7, 0])("does not publish successful snapshot metadata after semantic failure with status %s", (status) => {
        const { ports, lab } = dataPorts();
        const execute = vi.fn(() => ({ ok: false, status })); ports.executeSnapshot = execute;
        const publish = vi.fn(ports.writeLab); ports.writeLab = publish;
        expect(createQemuOwnedDataApplication(ports).snapshotLab("create", { labId: "lab", snapshotName: "baseline" })).toMatchObject({ ok: false, error: "qemu-img-snapshot-failed" });
        expect(execute).toHaveBeenCalledExactlyOnceWith("create", "baseline", "/lab/disk", lab, 1000);
        expect(publish).not.toHaveBeenCalled();
    });

    it("refuses an invalid disk before native availability or execution", () => {
        const { ports } = dataPorts(); ports.diskPath = () => ({ ok: false, error: "disk-outside-lab" });
        const available = vi.fn(ports.qemuImgAvailable); ports.qemuImgAvailable = available;
        const execute = vi.fn(ports.executeSnapshot); ports.executeSnapshot = execute;
        const publish = vi.fn(ports.writeLab); ports.writeLab = publish;
        expect(createQemuOwnedDataApplication(ports).snapshotLab("create", { labId: "lab", snapshotName: "baseline" })).toMatchObject({ ok: false, error: "qemu-img-snapshot-failed", result: { ok: false, error: "disk-outside-lab" } });
        expect(available).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
        expect(publish).not.toHaveBeenCalled();
    });

    it("propagates the exact native fault without publishing snapshot metadata", () => {
        const { ports, lab } = dataPorts();
        const fault = new Error("snapshot execution failed");
        const execute = vi.fn(() => { throw fault; }); ports.executeSnapshot = execute;
        const publish = vi.fn(ports.writeLab); ports.writeLab = publish;
        const application = createQemuOwnedDataApplication(ports);
        let caught: unknown;
        try { application.snapshotLab("create", { labId: "lab", snapshotName: "baseline" }); }
        catch (error) { caught = error; }
        expect(caught).toBe(fault);
        expect(execute).toHaveBeenCalledExactlyOnceWith("create", "baseline", "/lab/disk", lab, 1000);
        expect(publish).not.toHaveBeenCalled();
    });

    it("lists snapshots while running without observing or changing the disk", () => {
        const { ports, lab } = dataPorts(); lab.runtimeState = "running";
        const snapshots = [{ id: "baseline", name: "baseline", createdAt: "before", diskSnapshot: true }];
        lab.snapshots = snapshots; lab.activeSnapshot = "baseline";
        const disk = vi.fn(ports.diskPath); ports.diskPath = disk;
        const execute = vi.fn(ports.executeSnapshot); ports.executeSnapshot = execute;
        const publish = vi.fn(ports.writeLab); ports.writeLab = publish;
        expect(createQemuOwnedDataApplication(ports).snapshotLab("list", { labId: "lab" })).toEqual({ ok: true, ownerId: "owner", labId: "lab", snapshots, activeSnapshot: "baseline" });
        expect(disk).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
        expect(publish).not.toHaveBeenCalled();
    });

    it.each(["create", "restore", "delete"])("passes an admitted %s request and changes activeSnapshot only on restore", (action) => {
        const { ports, lab } = dataPorts(); lab.activeSnapshot = "previous";
        lab.snapshots = action === "create" ? [] : [{ id: "baseline", name: "baseline", createdAt: "before", diskSnapshot: true }];
        const execute = vi.fn(ports.executeSnapshot); ports.executeSnapshot = execute;
        const publish = vi.fn(ports.writeLab); ports.writeLab = publish;
        const result = createQemuOwnedDataApplication(ports).snapshotLab(action, { labId: "lab", snapshotName: "baseline" });
        expect(result).toMatchObject({ ok: true, action, snapshotName: "baseline" });
        expect(execute).toHaveBeenCalledExactlyOnceWith(action, "baseline", "/lab/disk", lab, 1000);
        expect(publish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            updatedAt: "now", activeSnapshot: action === "restore" ? "baseline" : "previous",
            snapshots: action === "delete" ? [] : [expect.objectContaining({ name: "baseline", diskSnapshot: true })],
        }));
    });

    it.each(["restore", "delete"])("names a snapshot of an earlier version that may be meant, and does not touch it on %s", (action) => {
        const { ports, lab } = dataPorts();
        lab.snapshots = [{ id: "2", name: "2", createdAt: "before", diskSnapshot: true }];
        const execute = vi.fn(ports.executeSnapshot), publish = vi.fn(ports.writeLab); ports.executeSnapshot = execute; ports.writeLab = publish;
        const data = createQemuOwnedDataApplication(ports);
        expect(data.snapshotLab(action, { labId: "lab", snapshotName: "버전 2" })).toMatchObject({ ok: false, error: "snapshot-not-found", hint: expect.stringContaining('snapshotId "2"') });
        expect(data.snapshotLab(action, { labId: "lab", snapshotName: "없음" })).not.toHaveProperty("hint");
        expect(execute).not.toHaveBeenCalled(); expect(publish).not.toHaveBeenCalled();
        expect(data.snapshotLab("create", { labId: "lab", snapshotName: "버전 2" })).toMatchObject({ ok: true, snapshotName: expect.stringMatching(/^2-/) });
    });

    it.each(["restore", "delete"])("accepts a listed snapshot ID for %s", (action) => {
        const { ports, lab } = dataPorts(); lab.activeSnapshot = "previous";
        lab.snapshots = [{ id: "baseline", name: "baseline", createdAt: "before", diskSnapshot: true }];
        const execute = vi.fn(ports.executeSnapshot); ports.executeSnapshot = execute;
        const publish = vi.fn(ports.writeLab); ports.writeLab = publish;
        const application = createQemuOwnedDataApplication(ports);
        const listing = application.snapshotLab("list", { labId: "lab" });
        expect(listing).toMatchObject({ ok: true, snapshots: lab.snapshots });
        const snapshotId = (listing as { snapshots: Array<{ id: string }> }).snapshots[0].id;
        expect(snapshotId).toBe("baseline");
        expect(application.snapshotLab(action, { labId: "lab", snapshotId })).toMatchObject({ ok: true, action, snapshotName: "baseline" });
        expect(execute).toHaveBeenCalledExactlyOnceWith(action, "baseline", "/lab/disk", lab, 1000);
        expect(publish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            activeSnapshot: action === "restore" ? "baseline" : "previous",
            snapshots: action === "delete" ? [] : lab.snapshots,
        }));
    });

    it.each(["restore", "delete"])("uses the stored snapshot name when an admitted ID differs on %s", (action) => {
        const { ports, lab } = dataPorts(); lab.activeSnapshot = "previous";
        lab.snapshots = [{ id: "record-42", name: "baseline", createdAt: "before", diskSnapshot: true }];
        const execute = vi.fn(ports.executeSnapshot); ports.executeSnapshot = execute;
        const publish = vi.fn(ports.writeLab); ports.writeLab = publish;
        expect(createQemuOwnedDataApplication(ports).snapshotLab(action, { labId: "lab", snapshotId: "record-42" })).toMatchObject({ ok: true, action, snapshotName: "baseline" });
        expect(execute).toHaveBeenCalledExactlyOnceWith(action, "baseline", "/lab/disk", lab, 1000);
        expect(publish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            activeSnapshot: action === "restore" ? "baseline" : "previous",
            snapshots: action === "delete" ? [] : [{ id: "record-42", name: "baseline", createdAt: "before", diskSnapshot: true }],
        }));
    });

    it.each(["restore", "delete"])("refuses unknown snapshot IDs without normalizing them into names on %s", (action) => {
        const { ports, lab } = dataPorts(); lab.activeSnapshot = "previous";
        lab.snapshots = [{ id: "clean-base", name: "clean-base", createdAt: "before", diskSnapshot: true }];
        const before = JSON.stringify(lab);
        const disk = vi.fn(ports.diskPath); ports.diskPath = disk;
        const available = vi.fn(ports.qemuImgAvailable); ports.qemuImgAvailable = available;
        const execute = vi.fn(ports.executeSnapshot); ports.executeSnapshot = execute;
        const publish = vi.fn(ports.writeLab); ports.writeLab = publish;
        const application = createQemuOwnedDataApplication(ports);
        for (const snapshotId of ["missing", "Clean Base"]) {
            expect(application.snapshotLab(action, { labId: "lab", snapshotId })).toMatchObject({ ok: false, error: "snapshot-not-found" });
            expect(JSON.stringify(lab)).toBe(before);
        }
        expect(disk).not.toHaveBeenCalled();
        expect(available).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
        expect(publish).not.toHaveBeenCalled();
    });

    it.each(["restore", "delete"])("refuses a matched ID with an invalid or noncanonical stored name on %s", (action) => {
        const { ports, lab } = dataPorts(); lab.activeSnapshot = "previous";
        const disk = vi.fn(ports.diskPath); ports.diskPath = disk;
        const available = vi.fn(ports.qemuImgAvailable); ports.qemuImgAvailable = available;
        const execute = vi.fn(ports.executeSnapshot); ports.executeSnapshot = execute;
        const publish = vi.fn(ports.writeLab); ports.writeLab = publish;
        const application = createQemuOwnedDataApplication(ports);
        for (const name of ["..", "Baseline"]) {
            lab.snapshots = [
                { id: "invalid-record", name, createdAt: "before", diskSnapshot: true },
                { id: "baseline", name: "baseline", createdAt: "before", diskSnapshot: true },
            ];
            const before = JSON.stringify(lab);
            expect(application.snapshotLab(action, { labId: "lab", snapshotId: "invalid-record" })).toMatchObject({ ok: false, error: "invalid-snapshot-name" });
            expect(JSON.stringify(lab)).toBe(before);
        }
        expect(disk).not.toHaveBeenCalled();
        expect(available).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
        expect(publish).not.toHaveBeenCalled();
    });

    it("retains the completed native effect when snapshot publication throws", () => {
        const { ports, lab } = dataPorts();
        const fault = new Error("snapshot publication failed"), effects: string[] = [];
        const execute = vi.fn(() => { effects.push("created baseline"); return { ok: true, status: 0 }; }); ports.executeSnapshot = execute;
        const publish = vi.fn(() => { throw fault; }); ports.writeLab = publish;
        let caught: unknown;
        try { createQemuOwnedDataApplication(ports).snapshotLab("create", { labId: "lab", snapshotName: "baseline" }); }
        catch (error) { caught = error; }
        expect(caught).toBe(fault);
        expect(effects).toEqual(["created baseline"]);
        expect(execute).toHaveBeenCalledExactlyOnceWith("create", "baseline", "/lab/disk", lab, 1000);
        expect(publish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ snapshots: [expect.objectContaining({ name: "baseline", diskSnapshot: true })] }));
        expect(lab.snapshots).toBeUndefined();
    });
});
