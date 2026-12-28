import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { HYPER_V_WINDOWS_POWERSHELL_ASSET } from "#hyper-v/low-level";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const assetRoot = join(repoRoot, "packages", "device-lab", "powershell");
const libraryAssetRoot = join(repoRoot, "packages", "hyper-v", "powershell");

function filesUnder(root: string): string[] {
    return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
        const path = join(root, entry.name);
        return entry.isDirectory() ? filesUnder(path) : [path];
    });
}

const operation = realpathSync(join(libraryAssetRoot, HYPER_V_WINDOWS_POWERSHELL_ASSET.name));
const displacement = relative(realpathSync(libraryAssetRoot), operation);
if (displacement === ".." || displacement.startsWith(`..${sep}`) || isAbsolute(displacement) || !lstatSync(operation).isFile()) {
    throw new Error("Hyper-V PowerShell asset escapes package root");
}
if (createHash("sha256").update(readFileSync(operation)).digest("hex") !== HYPER_V_WINDOWS_POWERSHELL_ASSET.sha256) {
    throw new Error("Hyper-V PowerShell asset digest mismatch");
}

for (const file of [...filesUnder(assetRoot), ...filesUnder(libraryAssetRoot)].filter((candidate) => /\.ps(?:1|m1)$/i.test(candidate))) {
    const source = readFileSync(file);
    if (source.includes(0)) throw new Error(`NUL byte in PowerShell asset: ${relative(repoRoot, file)}`);
    const text = source.toString("utf8");
    if (text.includes("\uFFFD")) throw new Error(`Invalid UTF-8 in PowerShell asset: ${relative(repoRoot, file)}`);
    if (/__[A-Z][A-Z0-9_]{2,}__/.test(text)) throw new Error(`Unresolved template token in PowerShell asset: ${relative(repoRoot, file)}`);
}

const packageJson = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
if (!packageJson.files?.some((entry: string) => ["dist", "dist/", "dist/packages", "dist/packages/"].includes(entry))) {
    throw new Error("npm package omits embedded workspace PowerShell assets");
}
for (const name of ["device-lab", "hyper-v"]) {
    const workspace = JSON.parse(readFileSync(join(repoRoot, "packages", name, "package.json"), "utf8"));
    if (!workspace.files?.some((entry: string) => ["powershell", "powershell/"].includes(entry))) {
        throw new Error(`workspace package omits Hyper-V PowerShell assets: ${name}`);
    }
}

console.log("PASS Hyper-V PowerShell contracts");
