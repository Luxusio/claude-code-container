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
/** The time in the name says since when a release was the current one. @param {string} version @param {number} now */
export function windowsReleaseName(version, now) {
    return `release-${version.replace(/[^\w.-]/g, "_")}-${String(now).padStart(14, "0")}`;
}
/** @typedef {{command:string, started:number}} UserProcess */
/** The releases that no program can use any more. A program that was started by the command names only that, so the time tells which
 *  release it got. @param {readonly string[]} names @param {string | null} current @param {readonly UserProcess[]} users */
export function unusedWindowsReleases(names, current, users) {
    const since = (/** @type {string} */ name) => Number(/^release-.+-(\d{14})$/.exec(name)?.[1] ?? NaN);
    const times = names.map(since).filter(time => !Number.isNaN(time)).sort((a, b) => a - b);
    // The change to a release comes a moment after its name.
    const patience = 60_000;
    return names.filter(name => {
        if (name === current || users.some(user => user.command.toLowerCase().includes(`\\releases\\${name.toLowerCase()}\\`))) return false;
        const from = since(name);
        if (Number.isNaN(from)) return !users.some(user => user.command.includes("launcher.cjs"));
        const until = (times.find(time => time > from) ?? Infinity) + patience;
        return !users.some(user => user.command.includes("ccc.mjs") && user.started >= from && user.started < until);
    });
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
