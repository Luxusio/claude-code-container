import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import { ServerError } from "../../server/adapters/errors.js";
import { notAllowed } from "./allowed.js";
import { clear, digest, slashes, text } from "./files.js";
import { program } from "./hook-start.js";
import { pointers, quoted, starter, type Surroundings } from "./hooks.js";
import type { Args } from "./process.js";
import type { Setting } from "./settings.js";

/**
 * A stopped rebase, `am`, cherry-pick or revert. Git keeps what is left to do in files, and goes on with whatever is in them:
 * a list can name commands, and an option a program. A session can write these files, at any time. So Git goes on in a private
 * folder that stands for the Git directory of the working copy, with a copy of them that was looked at. Afterwards what Git
 * has written there takes the real place.
 */
const folders = ["rebase-merge","rebase-apply","sequencer"], sizeLimit = 16 * 1024 * 1024;
const list = "rebase-merge/git-rebase-todo", lists = [list,"rebase-merge/git-rebase-todo.backup","rebase-merge/done"];
/** The ways to merge that Git brings itself. It would look for any other as a program. */
const strategies = new Set(["ort","recursive","resolve","octopus","ours","subtree"]);
/** What `git am` hands on to `git apply`, as Git writes it. Others name files in which it would write. */
const patchOptions = /^(\s*'(-[Cp]\d+|--(whitespace=[\w-]+|(in|ex)clude=[^'\\]*|directory=[^'\\]*|ignore-space-change|ignore-whitespace|reject))')*\s*$/;
const exec = /^([ \t]*(?:x|exec)[ \t]+)(.*?)(\r?)$/s;

export interface Rest { /** Of the list of a rebase, each once. */ commands: string[];
    /** An option with which Git would start a program or write elsewhere. */
    strange?: string }
/** Byte by byte, so that a changed line leaves the others as they are. */
const bytes = (path: string) => { try { return readFileSync(path,"latin1"); } catch { return ""; } };
const decoded = (value: string) => Buffer.from(value,"latin1");
/** What is left to do in this Git directory. The names and the format are those of Git. Anything else in there is refused. */
export function restIn(directory: string): Rest {
    const read = (name: string) => {
        const path = join(directory,name);
        if (!existsSync(path)) return undefined;
        try { text(path,sizeLimit); } catch { throw new ServerError("not-readable","멈춘 작업의 파일을 읽을 수 없습니다. 터미널에서 이어가거나 중단하세요: " + path); }
        return bytes(path);
    };
    const commands = [...new Set((read(list) ?? "").split("\n").flatMap(entry => exec.exec(entry)?.[2] ?? []))];
    const strategy = read("rebase-merge/strategy")?.trim(), patch = read("rebase-apply/apply-opt"), options = read("sequencer/opts");
    if (strategy && !strategies.has(strategy)) return {commands,strange:"strategy " + strategy};
    if (patch && !patchOptions.test(patch)) return {commands,strange:patch.trim()};
    for (const entry of options?.split(/\r?\n/) ?? []) {
        const found = /^\t([a-z-]+) = (.*)$/.exec(entry), isKnown = found ? found[1] !== "strategy" || strategies.has(found[2]) : entry === "" || entry === "[options]";
        if (!isKnown) return {commands,strange:entry.trim()};
    }
    return {commands};
}
/** The commands of the list as something to allow. Each on its own, because the list gets shorter. */
export const unasked = (common: string, {commands}: Rest) =>
    notAllowed(common,commands.map((command): Setting => ["\0exec",clear(decoded(command).toString("utf8")),createHash("sha256").update(decoded(command)).digest("hex")]));
export const strangeText = (strange: string) => "이 작업은 Git에 원래 없는 옵션으로 시작되어, 이어가면 다른 프로그램이 실행되거나 다른 곳의 파일이 바뀔 수 있습니다: "
    + clear(decoded(strange).toString("utf8")).slice(0,300) + ". 여기서는 중단만 할 수 있습니다. 이어가려면 터미널에서 --continue로 실행하세요.";

/** Git goes on with files that somebody left there. */
export const goesOn = ([name,what]: Args) => ["rebase","am","cherry-pick","revert"].includes(name) && ["--continue","--skip"].includes(what);

const record = z.object({directory:z.string(),
    /** What each entry was before Git began. */
    before:z.record(z.string(),z.string()),
    /** What the real ones said then, of everything that tells whether somebody else has worked there since. */
    real:z.record(z.string(),z.string()),commands:z.record(z.string(),z.string())});
