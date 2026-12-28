import type { CreationNote } from "../../domain/lifecycle/unfinished-creation.mjs";
export function noteCreation(directory: string, deviceId: string, made: CreationNote["made"]): void;
export function settleCreations(options: {
    directory: string; deviceId: string; records: () => readonly unknown[];
    whenFree: (deviceId: string, operation: () => Promise<void>) => Promise<void>;
    remove: (note: CreationNote, records: readonly unknown[]) => boolean | Promise<boolean>;
}): Promise<void>;
export function forgetRecordedCreations(directory: string, deviceId: string, records: () => readonly unknown[]): void;
export function forgetCreationsOf(directory: string, record: Record<string, unknown>): void;
