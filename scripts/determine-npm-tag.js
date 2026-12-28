#!/usr/bin/env node

// Determine npm dist-tag for publishing.
// Usage: node scripts/determine-npm-tag.js <new-version> <latest-version>
// Output: "latest", "old" or "next"

import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The parts of a version by the rules of semver.org. What follows a "+" does not count. */
function parts(version) {
    const [, core, prerelease] = /^([^-+]*)(?:-([^+]*))?/.exec(version);
    return { core: core.split('.').map(Number), prerelease: prerelease ? prerelease.split('.') : [] };
}

/** Positive if a is newer than b, negative if it is older, 0 if they count the same. */
export function compareVersions(a, b) {
    const x = parts(a), y = parts(b);
    for (let i = 0; i < 3; i++) {
        const diff = (x.core[i] || 0) - (y.core[i] || 0);
        if (diff !== 0) return diff;
    }
    // A trial version comes before its release.
    if (!x.prerelease.length || !y.prerelease.length) return y.prerelease.length - x.prerelease.length;
    for (let i = 0; i < Math.max(x.prerelease.length, y.prerelease.length); i++) {
        const p = x.prerelease[i], q = y.prerelease[i];
        if (p === q) continue;
        if (p === undefined) return -1;
        if (q === undefined) return 1;
        const numbers = [p, q].map(part => /^\d+$/.test(part));
        if (numbers[0] && numbers[1]) return Number(p) - Number(q);
        if (numbers[0] !== numbers[1]) return numbers[0] ? -1 : 1;
        return p < q ? -1 : 1;
    }
    return 0;
}

/** The dist-tag of npm, and Docker's `latest` follows it: a trial version never becomes what everyone gets, nor does a fix of an old line. */
export function determineNpmTag(newVersion, latestVersion) {
    if (parts(newVersion).prerelease.length) return 'next';
    return compareVersions(newVersion, latestVersion) >= 0 ? 'latest' : 'old';
}

// Only when started directly, also through a link.
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
    const [newVersion, latestVersion] = process.argv.slice(2);
    if (!newVersion || !latestVersion) {
        console.error('Usage: node determine-npm-tag.js <new-version> <latest-version>');
        process.exit(1);
    }
    process.stdout.write(determineNpmTag(newVersion, latestVersion));
}
