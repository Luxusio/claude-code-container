import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { clear, namedFrom, slashes, within } from "./files.js";
import type { Setting, Settings } from "./settings.js";

/** Every hook that Git looks for by name while it works here. */
const names = ["applypatch-msg","pre-applypatch","post-applypatch","pre-commit","pre-merge-commit","prepare-commit-msg","commit-msg","post-commit",
    "pre-rebase","post-checkout","post-merge","pre-push","reference-transaction","pre-auto-gc","post-rewrite","post-index-change"] as const;
/** Those that Git runs in the repository that receives a push. */
const receiving = ["pre-receive","update","proc-receive","post-receive","post-update","push-to-checkout","reference-transaction","post-index-change"] as const;
export type HookName = typeof names[number] | typeof receiving[number];
const windows = process.platform === "win32", sizeLimit = 64 * 1024 * 1024, countLimit = 500;

/** A file that runs as a hook or that a hook finds next to itself. */
export interface HookFile {
    path: string;
    /** Of its content. Undefined: larger than CCC reads. */
    hash?: string;
    /** What the user reads before allowing it. */
    shown: string;
    runs: boolean }
export interface Hook extends HookFile { name: HookName }
export interface Neighbour extends HookFile { /** From the folder of the hooks, with slashes. */ way: string }
export interface Hooks {
    /** The user has named this folder for all repositories, and it is in none of them. Nobody is asked about it. */
    own: boolean;
    list: Hook[];
    /** Where they are, by the name that Git uses. */
    folder?: string;
    /** The top of the working copy or of the Git directory in which that folder is. */
    base?: string;
    others: Neighbour[];
    /** Folders of other repositories that belong to a `.git` among them. */
    repositories: string[];
    /** Everything in that folder, in the one above for Husky and in `repositories`, from that folder, also what cannot be read. */
    ways: string[];
    /** There is too much next to the hooks to look at it. */
    crowded?: true;
    /** They are in the top folder of the working copy, so that the `.git` there is the one of this repository. */
    top?: true;
    /** What the running change itself makes of them, one after the other. The user has allowed all of it. */
    later?: Later[];
}
export interface Later { hooks: Hooks; /** Of those that differ from now. */ contents: Map<string,Buffer> }
export const noHooks: Hooks = {own:false,list:[],others:[],repositories:[],ways:[]};

/** Undefined if this is no file. */
function open(path: string) {
    let file;
    // A pipe would stop the whole server.
    try { file = openSync(path,constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)); } catch { return undefined; }
    const stat = fstatSync(file,{bigint:true});
    if (stat.isFile()) return {file,stat};
    closeSync(file);
    return undefined;
}
function contentOf(file: number): Buffer | undefined {
    const chunks: Buffer[] = [];
    for (let size = 0; size <= sizeLimit;) {
        const chunk = Buffer.alloc(256 * 1024), read = readSync(file,chunk,0,chunk.length,null);
        if (!read) return Buffer.concat(chunks);
        chunks.push(chunk.subarray(0,read));
        size += read;
    }
    return undefined;
}
const hashOf = (content: Buffer) => createHash("sha256").update(content).digest("hex");
/** The content that the user has allowed, or undefined if the file is not that any more. */
export function contentWith({path,hash}: HookFile): Buffer | undefined {
    const found = open(path);
    if (!found) return undefined;
    try {
        const content = contentOf(found.file);
        return content && hashOf(content) === hash ? content : undefined;
    } finally { closeSync(found.file); }
}
const isText = (content: Buffer) => !content.subarray(0,8000).includes(0);
const linesShown = 40, lengthShown = 4000;
function shownOf(content: Buffer | undefined, path: string, inRepository: boolean) {
    if (!inRepository || !content || !isText(content)) return path;
    const all = content.toString("utf8").trimEnd().split(/\r?\n/), lines = all.slice(0,linesShown).join("\n").slice(0,lengthShown);
    return clear(lines) + (all.join("\n").length > lines.length ? "\n(뒤에 더 있음: " + path + ")" : "");
}
const wholeLimit = 256 * 1024;
/** A file of the repository as it will be with this content. Until then nobody can open it, so all of it is shown. Undefined if that is not possible. */
export const fileWith = (path: string, content: Buffer, isProgram: boolean): HookFile | undefined =>
    content.length > wholeLimit || content.includes(0) ? undefined : {path,runs:windows || isProgram,hash:hashOf(content),shown:clear(content.toString("utf8").trimEnd().replaceAll("\r\n","\n"))};
