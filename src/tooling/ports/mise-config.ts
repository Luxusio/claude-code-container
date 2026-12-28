export type MiseConfigEvent =
    | {kind: "missing-config"}
    | {kind: "scanning"}
    | {kind: "skipping"}
    | {kind: "preference-save-failed"}
    | {kind: "created"; path: string}
    | {kind: "remembered"; path: string};

export interface MiseConfigSetupPorts {
    readonly configPath: (projectPath: string) => string;
    /** Any of the files in which mise looks for the tools of a project. */
    readonly hasConfig: (projectPath: string) => boolean;
    /** Somebody is there to answer. Input that is meant for the command is never read. */
    readonly canAsk: () => boolean;
    readonly skipMarkerPath: (projectPath: string) => string;
    readonly exists: (path: string) => boolean;
    readonly scanVersionFiles: (projectPath: string) => Map<string, string>;
    readonly chooseCreation: () => Promise<"create" | "skip-once" | "remember-skip">;
    readonly runToolDetection: (projectPath: string, configPath: string, files: Map<string, string>) => undefined;
    readonly writeDefaultConfig: (path: string) => undefined;
    readonly rememberSkip: (path: string) => undefined;
    readonly report: (event: MiseConfigEvent) => undefined;
}
