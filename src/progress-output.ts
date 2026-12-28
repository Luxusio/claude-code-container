import type { StdioOptions } from "node:child_process";

/**
 * Where a program that prepares a session prints. The standard output belongs to the
 * command the user asked for, so `ccc sh -c ... > file` holds nothing else.
 */
export const PROGRESS_STDIO: StdioOptions = ["ignore", 2, 2];
