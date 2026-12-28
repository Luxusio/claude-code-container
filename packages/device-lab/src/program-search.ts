import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, win32 } from "node:path";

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

/** What stands in PATH on Windows. Quoted folders may contain semicolons. */
export function windowsPathEntries(path: string): string[] {
    return [...path.matchAll(/(?:"([^"]*)"?|'([^']*)'?|([^;]+))(?:;|$)/g)].map(([,double,single,plain]) => (double ?? single ?? plain).trim());
}
/** The folders of PATH on Windows. One that is not absolute depends on the current folder and is left out. */
export function windowsProgramFolders(path: string): string[] {
    return windowsPathEntries(path)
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

let macGit = false;
/** macOS has a /usr/bin/git without Git behind it. To start it opens a window that offers Apple's tools, each time. */
function isOnlyOffer(): boolean {
    if (macGit || programFile("git") !== "/usr/bin/git") return false;
    const {status,stdout} = spawnSync("/usr/bin/xcode-select",["-p"],{encoding:"utf8",stdio:["ignore","pipe","ignore"],timeout:5000});
    macGit = status === 0 && isProgramFile(join(stdout.trim(),"usr","bin","git"));
    return !macGit;
}

const found = new Map<string,string>();
/** The file of a program for Windows, for a start in a folder of the user. Other systems look at PATH only and get the name back.
 *  The start of a program that is not there fails with ENOENT. */
export function hostProgram(name: string): string {
    if (process.platform === "darwin" && name === "git" && isOnlyOffer()) return "/usr/bin/git-not-installed";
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
    // It may have been installed since. Not remembered, because it may be later.
    refreshProgramFolders();
    return process.env.PATH === path ? name : hostProgram(name);
}

/** Whether this file can be started. A folder of the same name can not, although it passes the test for "executable". */
export function isProgramFile(file: string): boolean {
    try {
        if (process.platform !== "win32") accessSync(file,constants.X_OK);
        return statSync(file).isFile();
    } catch (error) {
        // The programs of the Microsoft Store in WindowsApps are links that only Windows can look behind.
        return process.platform === "win32" && !["ENOENT","ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "") && existsSync(file);
    }
}
/** The names that a program has as a file. The file without an ending is on Windows a script for another system. */
function fileNames(name: string): string[] {
    if (process.platform !== "win32" || /\.(?:com|exe|bat|cmd)$/i.test(name)) return [name];
    // In PATHEXT, a dot alone stands for no ending.
    return (process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").toLowerCase().split(";").filter(ending => [".com",".exe",".bat",".cmd","."].includes(ending))
        .map(ending => ending === "." ? name : name + ending);
}
function inFolders(folders: string[], name: string): string | null {
    for (const folder of folders) for (const file of fileNames(name)) if (isProgramFile(join(folder,file))) return join(folder,file);
    return null;
}
/** The file of a program in PATH, or null. Nobody is asked for it: `where` answers in the code page of the console, which garbles names. */
export function programFile(name: string, path: string = process.env.PATH ?? ""): string | null {
    if (!/^[A-Za-z0-9][\w.+-]*$/.test(name)) return null;
    return inFolders(process.platform === "win32" ? windowsProgramFolders(path) : path.split(delimiter).filter(folder => isAbsolute(folder)),name);
}

/** Where the Android SDK is, as its own tools and Android Studio place it. */
export function androidSdkFolders(): string[] {
    const {ANDROID_HOME,ANDROID_SDK_ROOT,LOCALAPPDATA,APPDATA} = process.env;
    return [...new Set([ANDROID_HOME,ANDROID_SDK_ROOT,LOCALAPPDATA && join(LOCALAPPDATA,"Android","Sdk"),APPDATA && join(APPDATA,"Android","Sdk"),
        join(homedir(),"AppData","Local","Android","Sdk"),join(homedir(),"Android","Sdk"),join(homedir(),"Library","Android","sdk"),
        "/opt/android-sdk","/usr/local/android-sdk"].filter((folder): folder is string => Boolean(folder)))];
}
function androidToolFolders(sdk: string, name: string): string[] {
    if (name === "adb") return [join(sdk,"platform-tools")];
    if (name === "emulator") return [join(sdk,"emulator")];
    if (name !== "avdmanager" && name !== "sdkmanager") return [];
    let versions: string[] = [];
    try { versions = readdirSync(join(sdk,"cmdline-tools"),{withFileTypes:true}).filter(entry => entry.isDirectory()).map(entry => entry.name); } catch { /* the command line tools are optional */ }
    return [...new Set([join(sdk,"cmdline-tools","latest","bin"),...versions.map(version => join(sdk,"cmdline-tools",version,"bin")),
        join(sdk,"cmdline-tools","bin"),join(sdk,"tools","bin")])];
}
/** The file of a tool for devices: in PATH, or where its own installer puts it. */
export function deviceProgram(name: string): string | null {
    const found = programFile(name);
    if (found) return found;
    if (process.platform === "win32") {
        const local = [process.env.LOCALAPPDATA,process.env.USERPROFILE && join(process.env.USERPROFILE,"AppData","Local"),join(homedir(),"AppData","Local")];
        const alias = inFolders(local.filter(Boolean).map(folder => join(folder!,"Microsoft","WindowsApps")),name);
        if (alias) return alias;
    }
    const tool = name.replace(/\.(?:exe|bat|cmd)$/i,"");
    return inFolders(androidSdkFolders().flatMap(sdk => androidToolFolders(sdk,tool)),name);
}
