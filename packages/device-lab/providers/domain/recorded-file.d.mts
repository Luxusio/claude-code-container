export type RecordedFile = { state: "present"; bytes: number } | { state: "missing" } | { state: "unknown" };
export function recordedFileQuestion(path: string): string;
export function recordedFileAnswer(result: { status?: number | null; stdout?: unknown }): RecordedFile;
