import { join } from "node:path";
import type { AdbDaemonWebUsbDevice } from "@yume-chan/adb-daemon-webusb";
import { ServerError } from "../../../server/adapters/errors.js";
import { featureDirectory } from "../../../server/adapters/json-store.js";
import { Unfit, type May, type Running } from "../../ports/index.js";
import { leadPhone, type Owns } from "./lent.js";
import { keyAt, linkTo, type Link, type Way } from "./link.js";

/** The user has to find the question on the phone and answer it. */
const allowMs = 60_000, oldest = 30;
/** Read only when somebody wants a phone, because it is a program for each system. `isBarred`: there is something on USB that this computer does not let CCC open. It could be the phone. */
async function connected(): Promise<{phones: AdbDaemonWebUsbDevice[]; isBarred: boolean}> {
    // The other one that it has, `webusb`, knows only what somebody chose in a dialog before.
    const [{usb},{AdbDaemonWebUsbDeviceManager}] = await Promise.all([import("usb").catch(() => { throw new ServerError("phone-unsupported","This CCC lacks the part with which this computer reads phones on a cable. Tell the user: install CCC again. Until then a new Android can stand in for the phone."); }),import("@yume-chan/adb-daemon-webusb")]);
    const phones: AdbDaemonWebUsbDevice[] = [];
    let isBarred = false;
    // One after the other: a device tells what it is only when it is opened, and one that refuses that hides no other.
    for (const device of await usb.getDevices()) try {
        const only = {getDevices:() => Promise.resolve([device]),addEventListener:usb.addEventListener.bind(usb),removeEventListener:usb.removeEventListener.bind(usb)};
        phones.push(...await new AdbDaemonWebUsbDeviceManager(only as unknown as USB).getDevices());
    } catch { isBarred = true; }
    return {phones,isBarred};
}
const barred = () => new ServerError("phone-barred","CCC found no phone that this computer lets it open. Tell the user: connect it with a cable and turn on USB debugging in its developer options. If it is so already, " + (process.platform === "linux" ? "install the package android-sdk-platform-tools-common, or the udev rules for Android of their system, and connect it again."
    : "close Android Studio and adb. If that does not help, install the USB driver of its maker, and connect it again."));
/** CCC holds the phone itself, and nobody else reaches it meanwhile. An adb server would hand it to every program on this computer. */
const byCable = (device: AdbDaemonWebUsbDevice): Way => async () => {
    let connection;
    try { connection = await device.connect(); }
    catch (error) {
        if (/permission|access|not supported|driver/i.test((error as Error).message)) throw barred();
        throw new ServerError("phone-busy","Another program holds the phone, such as Android Studio or adb. Ask the user to close it: " + (error as Error).message);
    }
    return {connection,close() { void device.raw.close().catch(() => undefined); }};
};
async function reach(serial: string, gone?: () => void): Promise<Link> {
    const {phones,isBarred} = await connected(), device = phones.find(d => d.serial === serial);
    if (!device && isBarred) throw barred();
    if (!device) throw new ServerError("phone-missing","The phone is not connected. Ask the user to connect it with a cable, and to turn on USB debugging in its developer options.");
    return linkTo(byCable(device),{limit:allowMs,keys:keyAt(join(featureDirectory("borrow"),"phone-key"),true),gone});
}
/** Phones of the user, held by a cable. */
export const phones = {
    async serials(): Promise<string[]> {
        const {phones,isBarred} = await connected();
        if (!phones.length && isBarred) throw barred();
        return phones.map(d => d.serial);
    },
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
