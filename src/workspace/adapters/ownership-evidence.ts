import { join } from "node:path";
import { hostGit } from "../../git/adapters/host-git.js";
import { pathExistsStrict } from "./file-identity.js";
import { isValidWorktree, primarySourceRepositoryForWorktree } from "./git-links.js";
import { currentBranch, currentRefArguments } from "./git-queries.js";
import {
    assertNestedRepositoryIdentity, captureNestedRepositoryIdentity, type NestedRepositoryIdentity,
    pinnedNestedRepositoryEnvironment, withPinnedNestedRepository, withSanitizedGitRepositoryEnvironment,
} from "./repository-identity.js";
import { scanUnifiedNestedRepositories } from "./repository-scan.js";

export type WorkspaceOwnershipEvidence = {
    sourcePath: string;
    sourceIdentity: NestedRepositoryIdentity;
    destinationPath: string;
    destinationIdentity: NestedRepositoryIdentity;
    expectedBranch: string;
};

export function captureNestedWorkspaceOwnershipEvidence(
    workspacePath: string,
    sourcePath: string,
    expectedBranch: string,
): WorkspaceOwnershipEvidence | null {
    const sourceOwner = primarySourceRepositoryForWorktree(sourcePath);
    const sourceRootIdentity = captureNestedRepositoryIdentity(sourcePath);
    const sourceRepositories = withSanitizedGitRepositoryEnvironment(
        () => scanUnifiedNestedRepositories(
            sourcePath,
            {
                strict: true,
                allowRegisteredWorktrees: Boolean(sourceOwner),
            },
        ),
    ).filter((entry) => entry.isGitRepo);
    assertNestedRepositoryIdentity(sourcePath, sourceRootIdentity);
    for (const source of sourceRepositories) {
        const destination = join(workspacePath, source.name);
        const sourceIdentity = captureNestedRepositoryIdentity(source.path);
        if (!pathExistsStrict(join(destination, ".git"))
            || !withPinnedNestedRepository(
                sourceIdentity,
                () => isValidWorktree(destination, source.path),
            )) continue;
        const destinationIdentity = captureNestedRepositoryIdentity(destination);
        const branch = hostGit(
            "git",
            currentRefArguments,
            {
                cwd: destinationIdentity.directory.realpath,
                encoding: "utf-8",
                stdio: ["pipe", "pipe", "pipe"],
                env: pinnedNestedRepositoryEnvironment(destinationIdentity),
            },
        );
        assertNestedRepositoryIdentity(source.path, sourceIdentity);
        assertNestedRepositoryIdentity(destination, destinationIdentity);
        if (currentBranch(branch) === expectedBranch) {
            return {
                sourcePath: source.path,
                sourceIdentity,
                destinationPath: destination,
                destinationIdentity,
                expectedBranch,
            };
        }
    }
    return null;
}

export function assertWorkspaceOwnershipEvidence(
    evidence: WorkspaceOwnershipEvidence,
): void {
    assertNestedRepositoryIdentity(evidence.sourcePath, evidence.sourceIdentity);
    assertNestedRepositoryIdentity(
        evidence.destinationPath,
        evidence.destinationIdentity,
    );
    const branch = hostGit(
        "git",
        currentRefArguments,
        {
            cwd: evidence.destinationIdentity.directory.realpath,
            encoding: "utf-8",
            stdio: ["pipe", "pipe", "pipe"],
            env: pinnedNestedRepositoryEnvironment(evidence.destinationIdentity),
        },
    );
    assertNestedRepositoryIdentity(
        evidence.destinationPath,
        evidence.destinationIdentity,
    );
    if (currentBranch(branch) !== evidence.expectedBranch) {
        throw new Error("Nested workspace ownership branch changed during recovery.");
    }
}
