import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { within } from "./files.js";
import type { Setting, Settings } from "./settings.js";

/** Every hook that Git looks for by name while it works here. Those of a receiving repository belong to the other side of a push. */
const names = ["applypatch-msg","pre-applypatch","post-applypatch","pre-commit","pre-merge-commit","prepare-commit-msg","commit-msg","post-commit",
    "pre-rebase","post-checkout","post-merge","pre-push","reference-transaction","pre-auto-gc","post-rewrite","post-index-change"] as const;
export type HookName = typeof names[number];
const windows = process.platform === "win32", sizeLimit = 64 * 1024 * 1024;

export interface Hook { name: HookName;
    /** As Git finds it. A hook that looks for its own folder must see this path. */
    path: string;
    /** Of its content. Undefined: larger than CCC reads. */
    hash?: string;
    /** What the user reads before allowing it. */
    shown: string }
export interface Hooks {
    /** The user has named this folder for all repositories, and it is in none of them. Nobody is asked about it. */
    own: boolean;
    list: Hook[];
}
export const noHooks: Hooks = {own:false,list:[]};

/** Undefined if Git would not start this file. */
function open(path: string) {
    let file;
    // A pipe would stop the whole server.
    try { file = openSync(path,constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)); } catch { return undefined; }
    const stat = fstatSync(file,{bigint:true});
    if (stat.isFile() && (windows || stat.mode & 0o111n)) return {file,stat};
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
export function contentWith(hook: Hook): Buffer | undefined {
    const found = open(hook.path);
    if (!found) return undefined;
    try {
        const content = contentOf(found.file);
        return content && hashOf(content) === hook.hash ? content : undefined;
    } finally { closeSync(found.file); }
}
const isText = (content: Buffer) => !content.subarray(0,8000).includes(0);
const linesShown = 40, lengthShown = 4000;
function shownOf(content: Buffer | undefined, path: string, inRepository: boolean) {
    if (!inRepository || !content || !isText(content)) return path;
    const all = content.toString("utf8").trimEnd().split(/\r?\n/), lines = all.slice(0,linesShown).join("\n").slice(0,lengthShown);
    // A long line of blanks or a hidden sign must not push a part out of sight.
    const clear = lines.replace(/[\p{Cc}\p{Cf}]/gu,sign => sign === "\n" || sign === "\t" ? sign : "\\u" + sign.codePointAt(0)!.toString(16).padStart(4,"0"));
    return all.join("\n").length > lines.length ? clear + "\n(뒤에 더 있음: " + path + ")" : clear;
}
const known = new Map<string,{state: string; hook: Hook}>();
function look(name: HookName, folder: string, inside: (path: string) => boolean): Hook | undefined {
    // Git for Windows also takes a program with the usual ending.
    for (const path of [join(folder,name),...(windows ? [join(folder,name + ".exe")] : [])]) {
        const found = open(path);
        if (!found) continue;
        try {
            const {dev,ino,size,mtimeNs,ctimeNs} = found.stat, state = [dev,ino,size,mtimeNs,ctimeNs].join(), last = known.get(path);
            if (last?.state === state) return last.hook;
            const content = contentOf(found.file);
            const hook: Hook = {name,path,...(content ? {hash:hashOf(content)} : {}),shown:shownOf(content,path,inside(realpathSync(path)))};
            known.set(path,{state,hook});
            return hook;
        } finally { closeSync(found.file); }
    }
    return undefined;
}
/** The hooks that Git would run in this working tree at this moment. */
export function hooksOf({hooksPath}: Settings, cwd: string, common: string): Hooks {
    const inside = (path: string) => within(cwd,path) || within(common,path);
    // An empty value turns all of them off.
    if (hooksPath?.value === "") return noHooks;
    const named = hooksPath?.value.replace(/^~(?=\/|$)/,homedir()), folder = named === undefined ? join(common,"hooks") : resolve(cwd,named);
    const real = (() => { try { return realpathSync(folder); } catch { return folder; } })();
    const own = named !== undefined && !hooksPath!.own && isAbsolute(named) && !inside(folder) && !inside(real);
    return {own,list:names.flatMap(name => look(name,folder,inside) ?? [])};
}
/** Hooks as commands that need the permission of the user. The name cannot belong to a setting. */
export const commandsOf = ({own,list}: Hooks): Setting[] => own ? [] : list.map(({name,shown,hash,path}) => ["hooks/" + name,shown,hash ?? "too large: " + path]);
export const isHook = ([key]: Setting) => key.startsWith("hooks/") && !key.includes(":");

const shells = new Set(["sh","bash","dash","ash","ksh","zsh"]);
const quoted = (value: string) => "'" + value.replaceAll("'","'\\''") + "'";
/** Git on Windows runs these lines with its own shell, which wants slashes. */
const slashes = (path: string) => windows ? path.replaceAll("\\","/") : path;
/** How the first line of a script starts a shell. Undefined: another program, or no script. */
function shellOf(content: Buffer): string[] | undefined {
    if (!isText(content)) return undefined;
    const first = /^#!\s*(\S+)[ \t]*([^\r\n]*)/.exec(content.subarray(0,1024).toString("latin1"));
    // Git then starts it with the usual shell.
    if (!first) return ["/bin/sh"];
    const option = first[2].trim(), name = (path: string) => path.split(/[\\/]/).at(-1)!.replace(/\.exe$/i,"");
    if (name(first[1]) === "env") return shells.has(name(option)) ? [first[1],option] : undefined;
    return shells.has(name(first[1])) ? [first[1],...(option ? [option] : [])] : undefined;
}
/** The folders that a hook must not see, because they are gone after the change, and what stands in their place. */
export interface Surroundings { place: string; common: string; directory: string; cwd: string }
/**
 * What Git starts instead of the hook: it runs exactly the allowed content, `copy`, with the variables that Git itself would
 * give. A shell script still finds its own path in `$0`. For another program that is the copy.
 */
export function starter({path}: Hook, content: Buffer | undefined, copy: string, {place,common,directory,cwd}: Surroundings) {
    const at = quoted(slashes(place)), to = quoted(slashes(common)), shell = content && shellOf(content);
    const run = !content ? quoted(slashes(path))
        : shell ? [...shell.map(quoted),"-c",quoted(". " + quoted(slashes(copy))),quoted(slashes(path))].join(" ") : quoted(slashes(copy));
    return ["#!/bin/sh","unset GIT_COMMON_DIR",
        `case $GIT_DIR in ${at}/*) GIT_DIR=${to}/\${GIT_DIR#${at}/}; export GIT_DIR;;`,
        // In the main folder Git names neither of the two, so that a hook can work in another repository.
        ...(directory === common ? [`${quoted(slashes(directory))}) unset GIT_DIR;;`] : []),"esac",
        `case $GIT_WORK_TREE in .|${quoted(slashes(cwd))}) unset GIT_WORK_TREE;; esac`,
        // Before 2.48 Git writes the path of the settings into a new working copy.
        `if [ -f .git ]; then read -r word there < .git; case $there in ${at}/*) { printf 'gitdir: %s\\n' ${to}/"\${there#${at}/}" > .git; } 2>/dev/null;; esac; unset word there; fi`,
        `exec ${run} "$@"`,""].join("\n");
}
