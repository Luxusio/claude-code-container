import { realProgram, scriptOf, standIn } from "./programs.js";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, vi } from "vitest";
import { commandLimit, startsManyProcesses, waitLimit } from "./limits.js";
import { temporaryHome } from "./terminal-owner.js";

startsManyProcesses();

export let home: string;
export const real = realProgram("git");
export const git = (cwd: string, ...args: string[]) => execFileSync(real,["-c","protocol.file.allow=always",...args],{cwd,timeout:commandLimit,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trimEnd();
export const at = (...parts: string[]) => join(home,...parts);
export const id = () => randomUUID();
export const calls = () => existsSync(at("calls")) ? readFileSync(at("calls"),"utf8").split("\n") : [];
/** The script that stands before the real Git here. */
export const gitScript = () => scriptOf(at("bin"),"git");
export const clones = () => calls().filter(l => l.includes(" clone ")).length;

/** A temporary home with real Git for every test of the file. */
export function useRepositoryHome() {
    beforeEach(() => {
        home = temporaryHome();
        vi.stubEnv("HOME",home);
        vi.stubEnv("GIT_CONFIG_NOSYSTEM","1");
        writeFileSync(at(".gitconfig"),"[user]\n name = T\n email = t@example.invalid\n[init]\n defaultBranch = main\n[commit]\n gpgSign = false\n");
        // The real Git behind a log. A file named after a command makes that command slow.
        mkdirSync(at("bin"));
        standIn(at("bin"),"git",`echo " $* " >> ${quoted(at("calls"))}\nfor a in "$@"; do if [ -f ${quoted(at("slow-"))}"$a" ]; then echo $$ > ${quoted(at("reached"))}; sleep 1.5; fi; done\nexec ${quoted(real)} "$@"`);
        vi.stubEnv("PATH",at("bin") + delimiter + process.env.PATH);
    });
    afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });
}

export function repository(name: string) {
    mkdirSync(at(name),{recursive:true});
    git(at(name),"init","-q");
    writeFileSync(at(name,"a.txt"),"one\n");
    git(at(name),"add",".");
    git(at(name),"commit","-qm","first");
    return at(name);
}
/** With a third slash the shell of the stand-in would have to turn /C:/ into C:/, which it must not do for other arguments. */
export const address = (folder: string) => "file://" + encodeURI(folder.replaceAll("\\","/"));
/** A path in a command that Git hands to a shell. The folder of a user can have a space in its name. */
export const quoted = (file: string) => '"' + file.replaceAll("\\","/") + '"';
/** A bare repository that plays the server. */
export function served(name: string) {
    const source = repository("src-" + name);
    git(source,"branch","develop");
    git(home,"clone","-q","--bare",source,at(name + ".git"));
    return {url:address(at(name + ".git")),bare:at(name + ".git"),source};
}
/** Every file, link and time that a user or an outside Git GUI could notice. */
export function photograph(folder: string, skip = /^\.git\/(refs|logs|worktrees|objects)(\/|$)/) {
    const rows: string[] = [];
    (function visit(path: string) {
        for (const name of readdirSync(join(folder,path)).sort()) {
            const relative = path ? path + "/" + name : name, full = join(folder,relative), stat = lstatSync(full);
            if (skip.test(relative)) continue;
            if (stat.isDirectory()) visit(relative);
            else rows.push([relative,stat.mode,stat.mtimeMs,stat.isSymbolicLink() ? readlinkSync(full) : createHash("sha256").update(readFileSync(full)).digest("hex")].join(" "));
        }
    })("");
    return rows;
}
export function other(request: [string,object]) {
    const child = spawn(process.execPath,["--import",import.meta.resolve("tsx"),fileURLToPath(new URL("./repository-client.ts",import.meta.url)),JSON.stringify(request)],{env:process.env,stdio:["ignore","pipe","inherit"]});
    let text = "";
    child.stdout.on("data",chunk => { text += chunk; });
    return {child,answer:new Promise<{value?: any; code?: string; message?: string}>(done => child.once("close",() => done(text ? JSON.parse(text) : {})))};
}
export async function until(check: () => boolean) {
    for (const end = Date.now() + waitLimit; !check();) {
        if (Date.now() > end) throw new Error("Timed out");
        await new Promise(next => setTimeout(next,20));
    }
}
export const refusal = (work: Promise<unknown>) => work.then(() => { throw new Error("expected a refusal"); },(error: {code: string; details: any}) => error);
