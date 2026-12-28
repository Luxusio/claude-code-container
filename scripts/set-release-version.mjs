import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const version = process.argv[2];
const numeric = "(?:0|[1-9][0-9]*)";
const prerelease = `(?:${numeric}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)`;
const semver = new RegExp(`^(${numeric})\\.(${numeric})\\.(${numeric})(?:-${prerelease}(?:\\.${prerelease})*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`);
function validVersion(value) {
    if (typeof value !== "string" || value.length > 256 || value.trim() !== value) return false;
    const match = semver.exec(value);
    return match !== null && match.slice(1, 4).every(part => Number.isSafeInteger(Number(part)));
}
assert(process.argv.length === 3 && validVersion(version),
    "Usage: node scripts/set-release-version.mjs <semver>");

const read = directory => {
    const file = join(root, directory, "package.json");
    return { directory, file, manifest: JSON.parse(readFileSync(file, "utf8")) };
};
const own = read("");
assert(own.manifest.name === "claude-code-container", "Invalid release package");
// npm knows the packages of this repository from the same list.
const directories = (own.manifest.workspaces ?? []).flatMap(pattern => {
    if (!pattern.endsWith("/*")) return [pattern];
    const folder = pattern.slice(0, -2);
    return readdirSync(join(root, folder)).filter(name => existsSync(join(root, folder, name, "package.json"))).sort().map(name => `${folder}/${name}`);
});
const manifests = [own, ...directories.map(read)];
const names = new Set(manifests.map(pkg => pkg.manifest.name));
const sections = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
/** What a package takes from this repository, as [section, name]. */
const pins = record => sections.flatMap(section => Object.keys(record[section] ?? {}).filter(name => names.has(name)).map(name => [section, name]));
const lockFile = join(root, "package-lock.json");
const lock = JSON.parse(readFileSync(lockFile, "utf8"));
function validate(record, pkg) {
    const { name } = pkg.manifest;
    assert(typeof name === "string" && record && record.name === name && validVersion(record.version), `Invalid release package: ${name}`);
    // The lockfile has to know the same ones.
    assert.deepEqual(pins(record), pins(pkg.manifest), `Different release dependencies: ${name}`);
    for (const [section, other] of pins(record)) assert(validVersion(record[section][other]), `Missing exact release dependency: ${name} -> ${other}`);
}
assert(lock && lock.name === own.manifest.name && lock.lockfileVersion === 3
    && validVersion(lock.version), "Invalid release lockfile");
for (const pkg of manifests) {
    validate(pkg.manifest, pkg);
    validate(lock.packages?.[pkg.directory], pkg);
    if (pkg.directory) {
        const link = lock.packages?.[`node_modules/${pkg.manifest.name}`];
        assert(link?.link === true && link.resolved === pkg.directory, `Invalid workspace link: ${pkg.manifest.name}`);
    }
}

// Validate the complete release topology before changing any manifest or lockfile.
function synchronize(record) {
    record.version = version;
    for (const [section, name] of pins(record)) record[section][name] = version;
}
for (const pkg of manifests) {
    synchronize(pkg.manifest);
    synchronize(lock.packages[pkg.directory]);
}
lock.version = version;
const outputs = [...manifests.map(pkg => [pkg.file, pkg.manifest]), [lockFile, lock]]
    .map(([file, value]) => [file, JSON.stringify(value, null, 2) + "\n"]);
for (const [file, content] of outputs) {
    if (readFileSync(file, "utf8") !== content) writeFileSync(file, content);
}
