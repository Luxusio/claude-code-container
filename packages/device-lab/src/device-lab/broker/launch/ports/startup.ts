import type { Generation, Identity, Observation } from "../domain/generation.js";

export interface StartupPorts {
    now(): number;
    sleep(ms: number): Promise<void>;
    identity(pid: number): Identity | null;
    token(pid: number): string | null;
    observe(expected: Generation): Observation;
    terminate(expected: Generation): { ok: boolean; error?: string };
}
