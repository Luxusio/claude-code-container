import type { WorkspaceEntry } from "../domain/source-entry.js";

export interface MultiRemovalRequest {
    readonly repositoryPath: string;
    readonly destinationPath: string;
    readonly branch: string;
    readonly options: { force?: boolean } | undefined;
}

export interface MultiRemovalPorts<WorkspaceIdentity, EntryIdentity, Registration> {
    readonly scanSource: (request: MultiRemovalRequest) => WorkspaceEntry[];
    readonly destinationPath: (request: MultiRemovalRequest, name: string) => string;
    readonly pathExists: (path: string) => boolean;
    readonly assertWorkspaceIdentity: (request: MultiRemovalRequest, identity: WorkspaceIdentity) => void;
    readonly worktreeMatches: (source: string, destination: string) => boolean;
    readonly unmanagedPathRefusal: (destination: string) => string;
    readonly captureWorktreeIdentity: (destination: string) => EntryIdentity;
    readonly captureRegistration: (
        request: MultiRemovalRequest, source: string, destination: string, identity: EntryIdentity,
    ) => Registration;
    /** Why this repository cannot be removed as requested, or null. Asked for every repository before the first is removed. */
    readonly repositoryRefusal: (request: MultiRemovalRequest, source: string, destination: string) => string | null;
    readonly removeRegisteredEntry: (
        request: MultiRemovalRequest, source: string, destination: string,
        identity: EntryIdentity, receipt: Registration, force: boolean,
    ) => void;
    readonly scanWorkspace: (request: MultiRemovalRequest) => WorkspaceEntry[];
    /** Whether a copied file or folder is no longer what its source is. */
    readonly copiedEntryDiffers: (source: string, destination: string) => boolean;
    readonly captureCopiedIdentity: (destination: string) => EntryIdentity;
    readonly quarantineCopiedEntry: (
        request: MultiRemovalRequest, destination: string, identity: EntryIdentity,
    ) => void;
    readonly remainingNames: (request: MultiRemovalRequest) => string[];
    readonly quarantineWorkspace: (request: MultiRemovalRequest, identity: WorkspaceIdentity) => void;
    readonly relayEntryError: (name: string, destination: string, error: unknown) => string;
}
