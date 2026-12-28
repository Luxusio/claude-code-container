import { fstatSync, lstatSync, promises } from "fs";

// A file number of Windows has 64 bits. An ordinary number of JavaScript keeps 53 of them, so another file could look like the same one.
/** What stands at this path now. A link is not followed. @param {string} path */
export const statOfPath = path => lstatSync(path, { bigint: true });
/** @param {string} path */
export const statOfPathAsync = path => promises.lstat(path, { bigint: true });
/** @param {number} descriptor */
export const statOfOpened = descriptor => fstatSync(descriptor, { bigint: true });

/** @param {import("./file-identity.mjs").FileNumbers} file */
function exact(file) {
    if (typeof file.dev !== "bigint" || typeof file.ino !== "bigint") throw new TypeError("File numbers must be read with bigint.");
    return file;
}
/** Whether both are the same file or folder. @param {import("./file-identity.mjs").FileNumbers} left @param {import("./file-identity.mjs").FileNumbers} right */
export const sameFile = (left, right) => exact(left).dev === exact(right).dev && left.ino === right.ino;

/** Whether an opened file is an ordinary one with a single name, and still the one at its path. Windows may leave a number of the path out.
 * @param {import("node:fs").BigIntStats} opened @param {import("node:fs").BigIntStats} path @param {number} [size] */
export function sameOpenedFile(opened, path, size) {
    exact(opened); exact(path);
    return opened.isFile() && path.isFile() && !path.isSymbolicLink() && opened.nlink === 1n && path.nlink === 1n
        && (opened.dev === 0n || path.dev === 0n || opened.dev === path.dev)
        && (opened.ino === 0n || path.ino === 0n || opened.ino === path.ino)
        && (size === undefined || opened.size === BigInt(size) && path.size === BigInt(size));
}

/** Whether both are the same real folder. Without numbers the time it was made decides.
 * @param {import("node:fs").BigIntStats} left @param {import("node:fs").BigIntStats} right */
export function sameDirectory(left, right) {
    exact(left); exact(right);
    if (!left.isDirectory() || !right.isDirectory() || left.isSymbolicLink() || right.isSymbolicLink()) return false;
    const leftHasNumbers = left.dev !== 0n && left.ino !== 0n, rightHasNumbers = right.dev !== 0n && right.ino !== 0n;
    if (leftHasNumbers || rightHasNumbers) return leftHasNumbers && rightHasNumbers && sameFile(left, right);
    return left.birthtimeNs > 0n && left.birthtimeNs === right.birthtimeNs;
}
