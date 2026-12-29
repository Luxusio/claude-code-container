/** @typedef {"docker" | "podman"} InstallerRuntime */
/** @type {readonly InstallerRuntime[]} */
export const runtimePreference = ["podman", "docker"];
/** @type {readonly ("content.hash" | "dockerfile.hash")[]} */
export const imageLabels = ["content.hash", "dockerfile.hash"];
export const fingerprintFiles = [
    "Dockerfile", "Containerfile", "package.json", "package-lock.json", "tsconfig.json",
    "scripts/clipboard-shims/xclip", "scripts/clipboard-shims/xsel",
    "scripts/clipboard-shims/wl-paste", "scripts/clipboard-shims/wl-copy",
    "scripts/clipboard-shims/pbpaste",
];
export const fingerprintDirectories = ["src", "scripts", "packages", "device-lab-mcp"];
export const unixPayloadCopies = [
    { path: "dist", recursive: true },
    { path: "Dockerfile", recursive: false },
    { path: "Containerfile", recursive: false },
    { path: "Dockerfile.distribution", recursive: false },
    { path: "scripts", recursive: true },
];
/** How the `ccc` command starts on Windows. The command shell goes on reading this file after each program, so it always has the same content. */
export const windowsCommand = `@echo off\r\nnode "%~dp0ccc.mjs" %*\r\n`;
/** What a form of the command from before left beside it, together with its own releases. */
export const earlierWindowsFiles = ["launcher.cjs", "current.json"];
/** `held`: every program that the command starts from it holds it open. */
const windowsRelease = /^release-.+-(\d+)-\d{14}(-held)?$/;
/** The number tells the order also after the clock was set back. The time is only for people.
 *  @param {string} version @param {number} now @param {readonly string[]} names those that are there */
export function windowsReleaseName(version, now, names) {
    const number = Math.max(0, ...names.map(name => Number(windowsRelease.exec(name)?.[1] ?? 0))) + 1;
    return `release-${version.replace(/[^\w.-]/g, "_")}-${number}-${String(now).padStart(14, "0")}-held`;
}
/** Those whose installation ended before the command was changed to them. No program can ever have got one.
 *  @param {readonly string[]} names @param {string | null} current */
export function neverCurrentReleases(names, current) {
    const last = Number(windowsRelease.exec(current ?? "")?.[1] ?? NaN);
    return names.filter(name => Number(windowsRelease.exec(name)?.[1]) > last);
}
/** The releases that no command line names. A program that was started by the command names only that. It holds its release open instead,
 *  see windowsEntryContent, so that one cannot be taken away. No clock is asked, because it can be set anew in between.
 *  @param {readonly string[]} names @param {string | null} current @param {readonly string[]} commands of the programs that run */
export function unusedWindowsReleases(names, current, commands) {
    return names.filter(name => name !== current && !commands.some(command => command.toLowerCase().includes(`\\releases\\${name.toLowerCase()}\\`)
        // The two earlier forms of the command hold nothing, and do not tell which release they started.
        || !windowsRelease.exec(name)?.[2] && command.includes(windowsRelease.test(name) ? "ccc.mjs" : "launcher.cjs")));
}
export const PATH_LIMIT = 32767;
/** @param {unknown} value @returns {InstallerRuntime | null} */
export function selectedRuntimeOverride(value) {
    return value === "docker" || value === "podman" ? value : null;
}
/** @param {string} value */
export function normalizePathEntry(value) {
    return value.trim().replace(/[\\/]+$/, "").toLowerCase();
}
/** @param {string} value */
export function splitUserPath(value) {
    return (value || "").split(";").filter(part => part.trim() !== "");
}
/** @param {string} root @param {"windows"|"unix"} platform */
export function isPackagedInstall(root, platform) {
    return root.includes(`node_modules${platform === "windows" ? "\\" : "/"}`);
}
/** @param {unknown} error */
export function errorCode(error) {
    return error && typeof error === "object" && "code" in error ? error.code : undefined;
}
