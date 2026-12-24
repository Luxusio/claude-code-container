import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { win32 } from "node:path";

/**
 * How CCC finds the programs of this computer: in PATH, the same on every system. Every process of CCC imports this first, because
 * Windows takes the setting from the environment of the process that starts a program.
 */
const variable = "NoDefaultCurrentDirectoryInExePath", own = "ccc";
if (process.platform === "win32") process.env[variable] ??= own;

/** The environment for the terminals of the user, which look for programs as they do outside of CCC. */
export function withoutProgramSearch<T extends NodeJS.ProcessEnv>(env: T): T {
    for (const name of Object.keys(env)) if (name.toLowerCase() === variable.toLowerCase() && env[name] === own) delete env[name];
    return env;
}

/** The folders of PATH on Windows. Quoted ones may contain semicolons. One that is not absolute depends on the current folder and is left out. */
export function windowsProgramFolders(path: string): string[] {
    return [...path.matchAll(/(?:"([^"]*)"?|'([^']*)'?|([^;]+))(?:;|$)/g)].map(([,double,single,plain]) => (double ?? single ?? plain).trim())
        .filter(folder => /^(?:[A-Za-z]:[\\/]|[\\/]{2})/.test(folder)).map(folder => win32.normalize(folder));
}

const environments = ["HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment","HKCU\\Environment"];
/** The PATH of the computer and of the user as Windows has it now, not as this process got it when it started. */
function registeredFolders(): string[] {
    const system = win32.join(process.env.SystemRoot ?? "C:\\Windows","System32"), reg = `"${win32.join(system,"reg.exe")}"`;
    // reg.exe writes in the code page of its console, which would garble names in another one.
    const line = "chcp 65001>nul & " + environments.map(key => `${reg} query "${key}" /v Path`).join(" & ");
    const {stdout} = spawnSync(win32.join(system,"cmd.exe"),["/d","/s","/c",`"${line}"`],
        {encoding:"utf8",stdio:["ignore","pipe","ignore"],windowsHide:true,windowsVerbatimArguments:true,timeout:5000});
    return registeredPaths(stdout ?? "").flatMap(windowsProgramFolders);
}
/** The values in what `reg query` prints, with their variables put in. */
export function registeredPaths(printed: string, env: NodeJS.ProcessEnv = process.env): string[] {
    const variables = new Map(Object.entries(env).map(([name,value]) => [name.toLowerCase(),value]));
    return [...printed.matchAll(/^\s+Path\s+REG_(EXPAND_)?SZ\s+(.*?)\r?$/gim)].map(([,expands,value]) =>
        expands ? value.replace(/%([^%;]+)%/g,(whole,name: string) => variables.get(name.toLowerCase()) ?? whole) : value);
}
/** Where the CLIs put themselves without adding the folder to PATH, or where npm puts them. */
function usualFolders() {
    const local = process.env.LOCALAPPDATA, roaming = process.env.APPDATA;
    return [win32.join(homedir(),".local","bin"),...(local ? [win32.join(local,"Programs","OpenAI","Codex","bin")] : []),...(roaming ? [win32.join(roaming,"npm")] : [])].filter(folder => existsSync(folder));
}
let looked = -Infinity;
/** Adds the folders of programs that were installed while this process runs, so that it and everything it starts finds them. What it had stays in front.
 *  CCC_PROGRAM_FOLDERS=given leaves PATH as it is. */
export function refreshProgramFolders(): void {
    if (process.platform !== "win32" || process.env.CCC_PROGRAM_FOLDERS === "given" || performance.now() - looked < 3000) return;
    looked = performance.now();
    const present = process.env.PATH ?? "", same = (folder: string) => folder.replace(/\\+$/,"").toLowerCase(), known = new Set(windowsProgramFolders(present).map(same));
    const added = [...registeredFolders(),...usualFolders()].filter(folder => !known.has(same(folder)) && known.add(same(folder)));
    // A folder with a semicolon in its name needs quotes.
    if (added.length) process.env.PATH = [present.replace(/;+$/,""),...added.map(folder => folder.includes(";") ? `"${folder}"` : folder)].filter(Boolean).join(";");
}

const found = new Map<string,string>();
/** The file of a program for Windows, for a start in a folder of the user. Other systems look at PATH only and get the name back. */
export function hostProgram(name: string): string {
    if (process.platform !== "win32") return name;
    const path = process.env.PATH ?? "", key = name + "\0" + path, known = found.get(key);
    if (known !== undefined) return known;
    for (const folder of windowsProgramFolders(path)) for (const ending of [".com",".exe"]) {
        const file = win32.join(folder,name + ending);
        try {
            accessSync(file,constants.F_OK);
            if (!statSync(file).isFile()) continue;
        } catch { continue; }
        found.set(key,file);
        return file;
    }
    // Not remembered: it may be installed later. The start fails with ENOENT, as for any missing program.
    return name;
}
