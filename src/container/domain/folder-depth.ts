import { CccError } from "../../failure/domain/index.js";

/** Measured with Docker Desktop on Windows: a mounted folder that lies deeper below its drive answers "Input/output error" to
 *  everybody in the container but root. How deep something lies inside of the mounted folder does not matter. */
export const DEEPEST_FOLDER = 16;

/** Undefined for a path without a drive letter. Only Windows has the limit. */
export function levelsBelowDrive(path: string): number | undefined {
    const [, inside] = /^[A-Za-z]:[\\/](.*)$/s.exec(path) ?? [];
    return inside?.split(/[\\/]/).filter(Boolean).length;
}

/** `own`: a folder of CCC, not of the user. Undefined if a container can read the folder. */
export function tooDeep(path: string, own = false): CccError | undefined {
    const levels = levelsBelowDrive(path);
    if (levels === undefined || levels <= DEEPEST_FOLDER) return undefined;
    return new CccError("folder-deep", `A container cannot read ${path}. It lies ${levels} levels below the drive, and Docker Desktop on Windows manages ${DEEPEST_FOLDER}.\n`
        + (own ? "Set CCC_HOME to a folder with a shorter path." : "Move the project to a shorter path, or work on this computer without a container."));
}
