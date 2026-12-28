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

/** How the check names a difference says little to the user. */
const told = (reason: string) => reason.replace(/^unexpected mount (?=\/)/, "it still has a folder that CCC no longer shares, ")
    .replace(/^mount access changed for .*/, "an older CCC made it, with other access to the folders of this computer")
    .replace(/^image or user identity changed$/, "it was made with an older system image or for another user of this computer");

export const replacementQuestion = ({ containerId, running, reason }: ContainerReplacement): string =>
    `CCC has to make the container of this project anew (${containerId.slice(0, 12)}: ${told(reason)}).\n`
    + (running ? "  It is running. What still runs in it ends.\n" : "")
    + "  Lost: what was installed or saved outside of the project, such as programs from apt, /etc, /usr/local, /opt, /tmp, and most files in /home/ccc.\n"
    + "  Kept: the project, sign-ins and conversations of Claude and Codex, ~/.ssh, and the tools of mise.toml.\n"
    + "  If Gemini, Antigravity or OpenCode used the sign-in of this computer until now, sign in once more in the new container.\n"
    + "  What OpenCode kept on this computer that way can then only be read (opencode export <id>), not continued.\n"
    + "Make it anew? [y/N] ";

/** `command` starts CCC for exactly this container, with the shell it is for. */
export function replacementDeclined({ containerId, reason }: ContainerReplacement, asked: boolean, runtime: string, command: string): string {
    const id = containerId.slice(0, 12);
    return [
        asked ? "The container was left as it is. Nothing was removed."
            : `The container of this project has to be made anew (${told(reason)}), and files in it would be lost. Nobody could be asked here, so nothing was removed.`,
        `To copy files out of it: ${runtime} cp ${id}:/path/in/the/container .`,
        `To make it anew, answer y after this command in ${command}`,
    ].join("\n");
}
