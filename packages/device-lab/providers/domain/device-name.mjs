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
