import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { probeDeviceRuntimeProcessLiveness, readStableProcessStartAsync, recordedDeviceRuntimeStartEnded } from "@ccc/device-lab/device-lab-process-identity.js";
import { nativeFolders } from "../../project/adapters/folders.js";
import { ServerError } from "../../server/adapters/errors.js";
import { featureDirectory, jsonStore } from "../../server/adapters/json-store.js";
import { correctMarker, digest, fileState, line, readLink, text, within } from "./files.js";
import { apart, isHook } from "./hooks.js";
import { read, text as answer } from "./run.js";
import { bringBack, forget, keepApart, keptOf, MovedOn } from "./stopped.js";

/**
 * Anything that can write in a repository, for example a session in a container, can name programs in its settings, and
 * Git would run them on this computer. The one rule for all of CCC: such a program runs only after the user allowed
 * exactly these commands. The same command in the user's own settings needs no question.
 *
 * Settings that decide where or how Git connects follow the same rule: with them Git would hand the login of the user,
 * which the container never had, to another computer.
 */
export type Setting = readonly [key: string, value: string, /** Digest of the original, if a login is left out here. */ original?: string];

/** Settings whose value is a command. Not here: core.fsmonitor and `ext::` addresses, which CCC never uses (process.ts),
 *  and editors and pagers, for which it always sets another program. */
const programs = new RegExp("^(core\\.(sshcommand|hookspath|gitproxy|askpass|alternaterefscommand)|credential\\.(.*\\.)?helper"
    + "|gpg\\.(.*\\.)?(program|defaultkeycommand)|filter\\..*\\.(clean|smudge|process)|merge\\..*\\.driver|diff\\.(external|.*\\.(command|textconv))"
    + "|remote\\..*\\.(uploadpack|receivepack|vcs)|submodule\\..*\\.update|hook\\..*\\.command|trailer\\..*\\.(command|cmd)|gc\\.recentobjectshook"
    + "|lfs\\.(extension\\..*\\.(clean|smudge)|customtransfer\\..*\\.(path|args)|(.*\\.)?standalonetransferagent))$","s");
/** Settings of `http` that change neither the place, nor the login, nor how the other side is checked. New ones of Git count until they are listed. */
const harmlessHttp = "version|postbuffer|lowspeed(limit|time)|maxrequests|minsessions|keepalive(idle|interval|count)|noepsv|maxretries|maxretrytime|retryafter";
/** Where Git connects, through what, whom it trusts there and which login it sends. Not here: the address of a remote, without
 *  which nothing works, `protocol.ext`, which never counts (process.ts), and what Git LFS notes on its own (`lfs.<address>.access` and `locksverify`). */
const connections = new RegExp("^(http\\.(.*\\.)?(?!(" + harmlessHttp + ")$)[^.]+|url\\..*\\.(push)?insteadof|credential\\..+"
    + "|remote\\..*\\.(proxy|proxyauthmethod|lfs(push)?url)|protocol\\.((?!ext\\.).*\\.)?allow|ssh\\.variant|transfer\\.(credentialsinurl|bundleuri)"
    + "|fetch\\.(bundleuri|uriprotocols)|lfs\\.(push)?url)$","s");
/** Words that such a setting, or a file with more settings, cannot do without. */
const hint = new RegExp("\\[(http|url|credential|protocol|ssh|transfer|fetch)|include|worktreeconfig|command|cmd|hook|proxy|askpass|helper"
    + "|program|filter|driver|textconv|external|uploadpack|receivepack|vcs|update|lfs","i");
const sizeLimit = 1024 * 1024;

export interface Settings { own: Setting[]; /** In the order in which Git reads them, because an empty value can end a list. */ user: Setting[];
    /** The folder of the hooks, if a setting names one. `own`: only the repository does. */
    hooksPath?: {value: string; own: boolean} }