type Record_ = z.infer<typeof record>;
const file = (place: string) => join(place,"state.json"), stateOf = (place: string) => join(place,"state");
const stamp = (path: string) => { const s = lstatSync(path,{throwIfNoEntry:false,bigint:true}); return s && !s.isSymbolicLink() ? [s.ino,s.size,s.mtimeNs].join() : undefined; };

const gone = "gone";
/** Identifies everything in a file or folder. */
function contentOf(path: string): string {
    const stat = lstatSync(path,{throwIfNoEntry:false});
    if (!stat) return gone;
    if (!stat.isDirectory()) return stat.isFile() ? digest(readFileSync(path)) : "other";
    return digest(...readdirSync(path).sort().flatMap(name => [name,contentOf(join(path,name))]));
}
/** The user or another program went on with the repository, so the result of Git does not belong there any more. */
export class MovedOn extends Error {}
/** The folder that was here before `bringBack` put a new one in its place. */
const replaced = (place: string, directory: string, name: string) => join(directory,"." + basename(place) + "-old-" + name);
/** At once, so that never a part of a folder is left under its name. */
function putAside(place: string, directory: string, name: string) {
    const from = join(directory,name), old = replaced(place,directory,name);
    if (!lstatSync(from,{throwIfNoEntry:false})) return;
    rmSync(old,{recursive:true,force:true});
    renameSync(from,old);
}
/** Whether the real place is still as Git left it: as it was when Git began, as a hook was shown it, or as the result itself. */
function isUntouched(place: string, {directory,real}: Record_, isLive: boolean) {
    // While this server watched, Git itself would have written over its folders as well.
    return [...pointers,...(isLive ? [] : folders)].every(name => {
        const path = join(directory,name), now = contentOf(path);
        if (now === real[name] || now === contentOf(join(stateOf(place),name))) return true;
        if (now === gone && existsSync(replaced(place,directory,name))) return true;
        const shown = join(place,"shown-" + name);
        return pointers.includes(name) && existsSync(shown) && bytes(shown).split("\n").includes(now === gone ? gone : bytes(path).trimEnd());
    });
}
/** Makes the private folder. Answers its path. */
export function holdState(place: string, {cwd,gitDir,commonDir}: {cwd: string; gitDir: string; commonDir: string}): string {
    const state = stateOf(place), before: Record_["before"] = {}, commands: Record_["commands"] = {};
    mkdirSync(state,{mode:0o700});
    const real = Object.fromEntries([...pointers,...folders].map(name => [name,contentOf(join(gitDir,name))]));
    for (const {name} of readdirSync(gitDir,{withFileTypes:true}).filter(({name}) => !name.endsWith(".lock"))) {
        const from = join(gitDir,name), at = join(state,name), isOwn = folders.includes(name);
        if (isOwn) {
            // A link in there, or something that is no file, has no place in the state of Git.
            const plain = (path: string) => { const s = lstatSync(path); return s.isFile() || s.isDirectory(); };
            cpSync(from,at,{recursive:true,filter:path => { if (!plain(path)) throw new ServerError("not-permitted","멈춘 작업의 폴더에 Git이 만들지 않은 항목이 있습니다. 지운 뒤 다시 시도하세요: " + path); return true; }});
            before[name] = "copy";
        } else if (name === "HEAD") { copyFileSync(from,at); before[name] = stamp(at)!; }
        else try { symlinkSync(from,at,lstatSync(from).isDirectory() ? "junction" : "file"); before[name] = "link"; }
        // Windows allows this only with an extra right.
        catch (error) { if (process.platform !== "win32") throw error; copyFileSync(from,at); before[name] = stamp(at)!; }
    }
    // Git looks for branches by this file only, whatever its variables say.
    const shared = join(state,"commondir");
    rmSync(shared,{force:true});
    writeFileSync(shared,slashes(commonDir) + "\n");
    before.commondir = stamp(shared)!;
    // The copy and what is remembered of the real ones have to be from the same moment.
    if (["HEAD",...folders].some(name => contentOf(join(state,name)) !== real[name])) throw new ServerError("changed","방금 이 작업의 상태가 바뀌었습니다. 현재 상태를 확인하고 다시 실행하세요.");
    const rest = restIn(state);
    if (rest.strange) throw new ServerError("options",strangeText(rest.strange));
    if (unasked(commonDir,rest).length) throw new ServerError("changed","방금 rebase의 남은 작업에 실행할 명령이 추가됐습니다. 실행한 것은 없습니다. 내용을 다시 확인하세요.");
    const around: Surroundings = {place,common:commonDir,directory:gitDir,cwd,state};
    rest.commands.forEach((command,index) => {
        // Git starts the lines of its list with its own variables, which lead to the private folders.
        const script = join(place,"line-" + index), run = join(place,"exec-" + index);
        writeFileSync(script,decoded(command + "\n"),{mode:0o600});
        program(run,starter(start => `${start}/bin/sh ${quoted(slashes(script))} "$@"`,around));
        commands[command] = Buffer.from(quoted(slashes(run))).toString("latin1");
    });
    if (rest.commands.length) writeFileSync(join(state,list),bytes(join(state,list)).split("\n").map(entry => {
        const [,start,command,end] = exec.exec(entry) ?? [];
        return command === undefined ? entry : start + commands[command] + end;
    }).join("\n"),"latin1");
    // Without this file nothing has begun, so it is there as a whole or not at all.
    writeFileSync(file(place) + ".new",JSON.stringify({directory:gitDir,before,real,commands} satisfies Record_),{mode:0o600});
    renameSync(file(place) + ".new",file(place));
    return state;
}
/** The names under which Git started commands, as the user knows them. */
export function withCommands(place: string, words: string) {
    if (!existsSync(file(place))) return words;
    return Object.entries(record.parse(JSON.parse(readFileSync(file(place),"utf8"))).commands).reduce((all,[command,run]) => all.replaceAll(decoded(run).toString("utf8"),() => decoded(command).toString("utf8")),words);
}
/** Puts what Git has written into the real place. It can be done again after it was broken off. `isLive`: Git has ended just now.
 *  Throws `MovedOn` and changes nothing if somebody else has worked there since. */
