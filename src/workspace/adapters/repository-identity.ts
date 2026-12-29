import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { namedPlace } from "../../real-path.js";
import {
    assertDirectoryIdentity, assertFileIdentity, assertPathIdentity, captureDirectoryIdentity, captureFileIdentity,
    capturePathIdentity, type DirectoryIdentity, type FileIdentity, pathExistsStrict,
} from "./file-identity.js";

export type NestedRepositoryIdentity = {
    directory: DirectoryIdentity;
    gitMetadata: DirectoryIdentity;
    gitFileContent: string | null;
    gitDirectory: DirectoryIdentity;
    commonDirectory: DirectoryIdentity;
    commonDirectoryFile: {
        identity: FileIdentity;
        content: string;
    } | null;
};

export function captureNestedRepositoryIdentity(
    repositoryPath: string,
): NestedRepositoryIdentity {
    const gitMetadataPath = join(repositoryPath, ".git");
    const gitMetadata = capturePathIdentity(gitMetadataPath);
    const metadataObserved = lstatSync(gitMetadataPath);
    let gitFileContent: string | null = null;
    let gitDirectoryPath = gitMetadataPath;
    if (metadataObserved.isFile()) {
        gitFileContent = readFileSync(gitMetadataPath, "utf-8");
        const match = gitFileContent.trim().match(/^gitdir:\s*(.+)$/);
        if (!match) {
            throw new Error(`Nested Git repository metadata is invalid: ${repositoryPath}`);
        }
        gitDirectoryPath = namedPlace(repositoryPath, match[1].trim());
    }
    const gitDirectory = captureDirectoryIdentity(gitDirectoryPath);
    const commonDirectoryPath = join(gitDirectoryPath, "commondir");
    let commonDirectoryFile: NestedRepositoryIdentity["commonDirectoryFile"] = null;
    let resolvedCommonDirectory = gitDirectoryPath;
    if (pathExistsStrict(commonDirectoryPath)) {
        commonDirectoryFile = {
            identity: captureFileIdentity(commonDirectoryPath),
            content: readFileSync(commonDirectoryPath, "utf-8"),
        };
        const commonDirectoryValue = commonDirectoryFile.content.trim();
        if (!commonDirectoryValue) {
            throw new Error(`Nested Git repository common directory is invalid: ${repositoryPath}`);
        }
        resolvedCommonDirectory = namedPlace(gitDirectoryPath, commonDirectoryValue, repositoryPath);
    }
    return {
        directory: captureDirectoryIdentity(repositoryPath),
        gitMetadata,
        gitFileContent,
        gitDirectory,
        commonDirectory: captureDirectoryIdentity(resolvedCommonDirectory),
        commonDirectoryFile,
    };
}

export function assertNestedRepositoryIdentity(
    repositoryPath: string,
    identity: NestedRepositoryIdentity,
): void {
    assertDirectoryIdentity(repositoryPath, identity.directory);
    const gitMetadataPath = join(repositoryPath, ".git");
    assertPathIdentity(gitMetadataPath, identity.gitMetadata);
    let gitDirectoryPath = gitMetadataPath;
    if (identity.gitFileContent !== null) {
        const currentContent = readFileSync(gitMetadataPath, "utf-8");
        if (currentContent !== identity.gitFileContent) {
            throw new Error(`Nested Git repository metadata changed: ${repositoryPath}`);
        }
        const match = currentContent.trim().match(/^gitdir:\s*(.+)$/);
        if (!match) {
            throw new Error(`Nested Git repository metadata changed: ${repositoryPath}`);
        }
        gitDirectoryPath = namedPlace(repositoryPath, match[1].trim());
    }
    assertDirectoryIdentity(gitDirectoryPath, identity.gitDirectory);
    let resolvedCommonDirectory = gitDirectoryPath;
    if (identity.commonDirectoryFile) {
        const commonDirectoryPath = join(gitDirectoryPath, "commondir");
        assertFileIdentity(
            commonDirectoryPath,
            identity.commonDirectoryFile.identity,
        );
        const currentContent = readFileSync(commonDirectoryPath, "utf-8");
        if (currentContent !== identity.commonDirectoryFile.content) {
            throw new Error(`Nested Git repository common directory changed: ${repositoryPath}`);
        }
        resolvedCommonDirectory = namedPlace(gitDirectoryPath, currentContent.trim(), repositoryPath);
    } else if (pathExistsStrict(join(gitDirectoryPath, "commondir"))) {
        throw new Error(`Nested Git repository common directory changed: ${repositoryPath}`);
    }
    assertDirectoryIdentity(resolvedCommonDirectory, identity.commonDirectory);
}

