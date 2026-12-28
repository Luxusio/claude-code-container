export interface ProcessRecord { pid: number; startToken: string; commandHash: string; stable?: string }
export type StartRelation = "same" | "different" | "unknown";
export type RecordRelation = "match" | "mismatch" | "unavailable";
export const unreadableCommand: "unreadable";
export function validPid(pid: unknown): pid is number;
export function relateStartTokens(left: unknown, right: unknown): StartRelation;
export function relateProcessStart(expected: unknown, current: unknown): StartRelation;
export function sameProcessRecord(expected: unknown, current: unknown): boolean;
export function compareProcessRecords(expected: unknown, current: unknown): RecordRelation;
export function recordedProcessEnded(expected: unknown, observation: { status: string; current: unknown }): boolean;
export function parseLinuxProcessStat(text: string, pid?: number): { startToken: string; ended: boolean } | null;
export const fixedPsEnvironment: Readonly<{ LC_ALL: "C"; TZ: "UTC" }>;
export function fixedPsArguments(pid: number): string[];
export function parseFixedPsFacts(output: string | null | undefined, hash: (text: string) => string): { startToken: string; commandHash: string; stable: string } | null;
export function parseWindowsProcessFacts(output: unknown): { startToken: string; commandLine: string | null } | null;
export function processAnswerMs(platform: string): number;
export const windowsSystemModulesOnly: string;
export function readablePsEnvironment(platform: string): Record<string, string>;
export function livenessOfSignal(code: string | undefined): "alive" | "exited" | "unknown";
