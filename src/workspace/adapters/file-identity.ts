import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

export type DirectoryIdentity = {
    realpath: string;
    dev: string;
    ino: string;
};

export type FileIdentity = {
    dev: string;
    ino: string;
};

// Windows and macOS open a folder under other spellings of its name too: in another letter case, by its short name, or
// with accents and Hangul syllables put together or taken apart. Finder takes them apart and Git writes them together.
const windows = process.platform === "win32", mac = process.platform === "darwin";
/** Whether one folder can have several spellings here, so that a path of Git and one of the user need the observed one. */
export const hasSpellings = windows || mac;
const folded = (path: string) => windows ? path.toLowerCase() : mac ? path.normalize("NFC") : path;
/** Whether two paths or names are the same text, as far as that is certain without a look at the disk. */
export const sameSpelling = (left: string, right: string): boolean => folded(left) === folded(right);

/** Git on a Mac puts the syllables of the paths it is given together, and compares them as text with those it wrote down. */
export const spellingOfGit = (path: string, platform = process.platform): string => platform === "darwin" ? path.normalize("NFC") : path;

// Use one observed spelling before computing containment and relative links.
// Direct ownership comparisons still require their separate no-link/object
// proof; native canonical spelling alone does not establish that authority.
export function observedRealpath(path: string): string {
    return hasSpellings ? realpathSync.native(path) : realpathSync(path);
}

export function captureDirectoryIdentity(path: string): DirectoryIdentity {
    const observed = lstatSync(path, { bigint: true });
    if (!observed.isDirectory() || observed.isSymbolicLink()) {
        throw new Error(`Workspace path '${path}' must be a real directory.`);
    }
    return {
        realpath: observedRealpath(path),
        dev: observed.dev.toString(),
        ino: observed.ino.toString(),
    };
}

export function assertDirectoryIdentity(path: string, expected: DirectoryIdentity): void {
    const actual = captureDirectoryIdentity(path);
    if ((actual.realpath !== expected.realpath
            && !sameExistingObject(actual.realpath, expected.realpath))
        || actual.dev !== expected.dev
        || actual.ino !== expected.ino) {
        throw new Error(`Workspace path identity changed before deletion: ${path}`);
    }
}

export function capturePathIdentity(path: string): DirectoryIdentity {
    const observed = lstatSync(path, { bigint: true });
    if (observed.isSymbolicLink()) {
        throw new Error(`Workspace entry '${path}' must not be a symbolic link.`);
    }
    return {
        realpath: observedRealpath(path),
        dev: observed.dev.toString(),
        ino: observed.ino.toString(),
    };
}

export function assertPathIdentity(path: string, expected: DirectoryIdentity): void {
    const actual = capturePathIdentity(path);
    if ((actual.realpath !== expected.realpath
            && !sameExistingObject(actual.realpath, expected.realpath))
        || actual.dev !== expected.dev
        || actual.ino !== expected.ino) {
        throw new Error(`Workspace entry identity changed before deletion: ${path}`);
    }
}

/** Like `capturePathIdentity`, but of a link it takes the link itself. */
export function captureEntryIdentity(path: string): DirectoryIdentity {
    const observed = lstatSync(path, { bigint: true });
    return {
        realpath: observed.isSymbolicLink() ? join(observedRealpath(dirname(path)), basename(path)) : observedRealpath(path),
        dev: observed.dev.toString(),
        ino: observed.ino.toString(),
    };
}

export function assertEntryIdentity(path: string, expected: DirectoryIdentity): void {
    const actual = captureEntryIdentity(path);
    if (actual.dev !== expected.dev || actual.ino !== expected.ino) {
        throw new Error(`Workspace entry identity changed before deletion: ${path}`);
    }
}

export function captureFileIdentity(path: string): FileIdentity {
    const observed = lstatSync(path, { bigint: true });
    if (!observed.isFile() || observed.isSymbolicLink()) {
        throw new Error(`Workspace entry '${path}' must be a real file.`);
    }
    return {
        dev: observed.dev.toString(),
        ino: observed.ino.toString(),
    };
}

export function assertFileIdentity(path: string, expected: FileIdentity): void {
    const actual = captureFileIdentity(path);
    if (actual.dev !== expected.dev || actual.ino !== expected.ino) {
        throw new Error(`Workspace file identity changed: ${path}`);
    }
}

export function pathExistsStrict(path: string): boolean {
    try {
        lstatSync(path);
        return true;
    } catch (error) {
        if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
        throw new Error(`Unable to inspect workspace path '${path}'.`, { cause: error });
    }
}

export function sameObservedPath(left: string, right: string): boolean {
    try {
        return sameRealObject(left, right);
    } catch {
        return sameSpelling(resolve(left), resolve(right));
    }
}

function sameRealObject(left: string, right: string): boolean {
    const realLeft = realpathSync(left);
    const realRight = realpathSync(right);
    return realLeft === realRight || sameCanonicalObject(left, right)
        // Temporary folders of macOS lie behind a link.
        || mac && sameCanonicalObject(realLeft, realRight);
}

// Node's JS realpath can retain an 8.3 spelling that Git expands. Native
// canonical spelling is useful only after excluding link aliases throughout
// both paths, and confirming the existing object by device, inode and type.
export function sameCanonicalObject(left: string, right: string): boolean {
    if (!hasSpellings) return false;
    try {
        for (const path of [left, right]) {
            let current = resolve(path);
            for (;;) {
                if (lstatSync(current).isSymbolicLink()) return false;
                const parent = dirname(current);
                if (parent === current) break;
                current = parent;
            }
        }
        const [nativeLeft, nativeRight] = [left, right].map(path => realpathSync.native(path).normalize("NFC").toLowerCase());
        if (nativeLeft !== nativeRight) return false;
        const observedLeft = lstatSync(left, { bigint: true });
        const observedRight = lstatSync(right, { bigint: true });
        return observedLeft.ino !== 0n
            && observedLeft.dev === observedRight.dev
            && observedLeft.ino === observedRight.ino
            && observedLeft.isDirectory() === observedRight.isDirectory()
            && observedLeft.isFile() === observedRight.isFile();
    } catch {
        return false;
    }
}

export function sameExistingObject(left: string, right: string): boolean {
    try {
        return sameRealObject(left, right);
    } catch {
        return false;
    }
}

// A Git backpointer or registry path must name the requested path directly.
// Case and slash spelling can differ on Windows, but a symlink alias must not
// become ownership evidence merely because it resolves to the same file.
export function sameDirectExistingObject(left: string, right: string): boolean {
    const resolvedLeft = resolve(left);
    const resolvedRight = resolve(right);
    return (sameSpelling(resolvedLeft, resolvedRight) || sameCanonicalObject(left, right))
        && sameExistingObject(left, right);
}

export function relativePathEscapesRoot(relativePath: string): boolean {
    return isAbsolute(relativePath)
        || relativePath === ".."
        || relativePath.split(/[\\/]/)[0] === "..";
}

export function sameDirectoryIdentity(
    left: DirectoryIdentity,
    right: DirectoryIdentity,
): boolean {
    return sameExistingObject(left.realpath, right.realpath)
        && left.dev === right.dev
        && left.ino === right.ino;
}
