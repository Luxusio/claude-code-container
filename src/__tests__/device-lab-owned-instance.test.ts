import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ownerId } from "@ccc/device-lab/providers/context.mjs";
import { usableVmKey } from "@ccc/device-lab/providers/adapters/vm-key.mjs";
import { instanceOfAnotherProject, instanceOwned, macosRecordOwned } from "@ccc/device-lab/providers/domain/owned-instance.mjs";
import { claimOwnerDevice, knownOwnerDevices, ownerStateDir, readOwnerDevices, updateOwnerDevice, writeOwnerDevices } from "@ccc/device-lab/providers/state/device-store.mjs";
import { handleMacosTool } from "@ccc/device-lab/providers/backends/macos-vm.mjs";
import { cleanupFakeMacosMcpContext, createFakeMacosMcpContext, type FakeMacosMcpContext } from "./helpers/fake-macos-mcp-fixture.js";
import { isolateDeviceLabTestEnvironment } from "./helpers/device-lab-test-environment.js";

const text = (result: Awaited<ReturnType<typeof handleMacosTool>>) => (result?.content as Array<{ text?: string }>)[0].text ?? "";

describe("the project a machine belongs to", () => {
    const owner = "0123456789abcdef";

    it("stands in the name of the machine", () => {
        expect(instanceOwned(owner, `ccc-${owner}-mac`)).toBe(true);
        for (const name of ["my-own-mac", "ccc-fedcba9876543210-mac", `ccc-${owner}`, "", undefined, null, 7]) expect(instanceOwned(owner, name), String(name)).toBe(false);
        expect(instanceOwned("", "ccc--mac")).toBe(false);
    });

    it("tells a machine of another project from an image", () => {
        expect(instanceOfAnotherProject(owner, "ccc-fedcba9876543210-mac")).toBe(true);
        for (const name of [`ccc-${owner}-mac`, "ghcr.io/cirruslabs/macos-sequoia-base:latest", "my-own-mac", undefined]) expect(instanceOfAnotherProject(owner, name), String(name)).toBe(false);
    });

    it("is asked for every machine that a record names", () => {
        const own = `ccc-${owner}-mac`;
        expect(macosRecordOwned(owner, undefined)).toBe(true);
        expect(macosRecordOwned(owner, { providerInstance: own, restoreRecovery: null, snapshots: [{ providerInstance: own }] })).toBe(true);
        expect(macosRecordOwned(owner, { providerInstance: "my-own-mac" })).toBe(false);
        expect(macosRecordOwned(owner, { providerInstance: own, restoreRecovery: { candidateProviderInstance: "my-own-mac" } })).toBe(false);
        expect(macosRecordOwned(owner, { providerInstance: own, snapshots: [{ providerInstance: own }, { providerInstance: "my-own-mac" }] })).toBe(false);
    });
});

