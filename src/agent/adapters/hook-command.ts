import { homedir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** The hooks in `scripts/agent-hooks`, which say there what each one does. */
export type HookName = "inbox" | "subagent" | "conversation" | "activity" | "status" | "limits" | "stopping" | "asking";
/** How a CLI starts them where it runs. `line` is for the shell in which Codex, or on Unix also Claude, runs a hook. */
export interface HookCommands {
    line: (name: HookName) => string;
    /** With `args`, Claude starts the program without a shell. */
    claude: (name: HookName) => {command: string; args?: string[]};
    /** Claude takes a status line only as text for a shell. */
    status: string;
    env: Record<string,string>;
}
export const hookFiles = ["hook.sh","hook.mjs","status.cmd"];

const quoted = (text: string) => "'" + text.replaceAll("'","'\\''") + "'";
/** `folder`: where the files are, as the CLI sees it. `node`: without one, the hook finds it.
 *  NODE_OPTIONS is for the programs of the user. Only their own status line, which the hook runs, still has to get it. */
export function unixHooks(folder: string, node?: string): HookCommands {
    const start = (name: HookName) => ["/bin/sh",quoted(folder + "/hook.sh"),name,...(node ? [quoted(node)] : [])].join(" ");
    const line = (name: HookName) => "/usr/bin/env -u NODE_OPTIONS " + start(name);
    return {line,claude:name => ({command:line(name)}),status:start("status"),env:{}};
}
/** On Windows, Codex uses cmd.exe. Claude uses Git Bash or else PowerShell, which agree on hardly any quoting, but both know `~`.
 *  Git Bash cannot start a command file in a folder with a space, however it is written without quotes. Windows PowerShell can, and both start that. */
export function windowsHooks(folder: string, node: string, home = homedir()): HookCommands {
    const script = join(folder,"hook.mjs"), status = join(folder,"status.cmd"), inHome = relative(home,status);
    const isInHome = !inHome.startsWith("..") && !isAbsolute(inHome), isPlain = /^[\w:\\/.~-]+$/;
    return {
        line:name => `"${node}" "${script}" ${name}`,
        claude:name => ({command:node,args:[script,name]}),
        status:isPlain.test(status) ? (isInHome ? "~/" + inHome : status).split(sep).join("/")
            : "powershell.exe -NoProfile -Command '& $env:CCC_HOOK_STATUS'",
        env:{CCC_HOOK_NODE:node,CCC_HOOK_STATUS:status},
    };
}
/** For a CLI on this computer, with the Node.js of CCC. */
export const hooksIn = (folder: string) => (process.platform === "win32" ? windowsHooks : unixHooks)(folder,process.execPath);
/** Straight from the installed files. */
export const packagedHooks = hooksIn(fileURLToPath(new URL("../../../scripts/agent-hooks",import.meta.url)));
