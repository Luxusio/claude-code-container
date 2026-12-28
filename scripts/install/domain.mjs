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
const windowsRelease = /^release-.+-(\d+)-(\d{14})$/;
/** The number tells the order also after the clock was set back, and the time since when it was the current one.
 *  @param {string} version @param {number} now @param {readonly string[]} names those that are there */
export function windowsReleaseName(version, now, names) {
    const number = Math.max(0, ...names.map(name => Number(windowsRelease.exec(name)?.[1] ?? 0))) + 1;
    return `release-${version.replace(/[^\w.-]/g, "_")}-${number}-${String(now).padStart(14, "0")}`;
}
/** Those whose installation ended before the command was changed to them. No program can ever have got one.
 *  @param {readonly string[]} names @param {string | null} current */
export function neverCurrentReleases(names, current) {
    const last = Number(windowsRelease.exec(current ?? "")?.[1] ?? NaN);
    return names.filter(name => Number(windowsRelease.exec(name)?.[1]) > last);
}
/** @typedef {{command:string, started:number}} UserProcess */
/** The releases that no program can use any more. A program that was started by the command names only that, so the time tells which
 *  release it got. @param {readonly string[]} names @param {string | null} current @param {readonly UserProcess[]} users */
export function unusedWindowsReleases(names, current, users) {
    const known = names.flatMap(name => {
        const [, number, time] = windowsRelease.exec(name) ?? [];
        return number ? [{ name, number: Number(number), since: Number(time) }] : [];
    }).sort((a, b) => a.number - b.number);
    // A clock that was set back tells nothing.
    const ordered = known.every(({ since }, i) => i === 0 || known[i - 1].since < since);
    const started = users.filter(user => user.command.includes("ccc.mjs"));
    // The change to a release comes a moment after its name.
    const patience = 60_000;
    return names.filter(name => {
        if (name === current || users.some(user => user.command.toLowerCase().includes(`\\releases\\${name.toLowerCase()}\\`))) return false;
        const at = known.findIndex(release => release.name === name);
        if (at < 0) return !users.some(user => user.command.includes("launcher.cjs"));
        const until = (known[at + 1]?.since ?? Infinity) + patience;
        return !started.some(user => !ordered || user.started >= known[at].since && user.started < until);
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
