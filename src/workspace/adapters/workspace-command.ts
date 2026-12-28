import { pasteableArgument } from "./terminal-text.js";

/** The mark of a workspace as the user has to type it. PowerShell takes a bare `@feature` for a variable and drops it, so that `ccc @feature rm`
 *  would become `ccc rm` and mean the container of the current folder. In quotes it arrives in every shell.
 *  `<branch>` stands for a name that the user knows. */
export function workspaceMark(branch: string, platform: NodeJS.Platform = process.platform): string {
    const mark = `@${branch}`, shown = branch === "<branch>" ? mark : pasteableArgument(mark);
    return platform === "win32" && shown === mark ? `"${mark}"` : shown;
}
