/** Two names must not give the same id. 32 bits are plenty for the devices of one project. @param {string} text */
function fingerprint(text) {
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
    return hash.toString(36).padStart(7, "0");
}

/** The id part of a name the user chose. Ids hold small letters, digits and `-` only; `kept` names further
 *  characters. A name that loses other letters on the way, or its end, gets a fingerprint of the whole name.
 * @param {unknown} value
 * @param {{fallback: string, kept?: string, limit?: number}} options
 * @returns {string} empty only for an empty name */
export function deviceNameSlug(value, { fallback, kept = "", limit = 48 }) {
    // The same Korean name arrives in two spellings, depending on the computer that typed it.
    const name = String(value ?? "").normalize("NFC").trim().toLowerCase();
    if (!name) return "";
    const slug = [...name].map(character => /[a-z0-9]/.test(character) || kept.includes(character) ? character : "-").join("")
        .replace(/-{2,}/g, "-").replace(/^-+|-+$/g, "");
    const whole = slug && slug.length <= limit && !/[^\u0000-\u007f]/.test(name);
    return whole ? slug : `${slug.slice(0, limit).replace(/-+$/, "") || fallback}-${fingerprint(name)}`;
}

/** A device has a folder of its id beside the records of its backend, and Windows cannot make a folder of every name.
 * @param {string} id @returns {string | null} what to say about an id that a new device cannot have */
export function newDeviceIdFault(id) {
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(id)) return "A device id has 1 to 128 letters, digits, dots, dashes and underscores. Choose another one, or leave it out.";
    const taken = /^(?:operations$|devices\.|\.+$)/i.test(id);
    const unknownToWindows = id.endsWith(".") || /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(id);
    return taken || unknownToWindows ? `The id ${id} is needed by CCC or by the system. Choose another one, or leave it out.` : null;
}

/** Windows and macOS keep both devices in one folder when only the case of the letters differs.
 * @param {unknown} one @param {unknown} other */
export function sameDeviceFolder(one, other) {
    return typeof one === "string" && typeof other === "string" && one.toLowerCase() === other.toLowerCase();
}

/** What to say when a new device cannot have this id beside the ones there are, or null.
 * @param {{id?: unknown}[]} devices @param {string} id @returns {string | null} */
export function newDeviceFault(devices, id) {
    return newDeviceIdFault(id) ?? (devices.some(device => sameDeviceFolder(device.id, id)) ? `Device already exists for this owner: ${id}` : null);
}