const known = new Map<string,{state: string; seen: HookFile}>();
function look(path: string, inside: (path: string) => boolean): HookFile | undefined {
    const found = open(path);
    if (!found) return undefined;
    try {
        const {dev,ino,size,mode,mtimeNs,ctimeNs} = found.stat, state = [dev,ino,size,mode,mtimeNs,ctimeNs].join(), last = known.get(path);
        if (last?.state === state) return last.seen;
        const content = contentOf(found.file), runs = windows || (mode & 0o111n) !== 0n;
        const seen: HookFile = {path,runs,...(content ? {hash:hashOf(content)} : {}),shown:shownOf(content,path,inside(realpathSync(path)))};
        known.set(path,{state,seen});
        return seen;
    } finally { closeSync(found.file); }
}
/** Git puts these examples next to the hooks of a new repository and starts none of them. Nothing else is left out. */
export const samples = ["applypatch-msg","commit-msg","fsmonitor-watchman","post-update","pre-applypatch","pre-commit","pre-merge-commit","pre-push","pre-rebase","pre-receive",
    "prepare-commit-msg","push-to-checkout","sendemail-validate","update"].map(name => name + ".sample");
const isFolder = (path: string) => statSync(path,{throwIfNoEntry:false})?.isDirectory() === true;
/** What Git reads in another repository and can start a program there. The rest changes with every fetch. */
export const startsIn = ["config","config.worktree","commondir","hooks"];
interface Found { paths: string[]; repositories: string[] }
/** Every file in this folder and below, also behind a link to a folder. Of a repository there only its name. False: more than can be looked at. */
function walk(folder: string, own: string | undefined, found: Found, above = [realOf(folder)]): boolean {
    let entries;
    try { entries = readdirSync(folder,{withFileTypes:true}); } catch { return true; }
    for (const entry of entries) {
        const path = join(folder,entry.name);
        if (path === own) continue;
        if (entry.name !== ".git" && (entry.isDirectory() || entry.isSymbolicLink() && isFolder(path))) {
            const real = realOf(path);
            // A link back up shows nothing new.
            if (!above.includes(real) && !walk(path,own,found,[...above,real])) return false;
            continue;
        }
        found.paths.push(path);
        if (entry.name === ".git") found.repositories.push(...placesOf(path));
        if (found.paths.length > countLimit) return false;
    }
    return true;
}
/** Where a repository keeps its settings and hooks, by its `.git`. A submodule has a file there, and a further working copy also shares a folder. */
function placesOf(path: string): string[] {
    const line = (file: string, start = "") => { const said = open(file); if (!said) return undefined;
        try { const text = contentOf(said.file)?.toString("utf8").trimEnd(); return text?.startsWith(start) ? resolve(dirname(file),text.slice(start.length)) : undefined; } finally { closeSync(said.file); } };
    const at = isFolder(path) ? path : line(path,"gitdir: "), shared = at && line(join(at,"commondir"));
    return [at,shared].filter(place => place !== undefined);
}
/** All that belongs to the hooks in this folder. `mine`: the folders of this repository, whose settings are looked at elsewhere. */
function filesAround(folder: string, own: string | undefined, mine: string[]): {here: string[]; there: string[]; repositories: string[]} | undefined {
    const found: Found = {paths:[],repositories:[]}, seen = new Set(mine.map(realOf)), repositories: string[] = [];
    if (!walk(folder,own,found)) return undefined;
    const here = found.paths.length;
    // The hooks of one can hold the next one.
    for (const place of found.repositories) {
        if (seen.has(realOf(place))) continue;
        seen.add(realOf(place));
        repositories.push(place);
        for (const path of startsIn.map(name => join(place,name))) {
            if (isFolder(path)) { if (!walk(path,own,found)) return undefined; }
            else if (lstatSync(path,{throwIfNoEntry:false})) found.paths.push(path);
        }
    }
    return {here:found.paths.slice(0,here),there:found.paths.slice(here),repositories};
}
const realOf = (path: string) => { try { return realpathSync(path); } catch { return path; } };
/** Husky keeps the files that the user writes one folder above its own, and starts them from there. */
export const folderAbove = (folder: string, base: string) => basename(folder) === "_" && folder !== base ? dirname(folder) : undefined;
/** Git for Windows also takes a program with the usual ending. */
const filesFor = (folder: string, name: HookName) => [name,...(windows ? [name + ".exe"] : [])].map(name => join(folder,name));
const examplesIn = (folders: string[]) => new Set(folders.flatMap(at => samples.map(name => join(at,name))));
/** Which of these files are hooks, and which only lie next to them. */
export function arranged(folder: string, files: HookFile[]): Pick<Hooks,"list" | "others"> {
    const at = new Map(files.map(file => [file.path,file])), examples = examplesIn([folder]);
    const list = names.flatMap((name): Hook[] => { const file = filesFor(folder,name).map(path => at.get(path)).find(file => file?.runs); return file ? [{...file,name}] : []; });
    const used = new Set(list.map(({path}) => path));
    return {list,others:files.filter(({path}) => !used.has(path) && !examples.has(path)).map(file => ({...file,way:slashes(relative(folder,file.path))}))};
}
/** The hooks that Git would run in this working tree at this moment. `receiver`: those that it runs in this Git directory when a push arrives. */
export function hooksOf({hooksPath}: Settings, cwd: string, common: string, receiver?: string): Hooks {
    const inside = (path: string) => within(cwd,path) || within(common,path);
    // An empty value turns all of them off.
    if (hooksPath?.value === "") return noHooks;
    const named = hooksPath?.value.replace(/^~(?=\/|$)/,homedir()), place = named === undefined ? join(common,"hooks") : resolve(receiver ?? cwd,named);
    const folder = join(realOf(dirname(place)),basename(place)), own = named !== undefined && !hooksPath!.own && isAbsolute(named) && !inside(place) && !inside(realOf(place));
    const list = (receiver === undefined ? names : receiving).flatMap((name): Hook[] => {
        const file = filesFor(folder,name).map(path => look(path,inside)).find(file => file?.runs);
        return file ? [{...file,name}] : [];
    });
    if (own || !list.length) return {...noHooks,own,list};
    const main = basename(common) === ".git" ? dirname(common) : common, base = [cwd,main].find(top => within(top,folder)) ?? folder;
    const over = folderAbove(folder,base), above = over ? readFiles(over) : [];
    // This one is asked about by its settings, also when the hooks are beside it.
    const git = join(folder,".git"), top = folder === cwd || folder === main, {here,there,repositories} = filesAround(folder,top ? git : undefined,[common,...(top ? [git] : [])]) ?? {here:undefined,there:[],repositories:[]};
    const used = new Set(list.map(({path}) => path)), examples = examplesIn([folder,...repositories.map(place => join(place,"hooks"))]), others: Neighbour[] = [];
    for (const path of [...here ?? [],...there,...above.map(name => join(dirname(folder),name))]) {
        const file = used.has(path) || examples.has(path) ? undefined : look(path,inside);
        if (file) others.push({...file,way:slashes(relative(folder,path))});
    }
    // As `find` names them in that folder (hook-start.ts).
    const ways = [...(here ?? []).map(path => "./" + slashes(relative(folder,path))),...there.map(slashes),...above.map(name => "../" + name)];
    return {own,list,folder,base,others,repositories,ways,...(here ? {} : {crowded:true}),...(top ? {top} : {})};
}
function readFiles(folder: string) {
    return readdirSync(folder,{withFileTypes:true}).filter(entry => !entry.isDirectory()).map(({name}) => name).slice(0,countLimit);
}
/** Hooks, and what lies next to them, as commands that need the permission of the user. The name cannot belong to a setting. */
export const commandsOf = ({own,list,others}: Hooks): Setting[] => own ? [] : [...list.map(({name,...file}) => ["hooks/" + name,file] as const),...others.map(file => ["hooks//" + file.way,file] as const)]
    .map(([key,{shown,hash,path}]) => [key,shown,hash ?? "too large: " + path]);
