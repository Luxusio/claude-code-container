/** What a start would replace. */
/** `sharedTools`: it has the folders of Gemini, Antigravity and OpenCode of this computer, which the new one does not get. */
export interface ContainerReplacement { containerId: string; running: boolean; reason: string; sharedTools?: true }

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

export const replacementQuestion = ({ containerId, running, reason, sharedTools }: ContainerReplacement): string =>
    `CCC has to make the container of this project anew (${containerId.slice(0, 12)}: ${told(reason)}).\n`
    + (running ? "  It is running. What still runs in it ends.\n" : "")
    + "  Lost: programs installed with apt and their data, /tmp, and most files in /home/ccc.\n"
    + `  Kept: the project, ${sharedTools ? "sign-ins and conversations of Claude and Codex" : "AI logins and conversations"}, ~/.ssh, and tools installed with mise.\n`
    + (sharedTools ? "  Gemini, Antigravity and OpenCode: you sign in once in the new one. Earlier OpenCode conversations can only be read then.\n" : "")
    + "Make it anew? [y/N] ";

export function replacementDeclined({ containerId, reason }: ContainerReplacement, asked: boolean, runtime: string): string {
    const id = containerId.slice(0, 12);
    return [
        asked ? "The container was left as it is. Nothing was removed."
            : `The container of this project has to be made anew (${told(reason)}), and files in it would be lost. Nobody could be asked here, so nothing was removed.`,
        `To copy files out of it: ${runtime} cp ${id}:/path/in/the/container .`,
        `To make it anew: run the same command ${asked ? "again" : "in a terminal"} and answer y.`,
    ].join("\n");
}
