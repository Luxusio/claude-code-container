/** An argument for a command line of cmd.exe that runs a batch file. Between quotes all of its own signs are text, only a quote has to be doubled.
 *  A backslash before the last quote would hide it from the program that the batch file starts. */
export function quoteBatchArgument(value: string): string {
    return value !== "" && !/[\s"&|<>^();,=]/.test(value) ? value : `"${value.replaceAll('"', '""').replace(/\\+$/, "$&$&")}"`;
}

/** Windows starts batch files only through cmd.exe. It takes one pair of quotes off the whole line, and Node must not add any of its own. */
export function batchInvocation(file: string, args: readonly string[]): { executable: string; args: string[]; windowsVerbatimArguments: true } {
    return { executable: "cmd.exe", args: ["/d", "/s", "/c", `"${[file, ...args].map(quoteBatchArgument).join(" ")}"`], windowsVerbatimArguments: true };
}