describe.runIf(process.platform !== "win32")("the key ssh gets for a VM", () => {
    let root: string, places: { readable: string; project: string; copy: string };
    beforeEach(() => {
        root = realpathSync(mkdtempSync(join(tmpdir(), "ccc-vm-key-")));
        places = { readable: join(root, ".ssh"), project: join(root, "project"), copy: join(root, "private/keys/vm") };
        for (const folder of [places.readable, places.project, join(root, "elsewhere")]) mkdirSync(folder);
        for (const file of [".ssh/id", "project/id", "elsewhere/id"]) writeFileSync(join(root, file), file, { mode: 0o644 });
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    it("is used where it is when it lies in the readable folder", () => {
        expect(usableVmKey(join(places.readable, "id"), places)).toEqual({ ok: true, path: join(places.readable, "id") });
        expect(existsSync(places.copy)).toBe(false);
    });

    it("is a private copy when it lies in the project", () => {
        expect(usableVmKey(join(places.project, "id"), places)).toEqual({ ok: true, path: places.copy });
        expect(readFileSync(places.copy, "utf8")).toBe("project/id");
        expect(lstatSync(places.copy).mode & 0o777).toBe(0o600);
    });

    it("is never a file of another place, however it is named", () => {
        symlinkSync(join(root, "elsewhere/id"), join(places.project, "link"));
        symlinkSync(join(root, "elsewhere"), join(places.project, "folder"));
        for (const path of [join(root, "elsewhere/id"), join(places.project, "link"), join(places.project, "folder/id"), join(places.project, "../elsewhere/id"), join(places.project, "missing"), places.project]) {
            expect(usableVmKey(path, places), path).toEqual({ ok: false });
        }
        expect(existsSync(places.copy)).toBe(false);
    });

    it("stays the file that a link led to when it was looked at", () => {
        const link = join(places.project, "link");
        symlinkSync(join(places.readable, "id"), link);
        expect(usableVmKey(link, places)).toEqual({ ok: true, path: join(places.readable, "id") });
    });

    it("takes the place of what stood at the copy without writing through it", () => {
        const outside = join(root, "elsewhere/id");
        mkdirSync(dirname(places.copy), { recursive: true });
        linkSync(outside, places.copy);
        expect(usableVmKey(join(places.project, "id"), places).ok).toBe(true);
        expect(readFileSync(outside, "utf8")).toBe("elsewhere/id");
    });
});

describe("the records of a container", () => {
    let home: string, restore: () => void;
    const host = () => join(home, ".ccc/devices/owners", ownerId(), "macos");
    const own = () => join(home, ".ccc/own-devices");
    beforeEach(() => {
        home = mkdtempSync(join(tmpdir(), "ccc-own-devices-"));
        restore = isolateDeviceLabTestEnvironment(home);
        mkdirSync(host(), { recursive: true });
        writeFileSync(join(host(), "devices.json"), JSON.stringify({ devices: [{ id: "of-host" }] }));
    });
    afterEach(() => { restore(); rmSync(home, { recursive: true, force: true }); });

    it("are those of the host outside a container", () => {
        expect(ownerStateDir("macos")).toBe(host());
        writeOwnerDevices("macos", [{ id: "changed" }]);
        expect(JSON.parse(readFileSync(join(host(), "devices.json"), "utf8")).devices).toEqual([{ id: "changed" }]);
    });

    it("begin with those of the host and leave them as they are", () => {
        mkdirSync(own());
        const before = readFileSync(join(host(), "devices.json"), "utf8");
        expect(readOwnerDevices("macos")).toEqual([{ id: "of-host" }]);
        claimOwnerDevice("macos", { id: "of-container" });
        expect(readOwnerDevices("macos")).toEqual([{ id: "of-host" }, { id: "of-container" }]);
        updateOwnerDevice("macos", "of-host", (device: object) => ({ ...device, status: "stopped" }));
        expect(knownOwnerDevices("macos").map(device => (device as { id: string }).id)).toEqual(["of-host", "of-container"]);
        expect(readFileSync(join(host(), "devices.json"), "utf8")).toBe(before);
        expect(existsSync(join(own(), "macos/devices.json"))).toBe(true);
    });
});

describe("a macOS VM with a record that names something else", () => {
    let context: FakeMacosMcpContext;
    beforeEach(() => { context = createFakeMacosMcpContext(); });
    afterEach(() => cleanupFakeMacosMcpContext(context));
    const record = (device: Record<string, unknown>) => writeOwnerDevices("macos", [{ id: "mac", backend: "macos-vm", status: "running", provider: "tart", ...device }]);
    const log = () => existsSync(context.logPath) ? readFileSync(context.logPath, "utf8") : "";

    it("runs nothing for a machine that is not of this project", async () => {
        const devices = { providerInstance: "my-own-mac", ssh: { user: "ccc", host: "192.0.2.9" } };
        for (const [tool, args] of [["device_stop", {}], ["device_delete", { force: true }], ["device_start", {}], ["device_exec", { command: "id" }], ["device_snapshot_create", { name: "copy" }]] as const) {
            record(devices);
            const result = await handleMacosTool(tool, { backend: "macos-vm", deviceId: "mac", ...args });
            expect(result?.isError, tool).toBe(true);
            expect(text(result), tool).toContain("not of this project");
            expect(readOwnerDevices("macos"), tool).toHaveLength(1);
        }
        expect(log()).not.toMatch(/my-own-mac|^ssh /m);
    });

    it("makes no VM from one of another project", async () => {
        const result = await handleMacosTool("device_create", { backend: "macos-vm", name: "copy", provider: "tart", sourceImage: "ccc-fedcba9876543210-mac", image: "ccc-fedcba9876543210-mac" });
        expect(result?.isError).toBe(true);
        expect(text(result)).toContain("another project");
        expect(log()).not.toContain("clone");
    });

    it("connects to the address Tart names, with nothing of the settings and the agent of the person", async () => {
        record({ providerInstance: `ccc-${ownerId()}-mac`, ssh: { user: "ccc", host: "198.51.100.7", hostFound: true } });
        const result = await handleMacosTool("device_exec", { deviceId: "mac", command: "whoami" });
        expect(result?.isError, text(result)).not.toBe(true);
        const ssh = log().split("\n").filter(line => line.startsWith("ssh "));
        expect(ssh).toHaveLength(1);
        expect(ssh[0]).toContain("-F none -o IdentityAgent=none -o IdentitiesOnly=yes");
        expect(ssh[0]).toContain(" ccc@192.0.2.44 ");
        expect(log()).not.toContain("198.51.100.7");
    });

    it("says what to do about a key that may not be used", async () => {
        const key = join(context.homeDir, "private-key");
        writeFileSync(key, "key");
        record({ providerInstance: `ccc-${ownerId()}-mac`, ssh: { user: "ccc", keyPath: key } });
        const result = await handleMacosTool("device_exec", { deviceId: "mac", command: "whoami" });
        expect(result?.isError).toBe(true);
        expect(text(result)).toMatch(/project folder|ssh-key-path/);
        expect(log()).not.toMatch(/^ssh /m);
    });
});
