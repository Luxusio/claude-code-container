export interface WorkspaceEntry {
    name: string;
    path: string;
    isGitRepo: boolean;
}

/** The closest repository around one, by name. Null if that is the root. */
export function repositoryAround(name: string, entries: readonly WorkspaceEntry[]): string | null {
    return entries.filter(entry => entry.isGitRepo && name.startsWith(`${entry.name}/`))
        .reduce<string | null>((closest, entry) => closest !== null && closest.length > entry.name.length ? closest : entry.name, null);
}
