import { join } from "node:path";
import type { AdbDaemonWebUsbDevice } from "@yume-chan/adb-daemon-webusb";
import { ServerError } from "../../../server/adapters/errors.js";
import { featureDirectory } from "../../../server/adapters/json-store.js";
import { Unfit, type May, type Running } from "../../ports/index.js";
import { leadPhone, type Owns } from "./lent.js";
import { keyAt, linkTo, type Link, type Way } from "./link.js";

/** The user has to find the question on the phone and answer it. */
const allowMs = 60_000, oldest = 30;
/** Read only when somebody wants a phone, because it is a program for each system. */
async function connected(): Promise<AdbDaemonWebUsbDevice[]> {
    const [{webusb},{AdbDaemonWebUsbDeviceManager}] = await Promise.all([import("usb"),import("@yume-chan/adb-daemon-webusb")]);
    return new AdbDaemonWebUsbDeviceManager(webusb as unknown as USB).getDevices();
}
/** CCC holds the phone itself, and nobody else reaches it meanwhile. An adb server would hand it to every program on this computer. */
const byCable = (device: AdbDaemonWebUsbDevice): Way => async () => {
    let connection;
    try { connection = await device.connect(); }
    catch (error) { throw new ServerError("phone-busy","Another program holds the phone, such as Android Studio or adb. Ask the user to close it: " + (error as Error).message); }
    return {connection,close() { void device.raw.close().catch(() => undefined); }};
};
async function reach(serial: string, gone?: () => void): Promise<Link> {
    const device = (await connected()).find(d => d.serial === serial);
    if (!device) throw new ServerError("phone-missing","The phone is not connected. Ask the user to connect it with a cable, and to turn on USB debugging in its developer options.");
    return linkTo(byCable(device),{limit:allowMs,keys:keyAt(join(featureDirectory("borrow"),"phone-key"),true),gone});
}
/** Phones of the user, held by a cable. */
export const phones = {
    async serials(): Promise<string[]> { return (await connected()).map(d => d.serial); },
    /** The phone asks its user whether this computer may do that. */
    async meet(serial: string): Promise<{name: string}> {
        let link: Link;
        try { link = await reach(serial); }
        catch (error) { if (error instanceof Unfit) throw new ServerError("phone-refused","The phone did not allow it."); throw error; }
        try {
            const [name,version] = (await link.shell("getprop ro.product.model; getprop ro.build.version.sdk")).trim().split("\n").map(l => l.trim());
            if (!(Number(version) >= oldest)) throw new ServerError("phone-old","Phones need Android 11 or newer.");
            return {name:name || "휴대폰"};
        } finally { await link.close(); }
    },
    async start(serial: string, may: May, owns: Owns, gone: () => void): Promise<Running> {
        const link = await reach(serial,gone);
        try { return await leadPhone(link,may,owns); } catch (error) { await link.close(); throw error; }
    },
};
export type Phones = typeof phones;
