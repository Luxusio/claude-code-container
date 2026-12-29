import type { StdioOptions } from "node:child_process";
import { styleText } from "node:util";

/**
 * Where a program that prepares a session prints. The standard output belongs to the
 * command the user asked for, so `ccc sh -c ... > file` holds nothing else.
 */
export const PROGRESS_STDIO: StdioOptions = ["ignore", 2, 2];

/** A step on the way. It is dim only where the terminal can show that: not in a file, a pipe or a terminal without colors. */
export function writeProgress(text: string): void {
    process.stderr.write(`${styleText("dim", `▸ ${text}`, { stream: process.stderr })}\n`);
}