export function bringBack(place: string, isLive = false) {
    if (!existsSync(file(place))) return;
    const held = record.parse(JSON.parse(readFileSync(file(place),"utf8"))), {directory,before,commands} = held, state = stateOf(place);
    for (const name of lists) {
        const at = join(state,name);
        if (!existsSync(at)) continue;
        const now = bytes(at), was = Object.entries(commands).reduce((all,[command,run]) => all.replaceAll(run,() => command),now);
        if (was !== now) writeFileSync(at,was,"latin1");
    }
    if (!isUntouched(place,held,isLive)) throw new MovedOn("The repository is not as Git left it: " + directory);
    const names = readdirSync(state).filter(name => !name.endsWith(".lock"));
    // Where the branch is comes first: everything else can be found again from there.
    for (const name of names.sort((a,b) => Number(b === "HEAD") - Number(a === "HEAD"))) {
        const at = join(state,name), now = stamp(at);
        if (now === undefined || now === before[name]) continue;
        // Never through a link that somebody has put there meanwhile.
        const next = join(directory,"." + basename(place) + "-" + name), to = join(directory,name);
        rmSync(next,{recursive:true,force:true});
        cpSync(at,next,{recursive:true});
        if (lstatSync(next).isDirectory() || lstatSync(to,{throwIfNoEntry:false})?.isDirectory()) putAside(place,directory,name);
        renameSync(next,to);
        rmSync(replaced(place,directory,name),{recursive:true,force:true});
    }
    // A hook may have been shown one that Git has removed since then.
    for (const name of [...Object.keys(before),...pointers]) if (!names.includes(name)) {
        putAside(place,directory,name);
        rmSync(replaced(place,directory,name),{recursive:true,force:true});
    }
    rmSync(file(place));
}

const keptName = /^ccc-git-kept-[\w-]+$/;
/** Leaves only what Git had done, for the user to know of. The settings can hold a login. */
export function keepApart(place: string) {
    for (const name of readdirSync(place)) if (join(place,name) !== stateOf(place) && join(place,name) !== file(place)) rmSync(join(place,name),{recursive:true,force:true});
    renameSync(place,join(dirname(place),"ccc-git-kept-" + randomUUID()));
}
/** What is kept of an earlier run in this Git directory. `commit`: where it had come to, unless a branch leads there. */
export function keptOf(folder: string, directory: string): {id: string; commit?: string} | undefined {
    for (const id of readdirSync(folder).filter(name => keptName.test(name))) try {
        if (record.parse(JSON.parse(readFileSync(file(join(folder,id)),"utf8"))).directory !== directory) continue;
        const head = bytes(join(stateOf(join(folder,id)),"HEAD")).trim();
        return {id,...(/^[0-9a-f]{40,64}$/.test(head) ? {commit:head} : {})};
    } catch { /* It is gone, or was not written to its end. */ }
    return undefined;
}
export function forget(folder: string, id: string) { if (keptName.test(id)) rmSync(join(folder,id),{recursive:true,force:true}); }
