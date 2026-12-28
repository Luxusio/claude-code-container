/** Asks a phone or a guest about the file of a recording. Of a storage that is not there itself (a phone that was
 * not unlocked yet) nothing is said, so that a file is only called missing where it could have been seen.
 * @param {string} path */
export function recordedFileQuestion(path) {
    const quoted = (/** @type {string} */ value) => `'${value.replace(/'/g, "'\\''")}'`;
    const slash = path.lastIndexOf("/");
    const folder = slash < 0 ? "." : path.slice(0, slash) || "/";
    return `if [ -e ${quoted(path)} ]; then wc -c < ${quoted(path)}; elif [ -d ${quoted(folder)} ]; then echo missing; fi`;
}

/** @param {{status?:number|null,stdout?:unknown}} result
 * @returns {import('./recorded-file.mjs').RecordedFile} */
export function recordedFileAnswer(result) {
    const said = result.status === 0 ? String(result.stdout ?? "").trim() : "";
    if (said === "missing") return { state: "missing" };
    return /^\d+$/.test(said) ? { state: "present", bytes: Number(said) } : { state: "unknown" };
}
