/** Trusted, statically registered v1 adapters. No terminal or host objects in the public contract. */
export interface Request {
    requestId: string;
    projectId: string;
    profileId: string;
    checkoutIds: readonly string[];
    cwdRef: string;
    environmentId: string;
    runtimeId: string;
    argv: readonly string[];
}
export type Output = (stream: "stdout" | "stderr", text: string) => void;
export interface Execution {
    id: string;
    cancel(): void;
    completed: Promise<{ state: "finished" | "failed" | "cancelled" | "unknown"; code: number | null }>;
}
interface Extension {
    id: string;
    sdk: 1;
    version: string;
}
export interface Runtime extends Extension {
    command(argv: readonly string[]): readonly string[];
}
export interface Environment extends Extension {
    execute(request: Request, output: Output): Execution;
}
function register<T extends Extension>(items: T[]) {
    const map = new Map<string,T>();
    for (const item of items) {
        if (item.sdk !== 1 || !item.id || !item.version || map.has(item.id))
            throw new Error("Check the extension ID, version and SDK compatibility.");
        map.set(item.id,item);
    }
    return map;
}
export function platform(environments: Environment[], runtimes: Runtime[]) {
    const targets = register(environments), tools = register(runtimes);
    const pending = new Set<string>();
    return {
        environments: [...targets.keys()],
        start(request: Request, output: Output): Execution {
            const env = targets.get(request.environmentId);
            const tool = tools.get(request.runtimeId);
            if (!env || !tool) throw new Error("Select an installed environment and runtime.");
            if (!request.projectId || !request.profileId || !request.requestId || !request.cwdRef ||
                !request.checkoutIds.includes(request.cwdRef)) throw new Error("Select a working copy in this project.");
            if (pending.has(request.requestId)) throw new Error("Check the existing execution before starting another.");
            const argv = tool.command(request.argv);
            if (!argv[0] || argv.some(v=>typeof v !== "string" || v.includes("\0"))) throw new Error("Invalid command arguments.");
            pending.add(request.requestId);
            try {
                const execution = env.execute({...request, argv},output);
                const release = () => { pending.delete(request.requestId); };
                void execution.completed.then(release,release);
                return execution;
            } catch (error) { pending.delete(request.requestId); throw error; }
        },
    };
}

export * from "./contributions.js";
export * from "./extension.js";
export * from "./operations.js";