const same = (key: string, value: string) => key + "\n" + value;
const has = (list: Setting[], key: string, value: string) => list.some(entry => entry[0] === key && entry[1] === value);
/** What counts for a setting with one value: the last word, and that of the repository comes last. */
export const lastValue = ({own,user}: Settings, key: string) => [...user,...own].filter(entry => entry[0] === key).at(-1)?.[1];
/** All settings in one moment, those of the repository apart. Undefined if Git refuses the folder. */
export async function settingsOf(cwd: string): Promise<Settings | undefined> {
    const link = readLink(cwd);
    // A pipe in the place of the file would hold Git up until its time is over.
    if ("common" in link && existsSync(join(link.common,"config"))) try { text(join(link.common,"config"),sizeLimit); }
    catch { throw new ServerError("not-readable","저장소의 설정 파일을 읽을 수 없습니다."); }
    const {code,out,truncated} = await read({cwd},["config","--list","--show-scope","--null"],{codes:[0,1,128]});
    return code === 128 || truncated ? undefined : settingsFrom(out.toString("utf8"));
}
/** From what `git config --list --show-scope --null` prints. */
export function settingsFrom(listed: string): Settings {
    const parts = listed.split("\0"), user: Setting[] = [], own: Setting[] = [];
    let hooksPath: Settings["hooksPath"];
    for (let i = 0; i + 1 < parts.length; i += 2) {
        const entry = parts[i + 1], end = entry.indexOf("\n");
        const [key,value] = end < 0 ? [entry,"true"] : [entry.slice(0,end),entry.slice(end + 1)];
        // These options are from CCC itself.
        if (parts[i] === "command") continue;
        const isOwn = ["local","worktree"].includes(parts[i]);
        (isOwn ? own : user).push([key,value]);
        if (key === "core.hookspath") hooksPath = {value,own:isOwn && !has(user,key,value)};
    }
    return {own,user,...(hooksPath ? {hooksPath} : {})};
}
const partsOf = (key: string) => /^([^.]+)\.(?:(.*)\.)?([^.]+)$/s.exec(key) ?? [];
const hidden = "•••";
/** An address without its login and without the values of its query. */
const openAddress = (value: string) => value.replace(/(:\/\/)[^/?#]*@/g,"$1" + hidden + "@").replace(/^[^/?#:@]*:[^/?#]*@/,hidden + "@")
    .replace(/([?&][^?=&#]*=)[^&#]+/g,"$1" + hidden);
/** Only plain words of an address or of a printed text are left out of a command, so that no part of a program can hide there. */
const openCommand = (value: string) => value.replace(/(:\/\/)[\w.~%:+=-]+@/g,"$1" + hidden + "@")
    .replace(/(\b(?:echo|printf)\b(?:(?!\b(?:echo|printf)\b)[^;&|`$()<>\n])*?password=)[^\s"'\\;&|`$()<>]+/g,"$1" + hidden);
const openKey = (key: string) => {
    const [,section,sub,name] = partsOf(key);
    return sub === undefined ? key : [section,openAddress(sub),name].join(".");
};
/** A setting as the page may show it. The digest keeps two apart that differ only in their login. */
function open(key: string, value: string): Setting {
    const name = partsOf(key)[3] ?? "";
    let shown: string;
    if (programs.test(key)) shown = openCommand(value);
    else if (name === "extraheader") shown = value && [...(/^[\w-]+:/.exec(value) ?? []),hidden].join(" ");
    else if (/(secret|password)$/.test(name)) shown = hidden;
    else shown = openAddress(value);
    const shownKey = openKey(key);
    return shownKey === key && shown === value ? [key,value] : [shownKey,shown,digest(key,value)];
}
/** The commands and connections of the repository that the user has not set up for all repositories. */
export function commandsIn({own,user}: Settings): Setting[] {
    const found = new Map<string,Setting>();
    for (const [key,value] of own) {
        const command = programs.test(key) && value !== "" && (!key.startsWith("submodule.") || value.startsWith("!"));
        // An empty helper only ends the list of those before it. Any other empty value has a meaning, such as "off".
        const connection = connections.test(key) && !programs.test(key);
        if ((command || connection) && !has(user,key,value)) found.set(same(key,value),open(key,value));
    }
    return [...found.values()];
}

const known = new Map<string,{state: string; paths: string[]}>();
/** Submodules in the index of a working tree. */
async function submodulesOf(cwd: string, gitDir: string) {
    const state = await fileState(gitDir,"index"), last = known.get(gitDir);
    if (last?.state === state) return last.paths;
    const rows = (await answer({cwd},["ls-files","--stage","-z"],{limit:1024 * 1024 * 1024,timeout:60000})).split("\0");
    const paths = rows.filter(row => row.startsWith("160000 ")).map(row => row.slice(row.indexOf("\t") + 1));
    known.set(gitDir,{state,paths});
    return paths;
}
function suspicious(common: string) {
    try { return hint.test(text(join(common,"config"),sizeLimit)); } catch { return true; }
}
/** Git looks into submodules during some changes, for example a commit, and then uses the settings that are there. */
export async function submoduleCommands(cwd: string, gitDir: string, prefix = ""): Promise<Setting[]> {
    const found: Setting[] = [];
    for (const name of await submodulesOf(cwd,gitDir)) {
        const folder = join(cwd,name), stat = lstatSync(folder,{throwIfNoEntry:false}), link = stat?.isDirectory() ? readLink(folder) : undefined;
        if (!link || link.kind === "none") continue;
        // Git also follows a link that does not lead back.
        const directory = link.kind === "broken"
            ? (await read({cwd:folder},["rev-parse","--absolute-git-dir"],{codes:[0,128]})).out.toString("utf8").trimEnd() : link.directory;
        if (!directory) continue;
        if (link.kind === "broken" || suspicious(link.common)) {
            const settings = await settingsOf(folder);
            if (!settings) throw new ServerError("not-readable","서브모듈의 Git 설정을 읽을 수 없습니다: " + prefix + name);
            found.push(...commandsIn(settings).map(([key,...rest]): Setting => [prefix + name + ": " + key,...rest]));
        }
        found.push(...await submoduleCommands(folder,directory,prefix + name + "/"));
    }
    return found;
}

/** The names that `.gitmodules` gives to submodules. Git also takes settings for them from there. */
export async function submoduleNames(cwd: string): Promise<string[]> {
    const file = join(cwd,".gitmodules");
    if (!existsSync(file)) return [];
    try { text(file,sizeLimit); } catch { throw new ServerError("not-readable",".gitmodules 파일을 읽을 수 없습니다."); }
    const {out} = await read({cwd},["config","--list","--file",file,"--no-includes","-z"],{codes:[0,1,128]});
    return [...new Set(out.toString("utf8").split("\0").flatMap(entry => /^submodule\.(.*)\.[^.\n]+(?:\n|$)/s.exec(entry)?.[1] ?? []))];
}

/** By the shared Git directory: a digest of each setting that the user has allowed there. */
const store = jsonStore<Record<string,string>>({file:"git/trust.json",version:1,initial:() => ({}),schema:z.record(z.string(),z.string())});
/** The directory itself and not its path, where another repository can be later. Undefined if it cannot be read: then nothing is allowed. */
function permissionKey(common: string) {
    const found = nativeFolders.observe(common);
    return found && digest("directory",found.inode,found.born);
}
function permitted(common: string) {
    const key = permissionKey(common);
    return new Set(key ? store.read()[key]?.split(" ") : []);
}
export const commandsId = (commands: Setting[]) => digest(...commands.flat() as string[]);
/** A session can make as many files as it wants, so for a hook, a link or a command of a rebase only the whole hash counts. */
const permission = (command: Setting) => isHook(command) || command[0].startsWith("\0") ? createHash("sha256").update(command[0] + "\0" + command[2]).digest("hex") : commandsId([command]);
/** Working copies of one repository can have different commands, so each one is remembered on its own. */
export function notAllowed(common: string, commands: Setting[]) {
    if (!commands.length) return [];
    const known = permitted(common);
    return commands.filter(command => !known.has(permission(command)));
}
export function trust(common: string, commands: Setting[]) {
    const key = permissionKey(common);
    if (!key) throw new ServerError("not-readable","저장소의 .git 폴더를 읽을 수 없어 허용을 저장하지 못했습니다.");
    store.update(all => { all[key] = [...new Set([...all[key]?.split(" ") ?? [],...commands.map(permission)])].join(" "); });
}
/** What Git may see. Of a filter or hook that is not allowed nothing is left: `required` or an event without its command would make Git give up. */
function without(own: Setting[], refused: Setting[]) {
    const keys = new Set(refused.map(([key]) => key));
    const sections = refused.map(([key]) => key).filter(key => programs.test(key) && /^(lfs|filter|hook)\./.test(key))
        .map(key => key.startsWith("lfs.") ? "lfs." : key.slice(0,key.lastIndexOf(".") + 1));
    // `refused` has the names as they are shown.
    return own.filter(([key]) => !keys.has(openKey(key)) && !sections.some(section => openKey(key).startsWith(section)));
}
/** The filters of the repository, by name, of which Git may not see everything. */
export function refusedFilters(own: Setting[], refused: Setting[]) {
    const kept = new Set(without(own,refused));
    return [...new Set(own.filter(setting => !kept.has(setting) && /^filter\..*\./s.test(setting[0])).map(([key]) => key.slice(7,key.lastIndexOf("."))))];
}
/** The filters of this folder that the user has allowed, as they are in this moment. */
export async function allowedFilters(cwd: string, common: string): Promise<Setting[]> {
    if (!permitted(common).size) return [];
    const settings = await settingsOf(cwd);
    return settings ? without(settings.own,notAllowed(common,commandsIn(settings))).filter(([key]) => /^(filter|lfs)\..*\./s.test(key)) : [];
}

/**
 * Git gives its own variables to the programs that it starts, and here they lead to private folders. A program that also works in another
 * repository, or writes a setting, would do that in the wrong place. Git LFS reads settings that name programs, so it keeps them: that
 * way it only sees the ones that are allowed. A program without a shell is not here (frozen.ts).
 */
function alone(key: string, value: string) {
    if (!value || /^filter\.lfs\.|^lfs\./.test(key) || /^\s*git[ -]lfs\b/.test(value)) return value;
    if (/^(filter\..*\.(clean|smudge|process)|merge\..*\.driver)$/s.test(key)) return apart(value);
    if (!/^credential\.(.*\.)?helper$/s.test(key)) return value;
    return "!" + apart(value.startsWith("!") ? value.slice(1) : isAbsolute(value) || value.startsWith("~/") ? value : "git credential-" + value);
}
/** The programs that the user has set up for all repositories, for the same reason. */
export function ownPrograms({user}: Settings, change: (setting: Setting) => Setting = setting => setting): Setting[] {
    const helpers = user.filter(([key]) => /^credential\.(.*\.)?helper$/s.test(key));
    return [...(helpers.length ? [["credential.helper",""] as const,...helpers] : []),
        ...user.filter(([key]) => /^(filter\..*\.(clean|smudge|process)|merge\..*\.driver|gpg\.(.*\.)?program)$/s.test(key)).map(change)];
}

/** Settings that name a list of patterns. Git gets a copy of the list. */
const lists = ["core.excludesfile","core.attributesfile"];
const escaped = (value: string) => '"' + value.replace(/[\\"]/g,"\\$&").replace(/\n/g,"\\n") + '"';
function written(key: string, value: string) {
    const [,section,sub,name] = partsOf(key);
    return section ? "[" + section + (sub === undefined ? "" : " " + escaped(sub)) + "]\n\t" + name + " = " + escaped(value) + "\n" : "";
}
/** The settings of the user for all repositories as they count here, in one file: which others it names can depend on the Git directory. */
export const userSettings = ({user}: Settings) => user.filter(([key]) => !/^include(if\..*)?\.path$/s.test(key)).map(([key,value]) => written(key,value)).join("");
/** The text of a settings file, and the lists that it names, by the name of their setting. */
export interface PrivateFiles { config: string; lists: Map<string,string> }
export function writeSettings(settings: Setting[], place: string, base: string): PrivateFiles {
    const files: PrivateFiles = {config:"",lists:new Map()};
    for (const [key,value] of settings) {
        const name = partsOf(key)[3];
        if (!name) continue;
        let used = programs.test(key) ? alone(key,value) : value;
        if (lists.includes(key)) {
            let patterns = "";
            // Git also goes on without a list that is not there.
            try { patterns = text(resolve(base,value.replace(/^~(?=\/)/,homedir())),sizeLimit); } catch { /* empty */ }
            files.lists.set(name,patterns);
            used = join(place,name);
        }
        files.config += written(key,used);
    }
    return files;
}
/** Git replaces these files, so a link can be there before they are. */
const singles = ["packed-refs","shallow","HEAD"];
/** Windows allows links to files only with an extra right. Without it these are copies, which have to follow the real ones. */
function followCopies(place: string, common: string) {
    for (const name of singles) {
        const at = join(place,name), from = join(common,name), copy = lstatSync(at,{throwIfNoEntry:false}), now = lstatSync(from,{throwIfNoEntry:false});
        if (copy?.isSymbolicLink()) continue;
        if (!now) rmSync(at,{force:true});
        else if (!copy || copy.size !== now.size || copy.mtimeMs !== now.mtimeMs) { copyFileSync(from,at); utimesSync(at,now.atime,now.mtime); }
    }
}
/** Makes `place` stand for the shared Git directory: other settings, everything else is the real one, also for writing.
 *  Answers false if some files are only copies. */
export function fillPlace(place: string, common: string, files: PrivateFiles, more: readonly string[] = []) {
    let linked = true;
    for (const [name,patterns] of files.lists) writeFileSync(join(place,name),patterns);
    writeFileSync(join(place,"config"),files.config);
    for (const name of ["objects","refs","reftable",...singles,"logs","worktrees","info","lfs",...more]) {
        const target = join(common,name), file = singles.includes(name);
        // What Git creates later ends up in the real directory through the link.
        if (!file && !existsSync(target)) continue;
        try { symlinkSync(target,join(place,name),file ? "file" : "junction"); }
        catch (error) { if (process.platform !== "win32" || !file) throw error; linked = false; }
    }
    if (!linked) followCopies(place,common);
    return linked;
}

/** Before 2.48 Git writes `place` into a new working copy, and a later server has to correct that if this one is killed. */
export function noteAdded(place: string, args: readonly string[], common: string) {
    if (args[0] === "worktree" && args[1] === "add") writeFileSync(join(place,"adds"),JSON.stringify({path:args.at(-2),common}));
}
/** Notes in `place` that this process works with it. The number is in the name, so the note is there at once and never half written. */
export function noteProcess(place: string, pid: number) {
    const note = join(place,"process-" + pid);
    writeFileSync(note,"");
    // Tells it from a later process with this number. Nothing waits for the answer.
    void readStableProcessStartAsync(pid).then(started => {
        if (!started || !existsSync(note)) return;
        writeFileSync(join(place,"started"),started);
        renameSync(join(place,"started"),note);
    }).catch(() => undefined);
}
/** Looking up when a process has started is slow on Windows. */
const asked = new Map<string,{ended: boolean; at: number}>(), askedFor = 10000;
/** Whether the process has ended, also if another one has its number by now. */
function hasEnded(pid: number, started: string) {
    if (probeDeviceRuntimeProcessLiveness(pid) === "exited") return true;
    if (!started) return false;
    const key = pid + " " + started, last = asked.get(key);
    if (last && (last.ended || performance.now() - last.at < askedFor)) return last.ended;
    const ended = recordedDeviceRuntimeStartEnded(pid,started);
    asked.set(key,{ended,at:performance.now()});
    return ended;
}
/** What an interrupted Git had done in this Git directory, if somebody has gone on there meanwhile. */
export const keptResult = (directory: string) => keptOf(featureDirectory("git-changes"),directory);
export function forgetResult(directory: string, id: string) {
    if (keptResult(directory)?.id === id) forget(featureDirectory("git-changes"),id);
}
/** Removes the settings that a killed process left behind: they can hold a login. Answers false as long as its Git still works. */
export function clearPlaces(folder: string) {
    let isDone = true;
    for (const name of readdirSync(folder)) {
        const pid = Number(/^ccc-git-(?:view|copy|change|merge)-(\d+)-/.exec(name)?.[1]);
        // An earlier server can have had the number of this one.
        if (!pid || mine.has(name)) continue;
        const processes = new Map([[pid,""]]);
        let isOlder = false;
        try {
            // Then its server had the number that this one has now.
            isOlder = pid === process.pid && lstatSync(join(folder,name)).mtimeMs < performance.timeOrigin;
            for (const note of readdirSync(join(folder,name))) {
                const found = /^process-(\d+)$/.exec(note);
                if (found) processes.set(Number(found[1]),text(join(folder,name,note)));
            }
        } catch { continue; /* It belongs to somebody else, or is just gone. */ }
        // Git goes on without the server that started it. Until both have ended, there can be something to bring back.
        if (![...processes].every(([number,started]) => (isOlder && number === pid) || hasEnded(number,started))) {
            isDone = false;
            continue;
        }
        // What Git has done since then is only in here.
        try { bringBack(join(folder,name)); }
        catch (error) {
            // Another try would find the same. The user hears of it (`keptOf`).
            if (error instanceof MovedOn) try { keepApart(join(folder,name)); continue; } catch { /* Tried again later. */ }
            isDone = false;
            continue;
        }
        try {
            const {path,common} = z.object({path:z.string(),common:z.string()}).parse(JSON.parse(text(join(folder,name,"adds"))));
            // Only if it still names this place.
            if (within(join(folder,name),line(join(path,".git")).replace(/^gitdir: /,""))) correctMarker(path,common);
        } catch { /* It added no working copy, or that is gone. */ }
        try { rmSync(join(folder,name),{recursive:true,force:true}); } catch { /* It belongs to somebody else. */ }
    }
    return isDone;
}
const cleared = new Set<string>();
/** The names of the places of this process. */
const mine = new Set<string>();
const clearOnce = (folder: string) => { if (!cleared.has(folder) && clearPlaces(folder)) cleared.add(folder); };
/** A folder for copies of settings: a view stays while this process runs, a copy or the objects of a merge only for one piece of work, and a change for one
 *  run of Git. That one also holds programs, which some systems do not start from their folder for temporary files. */
export function temporaryPlace(kind: "view" | "copy" | "change" | "merge") {
    const folder = kind === "change" ? featureDirectory("git-changes") : tmpdir();
    clearOnce(folder);
    const place = mkdtempSync(join(folder,`ccc-git-${kind}-${process.pid}-`));
    mine.add(basename(place));
    if (kind === "change") noteProcess(place,process.pid);
    return place;
}

/** What may stand in a private copy. The rest is an alias, names a file whose content is in the list already, would let the repository
 *  choose the folder in which Git writes, or names hooks: those come from hooks.ts or not at all. */
export const visible = (own: Setting[], refused: Setting[]) => without(own,refused)
    .filter(([key]) => !/^(include(if\..*)?\.path|alias\..*)$/s.test(key) && !["core.worktree","extensions.worktreeconfig","core.hookspath"].includes(key));

const views = new Map<string,number>(), unusedMs = 10 * 60000;
let root: string | undefined;
/**
 * How Git reads this folder from now on: with the settings of this very moment, and without commands that are not
 * allowed. An alias is one too: CCC uses none, but Git looks for one when it lacks a program. A command that is added a moment later has no effect. The place of the settings is kept for the next question.
 */
export function viewOf({directory,common}: {directory: string; common: string}, cwd: string, own: Setting[], refused: Setting[]): NodeJS.ProcessEnv {
    const kept = visible(own,refused);
    // Git of an earlier server may have gone on with a rebase. That has to be in its place before anybody looks.
    clearOnce(featureDirectory("git-changes"));
    if (!root) {
        const made = root = temporaryPlace("view");
        process.once("exit",() => rmSync(made,{recursive:true,force:true}));
    }
    const links = ["objects","reftable","logs","worktrees","info","lfs","remotes","branches"].filter(name => existsSync(join(common,name)));
    const files = writeSettings(kept,"@",cwd), place = join(root,digest(directory,cwd,...links,files.config,...files.lists.values()));
    const now = Date.now();
    for (const [old,used] of views) if (old !== place && now - used > unusedMs) { views.delete(old); rmSync(old,{recursive:true,force:true}); }
    if (!views.has(place) || !existsSync(join(place,"config"))) {
        rmSync(place,{recursive:true,force:true});
        mkdirSync(place,{recursive:true,mode:0o700});
        fillPlace(place,common,writeSettings(kept,place,cwd));
    }
    if (process.platform === "win32") followCopies(place,common);
    // After it has removed a working tree Git tries to remove the folder of all of them. Windows then removes the link to it, even if others are left.
    for (const name of links) if (!lstatSync(join(place,name),{throwIfNoEntry:false})) symlinkSync(join(common,name),join(place,name),"junction");
    views.set(place,now);
    return {GIT_DIR:directory,GIT_COMMON_DIR:place,GIT_WORK_TREE:cwd};
}
