import { describe, expect, it } from "vitest";
import { attachmentDuplicate } from "../../../packages/device-lab/providers/domain/physical-attachment.mjs";
import { deviceNameSlug, newDeviceFault, newDeviceIdFault } from "../../../packages/device-lab/providers/domain/device-name.mjs";
import { slug } from "../../../packages/device-lab/providers/context.mjs";
import { snapshotName } from "../../../packages/device-lab/providers/domain/qemu-owned-data.mjs";
import { qemuImageImportIdentity } from "../../../packages/device-lab/providers/domain/qemu-image-import.mjs";
import { brokerAndroidAvdName } from "../../../packages/device-lab/src/device-lab/domain/lifecycle/android-emulator-lifecycle.js";

describe("the id a device gets from its name", () => {
    it.each([["Pixel 8 Pro", "pixel-8-pro"], ["  My_Phone!! ", "my-phone"], ["a--b", "a-b"], ["x".repeat(48), "x".repeat(48)]])(
        "%j stays %s", (name, id) => { expect(slug(name)).toBe(id); });

    it("differs for names that an id cannot spell", () => {
        const names = ["개발용", "시험용", "개발용 2", "시험용 2", "2", "테스트 pixel", "pixel", "ß", "!!", "??", `${"x".repeat(48)}1`, `${"x".repeat(48)}2`];
        const ids = names.map(name => slug(name));
        expect(new Set(ids).size).toBe(names.length);
        for (const id of ids) expect(id).toMatch(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/);
        expect(ids.at(-1)!.length).toBeLessThanOrEqual(56);
    });

    it("is the same for both spellings of a Korean name, and at every call", () => {
        expect(slug("개발용".normalize("NFD"))).toBe(slug("개발용"));
        expect(deviceNameSlug("개발용", { fallback: "device" })).toBe("device-0l9n58k");
    });

    it("is the same rule for AVDs, disk images and snapshots", () => {
        expect(brokerAndroidAvdName("owner", {}, "개발용")).toBe(`ccc-owner-${slug("개발용")}`);
        expect(qemuImageImportIdentity({ name: "우분투 24.04" }).imageId).toMatch(/^24\.04-[a-z0-9]{7}$/);
        expect(qemuImageImportIdentity({ name: "ubuntu_24.04" }).imageId).toBe("ubuntu_24.04");
        expect(snapshotName("설치 전")).not.toBe(snapshotName("설치 후"));
        expect(snapshotName("")).toBeNull();
    });
});

describe("the id chosen for a new device", () => {
    it.each(["pixel-8", "My_Phone.2", "windows-sandbox-1", "operations-2", "devices", "com10", "console"])("%s is possible", id => {
        expect(newDeviceIdFault(id)).toBeNull();
    });
    it.each(["operations", "Operations", "devices.json", "devices.mutation.lock", ".", "..", "con", "NUL.txt", "com1", "end."])("%s is taken, and the answer says what to do", id => {
        expect(newDeviceIdFault(id)).toContain("Choose another one");
    });
    it.each(["", "a:b", "a/b", "개발용", "x".repeat(129)])("%j has a character or length that no id has", id => {
        expect(newDeviceIdFault(id)).toContain("1 to 128 letters");
    });
});

describe("a new device beside the ones there are", () => {
    it("cannot have a needed id, or one that another device has in other letter case", () => {
        expect(newDeviceFault([{ id: "Work" }], "work")).toBe("Device already exists for this owner: work");
        expect(newDeviceFault([{ id: "Work" }], "operations")).toContain("Choose another one");
        expect(newDeviceFault([{ id: "Work" }], "home")).toBeNull();
    });
    it("is the rule for attaching a phone without the broker too", () => {
        expect(attachmentDuplicate([], "devices.json", "serial", "usb")).toContain("Choose another one");
        expect(attachmentDuplicate([{ id: "Phone" }], "phone", "serial", "usb")).toContain("already exists");
        expect(attachmentDuplicate([{ id: "Phone" }], "phone-2", "serial", "usb")).toBeNull();
    });
});
