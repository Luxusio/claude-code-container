import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import type { Socket } from "node:net";
import { createRequire } from "node:module";
import { release } from "node:os";
import { dirname, join } from "node:path";
import { isLibrary, libraryFolder, preparePrivateDirectory } from "./state.js";

// Between a program and CCC, Windows puts a console. The one that comes with Windows answers some questions of a program itself, before CCC
// can, and drops what it does not know. Claude Code and Codex then take CCC for a terminal without OSC 7501 and never say that they wait
// for the user. node-pty brings a newer one from Microsoft, which passes both on.

const load = createRequire(import.meta.url);
const library = "conpty.node", consoleFiles = ["conpty/conpty.dll","conpty/OpenConsole.exe"];
/** From here on the console wraps long lines again when the width changes. */
const wrapsAgain = 21376;
/** How long the output is silent before a terminal whose program has ended is closed. node-pty does the same for the console of Windows. */
const silentMs = 1000;
/** After this time it is closed all the same. A program that the shell left behind can go on printing for ever. */
const lastWordsMs = 5000;

let found: {folder: string; files: string[]} | undefined;
/** What node-pty has for this computer. It is looked for once, because npm can replace the files while the owner runs. */
function installed() {
    if (found) return found;
    // The places where the library itself looks.
    const root = dirname(dirname(load.resolve("node-pty/lib/utils.js")));
    const folder = ["build/Release","build/Debug","prebuilds/win32-" + process.arch].map(place => join(root,place)).find(place => existsSync(join(place,library)));
    if (!folder) throw new Error("This node-pty has no library for this Windows.");
    const hasConsole = consoleFiles.every(file => existsSync(join(folder,file)));
    return found = {folder,files:[library,...(hasConsole ? consoleFiles : [])]};
}
let refused = false;
/** Whether terminals run in the newer console. Without its files they run in the one of Windows. */
export const hasOwnConsole = () => !refused && installed().files.length > 1;
/** For a start that failed: whether the newer console is the cause, for example because a rule of the company or a virus scanner stops its program.
 *  From then on every terminal runs in the console of Windows. */
export function refusesOwnConsole(error: unknown) {
    if (process.platform !== "win32" || !hasOwnConsole() || !/conpty/i.test((error as Error).message)) return false;
    return refused = true;
}
/** Set on Windows. See `TerminalHost.console`. */
export function consoleBuild() {
    if (process.platform !== "win32") return undefined;
    const build = Number(release().split(".")[2]) || undefined;
    return hasOwnConsole() ? Math.max(build ?? 0,wrapsAgain) : build;
}

/** Windows lets nobody delete a native library or a program while it is in use. An owner that loaded the installed ones would keep npm
 *  from updating or removing CCC for as long as a session runs. So it uses a private copy, which stays for the next owner,
 *  because this process cannot delete it either. Call this before the first terminal. */
export function keepWindowsLibrary(directory: string) {
    if (process.platform !== "win32") return;
    const utils = load("node-pty/lib/utils.js") as {loadNativeModule(name: string): {dir: string; module: unknown}}, original = utils.loadNativeModule;
    const {folder,files} = installed(), content = createHash("sha256");
    for (const file of files) content.update(readFileSync(join(folder,file)));
    const copy = libraryFolder(directory,content.digest("hex").slice(0,16));
    preparePrivateDirectory(directory);
    for (const name of readdirSync(directory)) if (isLibrary(name) && join(directory,name) !== copy) {
        try {
            // An owner that is ending still has it loaded. Then its console stays, too.
            if (!name.endsWith(".node")) rmSync(join(directory,name,library),{force:true});
            rmSync(join(directory,name),{recursive:true,force:true});
        } catch { /* The next owner tries again. */ }
    }
    for (const file of files) {
        const from = join(folder,file), to = join(copy,file);
        if (existsSync(to) && readFileSync(to).equals(readFileSync(from))) continue;
        mkdirSync(dirname(to),{recursive:true});
        cpSync(from,to,{force:true});
    }
    // The library finds its console beside the file of this name.
    const kept = {dir:copy,module:load(join(copy,library)) as unknown};
    utils.loadNativeModule = name => name === "conpty" ? kept : original(name);
}

