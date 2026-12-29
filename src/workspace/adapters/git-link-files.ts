import { randomBytes } from "node:crypto";
import { closeSync, fstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, posix, win32 } from "node:path";
import {
    assertDirectoryIdentity, assertFileIdentity, assertPathIdentity, captureDirectoryIdentity, capturePathIdentity,
    type DirectoryIdentity, type FileIdentity, hasSpellings, observedRealpath, spellingOfGit,
} from "./file-identity.js";
import { assertStableGitLinkSnapshot, isValidWorktree, stableGitLinkSnapshot } from "./git-links.js";

export type WorktreeMetadataSnapshot = {
    identity: DirectoryIdentity;
    content: Buffer;
};

export type WorktreeMetadataPublication = WorktreeMetadataSnapshot;

export function portableWorktreeGitDirectory(
    gitFileDirectory: string,
    resolvedGitDirectory: string,
    platform = process.platform,
): string {
    const paths = platform === "win32" ? win32 : posix;
    const portableGitDirectory = paths.relative(
        gitFileDirectory,
        resolvedGitDirectory,
    ).replace(/\\/g, "/");
    const reconstructed = paths.resolve(
        gitFileDirectory,
        portableGitDirectory,
    );
    const expected = paths.resolve(resolvedGitDirectory);
    const sameResolvedPath = platform === "win32"
        ? reconstructed.toLowerCase() === expected.toLowerCase()
        : reconstructed === expected;
    if (!portableGitDirectory
        || paths.isAbsolute(portableGitDirectory)
        || /^[A-Za-z]:/.test(portableGitDirectory)
        || !sameResolvedPath) {
        throw new Error(
            `Worktree metadata crosses incompatible filesystem roots: ${gitFileDirectory}`,
        );
    }
    return portableGitDirectory;
}

/**
 * For a worktree that is about to be deleted. On a Mac Git starts a relative link at the folder as it spells it, and then compares the text of the whole
 * path with the place of the repository, whose folders may be spelled otherwise on the disk.
 */
export function gitDirectoryForRemoval(gitFileDirectory: string, resolvedGitDirectory: string, platform = process.platform): string {
    return spellingOfGit(gitFileDirectory, platform) === gitFileDirectory
        ? portableWorktreeGitDirectory(gitFileDirectory, resolvedGitDirectory, platform) : resolvedGitDirectory;
}

export function portableWorktreeBackpointer(
    gitFilePath: string,
    platform = process.platform,
): string {
    const paths = platform === "win32" ? win32 : posix;
    if (!paths.isAbsolute(gitFilePath)) {
        throw new Error("Worktree backpointer must be an absolute path.");
    }
    // Git for Windows writes forward slashes in its administrative path files.
    // Preserve that spelling when relocating the temporary registration.
    return platform === "win32" ? gitFilePath.replace(/\\/g, "/") : spellingOfGit(gitFilePath, platform);
}

export function normalizeWorktreeGitLink(
    gitFile: string,
    resolvedGitDirectory: string,
    gitFileIdentity: DirectoryIdentity,
    validatedContent?: string,
): { portableGitDirectory: string; publication: WorktreeMetadataPublication } {
    const portableGitDirectory = portableWorktreeGitDirectory(
        hasSpellings ? observedRealpath(dirname(gitFile)) : dirname(gitFile),
        hasSpellings ? observedRealpath(resolvedGitDirectory) : resolvedGitDirectory,
    );
    const expectedContent = `gitdir: ${portableGitDirectory}\n`;
    const publication = normalizeWorktreeMetadataFile(
        gitFile,
        expectedContent,
        gitFileIdentity,
        validatedContent,
    );
    return { portableGitDirectory, publication };
}

export function normalizeWorktreeMetadataFile(
    metadataFile: string,
    expectedContent: string | Buffer,
    metadataIdentity: DirectoryIdentity,
    validatedContent?: string | Buffer,
): WorktreeMetadataPublication {
    const expectedBytes = typeof expectedContent === "string" ? Buffer.from(expectedContent) : expectedContent;
    const validatedBytes = typeof validatedContent === "string" ? Buffer.from(validatedContent) : validatedContent;
    assertPathIdentity(metadataFile, metadataIdentity);
    const existingContent = readFileSync(metadataFile);
    assertPathIdentity(metadataFile, metadataIdentity);
    if (existingContent.equals(expectedBytes)) {
        if (validatedBytes && !existingContent.equals(validatedBytes)) {
            throw new Error(`Worktree metadata changed during normalization: ${metadataFile}`);
        }
        return { identity: metadataIdentity, content: expectedBytes };
    }
    const parentIdentity = captureDirectoryIdentity(dirname(metadataFile));
    const temporary = join(
        dirname(metadataFile),
        `.${basename(metadataFile)}.ccc-${randomBytes(16).toString("hex")}.tmp`,
    );
    let temporaryIdentity: FileIdentity | null = null;
    const assertUnchanged = (): void => {
        assertDirectoryIdentity(dirname(metadataFile), parentIdentity);
        assertPathIdentity(metadataFile, metadataIdentity);
        if (!readFileSync(metadataFile).equals(validatedBytes ?? existingContent)) {
            throw new Error("worktree metadata has other content than before");
        }
    };
    try {
        const descriptor = openSync(temporary, "wx", 0o600);
        try {
            const staged = fstatSync(descriptor, { bigint: true });
            temporaryIdentity = { dev: staged.dev.toString(), ino: staged.ino.toString() };
            writeFileSync(descriptor, expectedBytes);
        } finally {
            closeSync(descriptor);
        }
        assertFileIdentity(temporary, temporaryIdentity);
        assertUnchanged();
        // In one step, so that the file is there at every moment, also on a drive without hard links.
        renameSync(temporary, metadataFile);
        assertDirectoryIdentity(dirname(metadataFile), parentIdentity);
        assertFileIdentity(metadataFile, temporaryIdentity);
        if (!readFileSync(metadataFile).equals(expectedBytes)) {
            throw new Error("normalized worktree metadata changed after installation");
        }
        return {
            identity: { realpath: metadataIdentity.realpath, ...temporaryIdentity },
            content: expectedBytes,
        };
    } catch (error) {
        rmSync(temporary, { force: true });
        throw new Error(`Worktree metadata changed during normalization: ${metadataFile}`, { cause: error });
    }
}

export function captureWorktreeMetadata(path: string): WorktreeMetadataSnapshot {
    const identity = capturePathIdentity(path);
    const content = readFileSync(path);
    assertPathIdentity(path, identity);
    return { identity, content };
}

export function worktreeMetadataMatches(path: string, snapshot: WorktreeMetadataSnapshot): boolean {
    assertPathIdentity(path, snapshot.identity);
    const matches = readFileSync(path).equals(snapshot.content);
    assertPathIdentity(path, snapshot.identity);
    return matches;
}

export function normalizeOwnerVerifiedWorktreeGitLink(
    worktreePath: string,
    sourceRepositoryPath: string,
): void {
    const gitFile = join(worktreePath, ".git");
    const snapshot = stableGitLinkSnapshot(gitFile);
    if (snapshot.kind !== "worktree"
        || !isValidWorktree(worktreePath, sourceRepositoryPath)) {
        throw new Error(
            `Worktree normalization ownership could not be verified: ${gitFile}`,
        );
    }
    assertStableGitLinkSnapshot(gitFile, snapshot);
    normalizeWorktreeGitLink(
        gitFile,
        snapshot.resolvedGitDirectory,
        snapshot.identity,
        snapshot.content,
    );
}
