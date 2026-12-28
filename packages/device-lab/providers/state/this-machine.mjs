import { createHash } from "crypto";
import { existsSync, readFileSync } from "fs";

/** @type {string|null|undefined} */
let known;

/** Tells this computer from others that may see the same files, whatever its name is now. Null where nothing tells that:
 * a container has process numbers of its own, and often the machine ID of its image.
 *
 * Only Linux computers share home folders over a network in practice, and there the system has an ID for it. The home of
 * a Mac or a Windows computer is its own, so its kind is enough to tell it from the containers that see parts of it.
 * @returns {string|null} */
export function thisMachine() {
    if (known === undefined) known = read();
    return known;
}

function read() {
    if (process.platform !== "linux") return process.platform;
    if (process.env.container || existsSync("/.dockerenv") || existsSync("/run/.containerenv")) return null;
    try {
        const id = readFileSync("/etc/machine-id", "utf8").trim();
        return /^[a-f0-9]{32}$/.test(id) ? `linux:${createHash("sha256").update(`ccc ${id}`).digest("hex").slice(0, 32)}` : null;
    } catch { return null; }
}
