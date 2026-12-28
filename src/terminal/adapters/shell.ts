import { isAbsolute, win32 } from "node:path";
import { refreshProgramFolders, withoutProgramSearch } from "@ccc/device-lab/program-search.js";
import { withoutLocalProxy } from "../../local-connections.js";
import type { Command } from "../ports/host.js";

/** What describes the terminal, the agent or the session that the server was started from. zsh on macOS even keeps its
 *  history and saved session in files named after TERM_SESSION_ID, which all shells would share. */
const inherited = new Set(["TMUX","TMUX_PANE","STY","WINDOW","WINDOWID","TERMCAP","COLUMNS","LINES","CCC_AGENT_KEY","CCC_AGENT_URL","CCC_SESSION_ACCOUNT",
    "TERM_SESSION_ID","TERM_PROGRAM","TERM_PROGRAM_VERSION","TERMINAL_EMULATOR","LC_TERMINAL","LC_TERMINAL_VERSION","VTE_VERSION","WT_SESSION","WT_PROFILE_ID",
    "TERMINATOR_UUID","TILIX_ID","GNOME_TERMINAL_SCREEN","GNOME_TERMINAL_SERVICE",
    "CLAUDECODE","CLAUDE_PID","CLAUDE_CODE_ENTRYPOINT","CLAUDE_CODE_SSE_PORT","CLAUDE_CODE_SESSION_ID","CLAUDE_CODE_CHILD_SESSION",
    "CLAUDE_CODE_EXECPATH","AI_AGENT",
    "CLAUDE_CODE_HOST_SESSION_ID","CLAUDE_CODE_SESSION_ATTENDED","CLAUDE_CODE_MESSAGING_SOCKET","CLAUDE_CODE_MESSAGING_TOKEN",
    "CODEX_THREAD_ID","CODEX_SANDBOX","CODEX_SANDBOX_NETWORK_DISABLED"]);
const inheritedFamily = /^(ITERM|KITTY|WEZTERM|ALACRITTY|GHOSTTY|KONSOLE|VSCODE)_/;

/** The user's environment, minus the terminal and agent identity of the server. */
export function terminalEnvironment(cwd: string, source: NodeJS.ProcessEnv = process.env, windows = process.platform === "win32") {
    if (source === process.env) refreshProgramFolders();
    const env: Record<string,string> = {};
    for (const [key,value] of Object.entries(source)) {
        if (value !== undefined && !inherited.has(key) && !inheritedFamily.test(key))
            // Windows names it `Path`, and a copy of the environment tells the two apart.
            env[windows && key.toUpperCase() === "PATH" ? "PATH" : key] = value;
    }
    withoutProgramSearch(env);
    env.PWD = cwd;
    // Without any locale a shell drops Korean input. This happens when the server
    // was not started from a terminal application.
    if (process.platform !== "win32" && !env.LC_ALL && !env.LC_CTYPE && !env.LANG)
        env.LC_CTYPE = process.platform === "darwin" ? "UTF-8" : "C.UTF-8";
    return withoutLocalProxy(env,windows);
}

export function localShell(cwd: string, source: NodeJS.ProcessEnv = process.env, windows = process.platform === "win32"): Command {
    const env = terminalEnvironment(cwd,source,windows);
    if (!windows) return {file:source.SHELL && isAbsolute(source.SHELL) ? source.SHELL : "/bin/sh",args:["-i"],cwd,env,mode:"pty"};
    const system = win32.join(source.SystemRoot ?? "C:\\Windows","System32");
    const file = source.ComSpec && win32.isAbsolute(source.ComSpec) ? source.ComSpec : win32.join(system,"cmd.exe");
    // cmd.exe cannot work in a network folder, one of WSL included, and goes to C:\Windows instead. PowerShell can.
    return cwd.startsWith("\\\\") && win32.basename(file).toLowerCase() === "cmd.exe"
        ? {file:win32.join(system,"WindowsPowerShell","v1.0","powershell.exe"),args:["-NoLogo"],cwd,env,mode:"pty"}
        : {file,args:[],cwd,env,mode:"pty"};
}
