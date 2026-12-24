import { execFile } from "node:child_process";
import { packagedHooks } from "../../agent/adapters/hook-command.js";

/** A hook as CCC gives it to a CLI. With `args` Claude starts the program without a shell, which CCC uses on Windows. */
export interface HookCommand { command: string; args?: string[] }

/** Starts a hook of CCC as the CLI does on this system. `env` is everything it gets besides PATH and what Windows needs to start a program. */
export function runHook({command,args}: HookCommand, input: unknown, env: Record<string,string> = {}, cwd?: string) {
    const windows = process.platform === "win32";
    const system = Object.fromEntries(["SystemRoot","ComSpec","PATHEXT","TEMP","TMP"].flatMap(name => windows && process.env[name] ? [[name,process.env[name]!]] : []));
    const options = {env:{PATH:process.env.PATH!,...system,...packagedHooks.env,...env},cwd,windowsHide:true};
    return new Promise<{out: string; code: unknown}>(done => {
        const ended = (error: {code?: unknown} | null, out: string) => done({out,code:error?.code ?? 0});
        // Codex gives its line to cmd.exe or PowerShell. scripts/real-tests/codex-hooks.mjs asks the real one.
        const child = args ? execFile(command,args,options,ended)
            : windows ? execFile(process.env.ComSpec ?? "cmd.exe",["/d","/s","/c",`"${command}"`],{...options,windowsVerbatimArguments:true},ended)
            : execFile("/bin/sh",["-c",command],options,ended);
        child.stdin!.on("error",() => undefined).end(typeof input === "string" ? input : JSON.stringify(input ?? {}));
    });
}