interface Agent {
    _useConptyDll: boolean; _inSocket: Socket; _outSocket: Socket; _conoutSocketWorker: {dispose(): void};
    kill(): void;
    _getConsoleProcessList(): Promise<number[]>;
    _$onProcessExit(code: number): void;
}
let ends = false;
/** Three things that node-pty 1.1.0 for Windows does at the end of a terminal.
 *  With the console of Windows it asks a further program which processes use that console. That program opens a visible console window, and if
 *  it does not answer, node-pty ends whatever has the number of the shell five seconds later. Closing the console already ends every
 *  process in it, and `hangUp` looks after the shell. So nobody asks.
 *  With either console it waits for as long as something is printed, also by a program that the ended shell left behind.
 *  With the newer console it waits until the last program in it has ended, also when that is a server which the ended shell left behind,
 *  and it keeps the thread that read the output.
 *  And it kills the program in the same moment in which it closes that console. Claude Code could not end the servers it had started, which
 *  are in no console that closes. A console whose input ends tells its programs that the window closes, and `hangUp` gives them their moment. */
export function endLikeOtherTerminals() {
    if (ends) return;
    const {prototype:agent} = (load("node-pty/lib/windowsPtyAgent.js") as {WindowsPtyAgent: {prototype: Agent}}).WindowsPtyAgent, {kill,_$onProcessExit:exited} = agent;
    if (typeof agent._getConsoleProcessList !== "function" || typeof exited !== "function" || typeof kill !== "function") throw new Error("This node-pty ends its terminals in another way.");
    agent._getConsoleProcessList = () => Promise.resolve([]);
    agent.kill = function() {
        if (this._useConptyDll) this._inSocket.destroy();
        else kill.call(this);
    };
    agent._$onProcessExit = function(code) {
        exited.call(this,code);
        const output = this._outSocket, reader = this._conoutSocketWorker, close = () => { output.destroy(); };
        if (!output.destroyed) {
            const limit = setTimeout(close,lastWordsMs);
            output.once("close",() => { clearTimeout(limit); });
        }
        if (!this._useConptyDll) return;
        let timer = setTimeout(close,silentMs);
        output.on("data",() => {
            clearTimeout(timer);
            timer = setTimeout(close,silentMs);
        });
        const closed = () => {
            clearTimeout(timer);
            reader.dispose();
        };
        if (output.destroyed) closed();
        else output.once("close",closed);
    };
    ends = true;
}

/** What the newer console asks CCC before it starts the program. Without an answer it waits three seconds. */
const opening = "\x1b[1t\x1b[c";
/** A terminal like the one in the page. */
const terminalKind = "\x1b[?1;2c";
// Two questions that the console of Windows answers itself and the newer one passes on: whether the program has turned on marks around a
// paste (2004), and whether it gets keys as records of Windows (9001), which every console of Windows can do. Codex asks both. Without a
// yes to them within a tenth of a second it guesses from the pace of the keys what a paste is, and sends its lines one by one.
const modes = /\x1b\[\?(?:(2004|9001)\$p|([\d;]+)([hl]))/g, unfinished = /\x1b(?:\[(?:\?[\d;]*\$?)?)?$/;
/** Answers what a program or its console asks of a terminal on Windows and the page cannot know or would say too late.
 *  A window must not see these questions: its answer would come second and reach the program as keys. */
export function answerConsole(write: (text: string) => void, data: (chunk: string) => void) {
    let begin: string | undefined = "", held = "", marksPastes = false;
    const answerModes = (chunk: string) => {
        const text = held + chunk;
        // A question can come in two parts.
        held = unfinished.exec(text)?.[0] ?? "";
        const shown = text.slice(0,text.length - held.length).replace(modes,(all,asked: string | undefined,set: string | undefined,to) => {
            if (set?.split(";").includes("2004")) marksPastes = to === "h";
            if (!asked) return all;
            // Records of Windows are off until a program wants them. What the console itself told the terminal about them is not meant here.
            write(`\x1b[?${asked};${asked === "2004" && marksPastes ? 1 : 2}$y`);
            return "";
        });
        if (shown) data(shown);
    };
    return (chunk: string) => {
        if (begin === undefined) {
            answerModes(chunk);
            return;
        }
        begin += chunk;
        if (begin.length < opening.length && opening.startsWith(begin)) return;
        const asks = begin.startsWith(opening), rest = asks ? begin.slice(opening.length) : begin;
        begin = undefined;
        if (asks) write(terminalKind);
        answerModes(rest);
    };
}
