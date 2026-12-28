import { chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync } from "fs";
import { dirname, isAbsolute, relative, sep } from "path";
import { writeFileAtomically } from "../state/shared-mutation-lock.mjs";

const KEY_LIMIT_BYTES = 64 * 1024;

/** @param {string} root @param {string} file */
function inside(root, file) {
    let real;
    try { real = realpathSync(root); } catch { return false; }
    const child = relative(real, file);
    return child !== "" && child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child);
}

/** The key file ssh may be given. A record can name any file of this computer, so only what the container can read itself is used:
 * a key of the `readable` folder as it is, and one of the project, which a container can replace at any moment, as a copy.
 * @param {string} path @param {{readable: string, project: string, copy: string}} places
 * @returns {{ok: true, path: string} | {ok: false}} */
export function usableVmKey(path, { readable, project, copy }) {
    let descriptor;
    try {
        // A link in the project can be turned around later, so ssh gets the file it leads to now.
        const known = realpathSync(path);
        if (inside(readable, known)) return { ok: true, path: known };
        descriptor = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
        const opened = fstatSync(descriptor, { bigint: true });
        const real = realpathSync(path), named = lstatSync(real, { bigint: true });
        // The way there may have been changed while the file was opened.
        if (!inside(project, real) || !opened.isFile() || opened.dev !== named.dev || opened.ino !== named.ino || opened.size > KEY_LIMIT_BYTES) return { ok: false };
        mkdirSync(dirname(copy), { recursive: true, mode: 0o700 });
        writeFileAtomically(copy, readFileSync(descriptor));
        chmodSync(copy, 0o600);
        return { ok: true, path: copy };
    } catch { return { ok: false }; }
    finally { if (descriptor !== undefined) closeSync(descriptor); }
}
