import { isAbsolute, join } from "node:path";
import { refreshProgramFolders, withoutProgramSearch } from "@ccc/device-lab/program-search.js";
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
    return env;
}

export function localShell(cwd: string, source: NodeJS.ProcessEnv = process.env): Command {
    const windows = process.platform === "win32";
    const preferred = windows ? source.ComSpec : source.SHELL;
    const fallback = windows ? join(source.SystemRoot ?? "C:\\Windows","System32","cmd.exe") : "/bin/sh";
    return {file:preferred && isAbsolute(preferred) ? preferred : fallback, args:windows ? [] : ["-i"], cwd,
        env:terminalEnvironment(cwd,source), mode:"pty"};
}
