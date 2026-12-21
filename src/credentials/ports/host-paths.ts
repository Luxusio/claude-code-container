export interface CredentialDirectoryOptions {
    readonly recursive: true;
    readonly mode?: number;
}

export interface HostCredentialPathPorts {
    readonly executionContext: () => "host" | "container";
    readonly claudeProfilePath: (profile?: string) => string;
    readonly codexProfilePath: (profile?: string) => string;
    /** Folder of a profile that does not share this folder of the home. */
    readonly separateProfilePath?: (hostDir: string, profile?: string) => string | undefined;
    readonly homeDirectory: () => string;
    readonly joinHostPath: (base: string, relative: string) => string;
    readonly createDirectory: (path: string, options: CredentialDirectoryOptions) => undefined;
    readonly packageParentPath: (path: string) => string;
    readonly packageBasename: (path: string) => string;
}
