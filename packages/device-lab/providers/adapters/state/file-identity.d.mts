import type { BigIntStats } from "node:fs";
export interface FileNumbers { dev: bigint; ino: bigint }
export function statOfPath(path: string): BigIntStats;
export function statOfPathAsync(path: string): Promise<BigIntStats>;
export function statOfOpened(descriptor: number): BigIntStats;
export function sameFile(left: FileNumbers, right: FileNumbers): boolean;
export function sameOpenedFile(opened: BigIntStats, path: BigIntStats, size?: number): boolean;
export function sameDirectory(left: BigIntStats, right: BigIntStats): boolean;
