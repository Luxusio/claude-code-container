export type InstallerRuntime = "docker" | "podman";
export type InstallerBuildResult =
    | { status: "ready"; then?: never }
    | { status: "failed"; cause: unknown; then?: never };
export type UnixLauncherAlias = { path: string; kind: "known-npm" | "shadowing"; preempts: boolean };
export type InstallerEvent =
    | { kind: "building" | "runtime-unavailable" | "image-built" | "path-present" | "path-added" | "path-removed" | "image-ready" | "image-partial-success" | "not-installed" }
    | { kind: "cli-installed"; command?: string }
    | { kind: "unix-launcher-alias-restored" | "unix-launcher-alias-removed"; path: string }
    | { kind: "unix-launcher-alias-updated" | "unix-launcher-shadowed"; path: string; target: string }
    | { kind: "runtime-selected"; runtime: InstallerRuntime }
    | { kind: "image-current"; hash: string }
    | { kind: "image-kept" }
    | { kind: "releases-in-use"; path: string }
    | { kind: "image-rebuilding"; runtime: InstallerRuntime; previousHash: string | null; hash: string }
    | { kind: "image-build-failed"; runtime: InstallerRuntime; cause: unknown }
    | { kind: "path-directory-missing"; installDir: string }
    | { kind: "path-read-failed" | "path-write-failed"; installDir: string; cause: unknown }
    | { kind: "path-too-long"; installDir: string; length: number; limit: number }
    | { kind: "installed" | "removed"; path: string }
    | { kind: "permission-denied"; operation: "install" | "uninstall"; directory: string; skipImage?: boolean }
    | { kind: "image-skipped"; reason: string };
export interface InstallerPorts {
    platform(): "windows" | "unix";
    sourceRoot(): string;
    installDirectory(): string;
    runtimeOverride(): string | undefined;
    githubTokenConfigured(): boolean;
    sourceBuild(): undefined;
    contentHash(files: readonly string[], directories: readonly string[]): string;
    runtimeAvailable(runtime: InstallerRuntime): boolean;
    imageLabel(runtime: InstallerRuntime, label: "content.hash" | "dockerfile.hash"): string | null;
    imageExists(runtime: InstallerRuntime): boolean;
    buildContainer(runtime: InstallerRuntime, hash: string, includeGithubSecret: boolean): InstallerBuildResult;
    resolvePath(path: string): string;
    joinPath(...parts: string[]): string;
    parentPath(path: string): string;
    basePath(path: string): string;
    realPath(path: string): string;
    pathKind(path: string): "missing" | "directory" | "file" | "symlink" | "other";
    /** Runs the operation as the only installer. Throws at once while another one runs, and takes over from one that ended. */
    withDestinationLock(file: string, operation: () => undefined): undefined;
    /** Whether an empty folder was made so long ago that whoever made it must have ended. */
    isLeftoverDirectory(path: string): boolean;
    listDirectory(path: string): readonly string[];
    /** Whether this user may put files there. A folder that does not exist yet counts as the first one above that does. */
    canWrite(directory: string): boolean;
    createTemporaryDirectory(prefix: string): string;
    removeEmptyDirectory(path: string): undefined;
    renamePath(source: string, destination: string): undefined;
    exists(path: string): boolean;
    removeFile(path: string): undefined;
    removeDirectory(path: string, force: boolean): undefined;
    /** Missing parents are created so that everybody can pass through them, whatever the umask is. */
    ensureDirectory(path: string): undefined;
    copy(source: string, destination: string, recursive: boolean): undefined;
    writeUnixPackage(sourceRoot: string, targetDir: string): undefined;
    /** Everybody may read these files, and run those that their owner can run. Follows no link. */
    makeReadable(path: string): undefined;
    unixWrapperContent(targetDir: string): string;
    writeUnixLauncher(path: string, targetDir: string): undefined;
    observeUnixLauncherAliases(targetBin: string): readonly UnixLauncherAlias[];
    /** Gives the npm links back that were turned to the installed launcher. `target` is null where npm has no CCC any more and the link was removed. */
    restoreUnixLauncherAliases(targetBin: string): readonly { path: string; target: string | null }[];
    publishUnixLauncherAlias(alias: UnixLauncherAlias, targetBin: string): undefined;
    /** Puts a folder in its place. On Windows a virus scanner may hold one of its files for a moment. */
    publishDirectory(source: string, destination: string): undefined;
    windowsReleaseName(sourceRoot: string, names: readonly string[]): string;
    /** The release that the command starts now. */
    currentWindowsRelease(installDirectory: string): string | null;
    /** The one step that changes the version: from now on the command starts this program. Running ones keep theirs. */
    writeWindowsLauncher(path: string, entry: string): undefined;
    /** Programs that the command started, or whose command line names a release. `null` if that cannot be told. */
    windowsUsers(): readonly { command: string; started: number }[] | null;
    readUserPath(): string;
    writeUserPath(value: string): undefined;
    present(event: InstallerEvent): undefined;
    terminate(code: number): never;
}
