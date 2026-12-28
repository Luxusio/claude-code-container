/** One argument for `adb shell`. adb puts them behind one another with a space, and the shell of the device reads the result.
 *  So each argument says itself where it ends. */
export function deviceShellWord(value: unknown): string {
    const text = String(value);
    return /^[\w@%+=:,./\u0080-\uffff-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;
}

/** The arguments of adb that run a command on the device. */
export function deviceShell(...args: unknown[]): string[] {
    return ["shell", ...args.map(deviceShellWord)];
}