const GIT_REPOSITORY_SELECTOR_ENVIRONMENT = [
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_COMMON_DIR",
    "GIT_DIR",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_WORK_TREE",
] as const;

export function withSanitizedGitRepositoryEnvironment<T>(operation: () => T): T {
    const previous = new Map<string, string | undefined>();
    for (const key of GIT_REPOSITORY_SELECTOR_ENVIRONMENT) {
        previous.set(key, process.env[key]);
        delete process.env[key];
    }
    try {
        return operation();
    } finally {
        for (const key of GIT_REPOSITORY_SELECTOR_ENVIRONMENT) {
            const value = previous.get(key);
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    }
}

function pinnedRepositoryEnvironment(
    identity: NestedRepositoryIdentity,
): NodeJS.ProcessEnv {
    const environment = sanitizedGitRepositoryEnvironment();
    environment.GIT_DIR = identity.gitDirectory.realpath;
    environment.GIT_WORK_TREE = identity.directory.realpath;
    environment.GIT_INDEX_FILE = join(identity.gitDirectory.realpath, "index");
    return environment;
}

export function sanitizedGitRepositoryEnvironment(): NodeJS.ProcessEnv {
    const environment = { ...process.env };
    if (process.platform === "win32") {
        const stripped = new Set(GIT_REPOSITORY_SELECTOR_ENVIRONMENT.map(k => k.toUpperCase()));
        for (const actual of Object.keys(environment)) if (stripped.has(actual.toUpperCase())) delete environment[actual];
    } else for (const key of GIT_REPOSITORY_SELECTOR_ENVIRONMENT) {
        delete environment[key];
    }
    return environment;
}

export const withPinnedNestedRepository = <T>(identity: NestedRepositoryIdentity, operation: () => T): T =>
    withGitRepositorySelectors(pinnedRepositoryEnvironment(identity), operation);

/** Also for the questions that the host's Git asks before the command itself. */
export function withGitRepositorySelectors<T>(selectors: NodeJS.ProcessEnv, operation: () => T): T {
    const previous = new Map<string, string | undefined>();
    for (const key of GIT_REPOSITORY_SELECTOR_ENVIRONMENT) {
        previous.set(key, process.env[key]);
        delete process.env[key];
    }
    Object.assign(process.env, selectors);
    try {
        return operation();
    } finally {
        for (const key of GIT_REPOSITORY_SELECTOR_ENVIRONMENT) {
            const value = previous.get(key);
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    }
}

export function pinnedNestedRepositoryEnvironment(
    identity: NestedRepositoryIdentity,
): NodeJS.ProcessEnv {
    return pinnedRepositoryEnvironment(identity);
}

export function isolatedPinnedRepositoryEnvironment(
    identity: NestedRepositoryIdentity,
): NodeJS.ProcessEnv {
    const pinned = pinnedRepositoryEnvironment(identity);
    const environment = { ...pinned };
    for (const key of Object.keys(environment)) {
        if (key.toUpperCase().startsWith("GIT_")) delete environment[key];
    }
    environment.GIT_DIR = pinned.GIT_DIR;
    environment.GIT_WORK_TREE = pinned.GIT_WORK_TREE;
    environment.GIT_INDEX_FILE = pinned.GIT_INDEX_FILE;
    return environment;
}
