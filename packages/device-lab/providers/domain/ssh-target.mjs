const HOST = /^[A-Za-z0-9._:][A-Za-z0-9._:-]{0,254}$/;
const USER = /^[A-Za-z0-9._][A-Za-z0-9._-]{0,63}$/;

/** The part of an SSH target that is no plain host or user name. A part that is not set is no fault.
 * @param {{host?:unknown,user?:unknown}|null|undefined} target @returns {"host"|"user"|null} */
export function sshTargetFault(target) {
    const wrong = (/** @type {unknown} */ value, /** @type {RegExp} */ rule) => value !== undefined && value !== null && value !== ""
        && (typeof value !== "string" || !rule.test(value));
    return wrong(target?.host, HOST) ? "host" : wrong(target?.user, USER) ? "user" : null;
}