export const isHook = ([key]: Setting) => key.startsWith("hooks/") && !key.includes(":");

export const quoted = (value: string) => "'" + value.replaceAll("'","'\\''") + "'";
/** The folders that a hook must not see, because they are gone after the change, and what stands in their place. */
export interface Surroundings { place: string; common: string; directory: string; cwd: string;
    /** Stands for `directory`, and Git keeps the branch and what it does there (stopped.ts). */
    state?: string }
/** What Git sets for the programs that it starts, and what leads to the private folders. Without them a program finds the repository by its folder. */
const variables = ["GIT_DIR","GIT_WORK_TREE","GIT_COMMON_DIR"];
/** With these Git goes on with the settings of the user from one file (frozen.ts). Others get them as they were. */
export const userFile = (path: string) => ({GIT_CONFIG_GLOBAL:path,GIT_CONFIG_NOSYSTEM:"1"});
const itsOwn = () => Object.keys(userFile("")).map(name => process.env[name] === undefined ? "unset " + name : name + "=" + quoted(process.env[name]) + "; export " + name);
/** A line for the shell that starts a program of the user, which may well work in another repository. */
export const apart = (line: string) => ["unset " + variables.join(" "),...itsOwn(),line].join("; ");
/** What says where a repository is, besides the folders of its state. */
export const pointers = ["HEAD","ORIG_HEAD","CHERRY_PICK_HEAD","REVERT_HEAD","REBASE_HEAD","MERGE_HEAD"];
/** What Git starts instead of a program: `line` runs that one with the variables that Git itself would give, and begins with what it is given. */
export function starter(line: (start: string) => string, {place,common,directory,cwd,state}: Surroundings) {
    const at = quoted(slashes(place)), to = quoted(slashes(common)), its = quoted(slashes(directory)), main = directory === common && basename(common) === ".git" ? quoted(slashes(dirname(common))) : undefined;
    const private_ = state && quoted(slashes(state)), given = slashes(namedFrom(cwd,state ?? directory));
    return ["#!/bin/sh","unset GIT_COMMON_DIR " + Object.keys(alsoInside("")).join(" "),...(state ? itsOwn() : []),
        // Git was given a long path in another way (process.ts). A program that works elsewhere needs the whole one.
        ...(given === slashes(state ?? directory) ? [] : [`case $GIT_DIR in ${quoted(given)}) GIT_DIR=${private_ ?? its};; esac`]),
        ...(private_ ? [`case $GIT_DIR in ${private_}) GIT_DIR=${its};; esac`,`case $GIT_INDEX_FILE in ${private_}/index) GIT_INDEX_FILE=${its}/index;; esac`] : []),
        // The path from the top of the working copy, as Git gives it there. In another repository it then names the one of that.
        ...(main && dirname(common) === cwd ? [`case $GIT_INDEX_FILE in ${its}/index) GIT_INDEX_FILE=.git/index;; esac`] : []),
        `case $GIT_DIR in ${at}) GIT_DIR=${to};; ${at}/*) GIT_DIR=${to}/\${GIT_DIR#${at}/}; export GIT_DIR;;`,
        // In the main folder Git names neither of the two, so that a hook can work in another repository.
        ...(directory === common ? [`${quoted(slashes(directory))}) unset GIT_DIR;;`] : []),"esac",
        // The place of the settings, from which Git derives the working copy that a push updates.
        ...(main ? [`case $GIT_WORK_TREE in ${at}) cd ${main} || exit 1; unset GIT_WORK_TREE;; esac`] : []),
        `case $GIT_WORK_TREE in .|${quoted(slashes(cwd))}) unset GIT_WORK_TREE;; esac`,
        // Before 2.48 Git writes the path of the settings into a new working copy.
        `if [ -f .git ]; then read -r word there < .git; case $there in ${at}/*) { printf 'gitdir: %s\\n' ${to}/"\${there#${at}/}" > .git; } 2>/dev/null;; esac; unset word there; fi`,
        ...(private_ ? [
            // The program sees the repository as it is by now, and Git goes on from where the program leaves it.
            // What it is shown is noted before, so that a later server can tell it from what somebody else has done.
            `for name in ${pointers.join(" ")}; do from=${private_}/$name; to=${its}/$name; next=$to.${basename(place)}; shown=${at}/shown-$name`,
            '    if [ -e "$from" ]; then cat "$from" >> "$shown"; else echo gone >> "$shown"; fi',
            '    if [ ! -e "$from" ]; then rm -f "$to"; elif [ ! -L "$from" ]; then cp "$from" "$next" && mv -f "$next" "$to"; fi',
            "done",line(""),"code=$?",
            `for name in ${pointers.join(" ")}; do from=${its}/$name; to=${private_}/$name; shown=${at}/shown-$name`,
            '    if [ -e "$from" ]; then cat "$from" >> "$shown"; else echo gone >> "$shown"; fi',
            '    if [ ! -e "$from" ]; then rm -f "$to"; elif [ ! -L "$to" ]; then cp "$from" "$to.ccc" && mv -f "$to.ccc" "$to"; fi',"done",
            // With `core.splitIndex` a Git that the program starts writes the index in two files, and the second one gets a new name.
            `for from in ${its}/sharedindex.*; do to=${private_}/\${from##*/}; if [ -e "$from" ] && [ ! -e "$to" ]; then ln -s "$from" "$to"; fi; done`,"exit $code"] : [line("exec ")]),""].join("\n");
}
/** For Git and for one that it starts inside of a submodule, whose own hooks nobody has looked at. */
export const alsoInside = (folder: string) => ({GIT_CONFIG_COUNT:"1",GIT_CONFIG_KEY_0:"core.hooksPath",GIT_CONFIG_VALUE_0:folder});
