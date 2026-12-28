/** The mark of a workspace as the user has to type it. PowerShell takes a bare `@feature` for a variable and drops it, so that `ccc @feature rm`
 *  would become `ccc rm` and mean the container of the current folder. In quotes it arrives in every shell. */
export function workspaceMark(branch: string, platform: NodeJS.Platform = process.platform): string {
    return platform === "win32" ? `"@${branch}"` : `@${branch}`;
}
