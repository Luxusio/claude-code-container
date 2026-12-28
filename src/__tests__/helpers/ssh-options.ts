/** ssh takes a path with a space only in quotes. */
export const knownHostsOption = (file: string) => `UserKnownHostsFile=${/\s/.test(file) ? `"${file}"` : file}`;
