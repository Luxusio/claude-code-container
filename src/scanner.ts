import {join, relative, sep} from "path";
import {listIn, readBelow, within} from "@ccc/safe-files";
import {COMMON_IGNORE_DIRS} from "./utils.js";
import {createVersionScanIgnoredDirectories} from "./tooling/domain/version-files.js";
import {createVersionFileScanner} from "./tooling/application/version-file-scanning.js";

export {matchesPattern, extractVersionHints, detectMiseTools, formatMiseConfig} from "./tooling/domain/version-files.js";
export type {DetectedTools, VersionHint} from "./tooling/domain/version-files.js";

const ignoredDirectories = createVersionScanIgnoredDirectories(COMMON_IGNORE_DIRS);

// Scan project for version files and return their contents
export function scanVersionFiles(baseDir: string, dir: string = baseDir, depth: number = 0, maxDepth: number = 3): Map<string, string> {
    const below = (path: string) => relative(baseDir, path).split(sep).join("/");
    return createVersionFileScanner({
        listDirectoryEntries: directory => within(baseDir, below(directory), listIn),
        readVersionFileText: (file, most) => readBelow(baseDir, below(file), most).toString("utf-8"),
        childPath: join,
        sourcePath: relative
    }, ignoredDirectories)({baseDirectory: baseDir, directory: dir, depth, maxDepth});
}
