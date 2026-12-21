import type { Provider } from "../domain/session.js";

/** `undefined` means that nobody can tell whether the job finished. */
export type Finish = (ok: boolean | undefined, result: string) => void;

export interface AgentHost {
    id(): string;
    now(): number;
    launch(id: string, provider: Provider, prompt: string, finish: Finish, parent?: string): () => void;
    /** Follow a job that an earlier server launched. */
    resume?(id: string, provider: Provider, finish: Finish): () => void;
    notify(id: string): void;
}
