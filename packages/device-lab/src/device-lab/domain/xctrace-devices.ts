export interface XctraceDevice {
    name: string;
    udid: string;
    version: string;
    connection: "usb" | "wifi";
    availability: "available" | "unavailable";
    raw: string;
}

/** An iPhone or iPad. A Mac and a simulator have a UUID instead. */
const DEVICE_UDID = /^(?:[0-9a-f]{8}-[0-9a-f]{16}|[0-9a-f]{40})$/i;
const VERSION = /^\d+(?:\.\d+)+$/;
const NETWORK = /^(?:network|wifi|wi-fi)$/i;
const UNAVAILABLE = /^(?:unavailable|not available|disconnected|offline)$/i;
const OTHER_DEVICE = /\bApple (?:Watch|TV|Vision)\b/i;

/** A name says nothing about the kind of device, because people choose it. A line is `name (version) (UDID)`, sometimes with more remarks. */
function parseLine(raw: string, offline: boolean): XctraceDevice | null {
    const remarks: string[] = [];
    let rest = raw, udid = "";
    for (let match; (match = /^(.*?)\s*\(([^()]*)\)$/.exec(rest));) {
        const value = match[2].trim();
        rest = match[1];
        if (!udid && DEVICE_UDID.test(value)) udid = value;
        else if (udid && VERSION.test(value)) {
            if (!rest || OTHER_DEVICE.test(rest)) return null;
            return {
                name: rest, udid, version: value, raw,
                connection: remarks.some(remark => NETWORK.test(remark)) ? "wifi" : "usb",
                availability: offline || remarks.some(remark => UNAVAILABLE.test(remark)) ? "unavailable" : "available",
            };
        } else remarks.push(value);
    }
    return null;
}

/** The iPhones and iPads in the answer of `xcrun xctrace list devices`. */
export function parseXctraceDevices(text: unknown): XctraceDevice[] {
    const devices: XctraceDevice[] = [];
    let section = "";
    for (const line of String(text || "").split(/\r?\n/).map(value => value.trim())) {
        const heading = /^==\s*(.*?)\s*==$/.exec(line);
        if (heading) { section = heading[1].toLowerCase(); continue; }
        const device = section.includes("simulator") ? null : parseLine(line, section.includes("offline"));
        if (device) devices.push(device);
    }
    return devices;
}
