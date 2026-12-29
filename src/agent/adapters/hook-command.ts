import { homedir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** The hooks in `scripts/agent-hooks`, which say there what each one does. */
export type HookName = "inbox" | "subagent" | "conversation" | "activity" | "status" | "limits" | "stopping" | "asking" | "state";
/** How a CLI starts them where it runs. `line` is for the shell in which Codex, or on Unix also Claude, runs a hook. */
export interface HookCommands {
    line: (name: HookName) => string;
    /** With `args`, Claude starts the program without a shell. */
    claude: (name: HookName) => {command: string; args?: string[]};
    /** The name that Codex gives to settings from its command line, there where it runs. It files its trust in a hook under it. */
    settingsFile: string;
    /** Claude takes a status line only as text for a shell. */
    status: string;
    /** The status line of Antigravity, which starts it with `cmd.exe /c` or `sh -c`. */
    state: string;
    env: Record<string,string>;
}
export const hookFiles = ["hook.sh","hook.mjs","status.cmd"];

const quoted = (text: string) => "'" + text.replaceAll("'","'\\''") + "'";
/** `folder`: where the files are, as the CLI sees it. `node`: without one, the hook finds it.
 *  NODE_OPTIONS is for the programs of the user. Only their own status line, which the hook runs, still has to get it. */
export function unixHooks(folder: string, node?: string): HookCommands {
    const start = (name: HookName) => ["/bin/sh",quoted(folder + "/hook.sh"),name,...(node ? [quoted(node)] : [])].join(" ");
    const line = (name: HookName) => "/usr/bin/env -u NODE_OPTIONS " + start(name);
    return {line,claude:name => ({command:line(name)}),status:start("status"),state:line("state"),settingsFile:"/<session-flags>/config.toml",env:{}};
}
/** On Windows, Codex 0.167 uses cmd.exe and 0.169 PowerShell. The line for it means the same in both: it has no path in it, because PowerShell takes a
 *  quoted one at the beginning for a text, and the cmd.exe inside puts in the variable. Claude uses Git Bash or else PowerShell, which agree on hardly any quoting, but both know `~`.
 *  Git Bash cannot start a command file in a folder with a space, however it is written without quotes. Windows PowerShell can, and both start that. */
export function windowsHooks(folder: string, node: string, home = homedir()): HookCommands {
    const script = join(folder,"hook.mjs"), status = join(folder,"status.cmd"), inHome = relative(home,status);
    const isInHome = !inHome.startsWith("..") && !isAbsolute(inHome), isPlain = /^[\w:\\/.~-]+$/;
    return {
        line:name => `cmd.exe /d /s /c "%CCC_HOOK_COMMAND% ${name}"`,
        settingsFile:"C:\\<session-flags>\\config.toml",
        claude:name => ({command:node,args:[script,name]}),
        status:isPlain.test(status) ? (isInHome ? "~/" + inHome : status).split(sep).join("/")
            : "powershell.exe -NoProfile -Command '& $env:CCC_HOOK_STATUS'",
        state:"%CCC_HOOK_COMMAND% state",
        env:{CCC_HOOK_NODE:node,CCC_HOOK_STATUS:status,CCC_HOOK_COMMAND:`"${node}" "${script}"`},
    };
}
/** For a CLI on this computer, with the Node.js of CCC. */
export const hooksIn = (folder: string) => (process.platform === "win32" ? windowsHooks : unixHooks)(folder,process.execPath);
/** Straight from the installed files. */
export const packagedHooks = hooksIn(fileURLToPath(new URL("../../../scripts/agent-hooks",import.meta.url)));
