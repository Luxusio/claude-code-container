import { isAbsolute, join } from "node:path";
import type { Command } from "../ports/host.js";

const inherited = ["TMUX","TMUX_PANE","STY","WINDOW","WINDOWID","TERMCAP","COLUMNS","LINES","CCC_AGENT_KEY","CCC_AGENT_URL","CCC_SESSION_ACCOUNT"];

/** The user's environment, minus the terminal and agent identity of the server. */
export function terminalEnvironment(cwd: string, source: NodeJS.ProcessEnv = process.env) {
    const env: Record<string,string> = {};
    for (const [key,value] of Object.entries(source)) if (value !== undefined && !inherited.includes(key)) env[key] = value;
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
