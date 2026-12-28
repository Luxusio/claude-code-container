/** What a start would replace. */
export interface ContainerReplacement { containerId: string; running: boolean; reason: string }

/** Raised before anything changes, so that the user can be asked without holding up other terminals at the locks. */
export class ContainerReplacementUnapprovedError extends Error {
    constructor(readonly replacement: ContainerReplacement) {
        super(`Nobody has agreed to replace the container (${replacement.reason}). It was left unchanged.`);
        this.name = "ContainerReplacementUnapprovedError";
    }
}

/** The user said no, or nobody could be asked. The message is for the user. */
export class ContainerReplacementDeclinedError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ContainerReplacementDeclinedError";
    }
}

/** A place in a container of an earlier CCC says little to the user as "unexpected mount". */
const told = (reason: string) => reason.replace(/^unexpected mount (?=\/)/, "it still has a folder that CCC no longer shares, ");

export const replacementQuestion = ({ containerId, running, reason }: ContainerReplacement): string =>
    `CCC has to make the container of this project anew (${containerId.slice(0, 12)}: ${told(reason)}).\n`
    + (running ? "  It is running. What still runs in it ends.\n" : "")
    + "  Lost: programs installed with apt and their data, /tmp, and most files in /home/ccc.\n"
    + "  Kept: the project, sign-ins and conversations of Claude and Codex, ~/.ssh, and tools installed with mise.\n"
    + "  If Gemini, Antigravity or OpenCode used the sign-in of this computer until now, sign in once more in the new container.\n"
    + "Make it anew? [y/N] ";

/** `command` starts CCC for exactly this container, with the shell it is for. */
export function replacementDeclined({ containerId, running, reason }: ContainerReplacement, asked: boolean, runtime: string, command: string): string {
    const id = containerId.slice(0, 12);
    return [
        asked ? "The container was left as it is. Nothing was removed."
            : `The container of this project has to be made anew (${told(reason)}), and files in it would be lost. Nobody could be asked here, so nothing was removed.`,
        `To copy files out of it: ${runtime} cp ${id}:/path/in/the/container .`,
        ...running ? [] : [`To go on with the old one, if CCC can still use it: ${runtime} start ${id}, then the same command again.`],
        `To make it anew, answer y after this command in ${command}`,
    ].join("\n");
}
