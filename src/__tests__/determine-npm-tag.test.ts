import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { compareVersions, determineNpmTag } from '../../scripts/determine-npm-tag.js';

describe('compareVersions', () => {
    it('returns positive when a > b (patch)', () => {
        expect(compareVersions('1.0.3', '1.0.2')).toBeGreaterThan(0);
    });

    it('returns positive when a > b (minor)', () => {
        expect(compareVersions('1.1.0', '1.0.9')).toBeGreaterThan(0);
    });

    it('returns positive when a > b (major)', () => {
        expect(compareVersions('2.0.0', '1.9.9')).toBeGreaterThan(0);
    });

    it('returns 0 when versions are equal', () => {
        expect(compareVersions('1.0.2', '1.0.2')).toBe(0);
    });

    it('returns negative when a < b (patch)', () => {
        expect(compareVersions('1.0.1', '1.0.2')).toBeLessThan(0);
    });

    it('returns negative when a < b (major)', () => {
        expect(compareVersions('1.0.0', '2.0.0')).toBeLessThan(0);
    });

    it('handles multi-digit version segments', () => {
        expect(compareVersions('10.20.30', '10.20.29')).toBeGreaterThan(0);
    });

    it('handles zero versions', () => {
        expect(compareVersions('0.0.0', '0.0.0')).toBe(0);
    });
});

it('orders versions as semver.org does', () => {
    const ordered = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0'];
    expect([...ordered].reverse().sort(compareVersions)).toEqual(ordered);
});

it('runs through a link', () => {
    const folder = mkdtempSync(join(tmpdir(), 'ccc-tag-'));
    try {
        symlinkSync(fileURLToPath(new URL('../../scripts', import.meta.url)), join(folder, 'scripts'), 'junction');
        const { stdout } = spawnSync(process.execPath, [join(folder, 'scripts', 'determine-npm-tag.js'), '1.2.0', '1.1.0'], { encoding: 'utf8' });
        expect(stdout).toBe('latest');
        const image = spawnSync(process.execPath, [join(folder, 'scripts', 'build-distribution-image.mjs')], { encoding: 'utf8' });
        expect([image.status, image.stderr]).toEqual([1, expect.stringContaining('Usage:')]);
    } finally { rmSync(folder, { recursive: true, force: true }); }
});

describe('determineNpmTag', () => {
    it('returns "latest" when new version > current latest', () => {
        expect(determineNpmTag('1.0.3', '1.0.2')).toBe('latest');
    });

    it('returns "latest" when versions are equal (re-publish)', () => {
        expect(determineNpmTag('1.0.2', '1.0.2')).toBe('latest');
    });

    it('returns "old" when new version < current latest', () => {
        expect(determineNpmTag('1.0.1', '1.0.2')).toBe('old');
    });

    it('returns "latest" for first publish (0.0.0 fallback)', () => {
        expect(determineNpmTag('1.0.0', '0.0.0')).toBe('latest');
    });

    it('returns "old" for old major line', () => {
        expect(determineNpmTag('1.0.0', '2.0.0')).toBe('old');
    });

    it.each(['1.2.0-beta.1', '1.2.0-0', '9.0.0-rc.1+build.5'])('never gives the trial version %s to everyone', version => {
        expect(determineNpmTag(version, '1.1.0')).toBe('next');
    });

    it('lets a release replace its own trial version', () => {
        expect(determineNpmTag('1.2.0', '1.2.0-rc.1')).toBe('latest');
        expect(determineNpmTag('1.1.9', '1.2.0-rc.1')).toBe('old');
        expect(determineNpmTag('1.2.0+build-1', '1.2.0')).toBe('latest');
    });

    it('returns "latest" for minor bump', () => {
        expect(determineNpmTag('1.1.0', '1.0.9')).toBe('latest');
    });
});
