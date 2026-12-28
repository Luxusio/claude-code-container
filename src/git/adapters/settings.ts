import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { nativeFolders } from "../../project/adapters/folders.js";
import { ServerError } from "../../server/adapters/errors.js";
import { jsonStore } from "../../server/adapters/json-store.js";
import { digest, fileState, readLink, text } from "./files.js";
import { read, text as answer } from "./run.js";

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

export interface Settings { own: Setting[]; user: Set<string> }
const same = (key: string, value: string) => key + "\n" + value;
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
    const parts = listed.split("\0"), user = new Set<string>(), own: Setting[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
        const entry = parts[i + 1], end = entry.indexOf("\n");
        const [key,value] = end < 0 ? [entry,"true"] : [entry.slice(0,end),entry.slice(end + 1)];
        if (["local","worktree"].includes(parts[i])) own.push([key,value]); else user.add(same(key,value));
    }
    return {own,user};
}
const partsOf = (key: string) => /^([^.]+)\.(?:(.*)\.)?([^.]+)$/s.exec(key) ?? [];
const hidden = "•••";
/** An address without its login and without the values of its query. */
const openAddress = (value: string) => value.replace(/(:\/\/)[^/?#]*@/g,"$1" + hidden + "@").replace(/^[^/?#:@]*:[^/?#]*@/,hidden + "@")
    .replace(/([?&][^=&#]*=)[^&#]+/g,"$1" + hidden);
/** Only plain words of an address or of a printed text are left out of a command, so that no part of a program can hide there. */
const openCommand = (value: string) => value.replace(/(:\/\/)[\w.~%:+=-]+@/g,"$1" + hidden + "@")
    .replace(/(\b(?:echo|printf)\b[^;&|`$()<>\n]*?password=)[^\s"'\\;&|`$()<>]+/g,"$1" + hidden);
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
        if ((command || connection) && !user.has(same(key,value))) found.set(same(key,value),open(key,value));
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
/** Working copies of one repository can have different commands, so each one is remembered on its own. */
export function notAllowed(common: string, commands: Setting[]) {
    if (!commands.length) return [];
    const known = permitted(common);
    return commands.filter(command => !known.has(commandsId([command])));
}
export function trust(common: string, commands: Setting[]) {
    const key = permissionKey(common);
    if (!key) throw new ServerError("not-readable","저장소의 .git 폴더를 읽을 수 없어 허용을 저장하지 못했습니다.");
    store.update(all => { all[key] = [...new Set([...all[key]?.split(" ") ?? [],...commands.map(command => commandsId([command]))])].join(" "); });
}
/** What Git may see. Of a filter that is not allowed nothing is left: `required` without its command would make Git give up. */
function without(own: Setting[], refused: Setting[]) {
    const keys = new Set(refused.map(([key]) => key));
    const sections = refused.map(([key]) => key).filter(key => programs.test(key) && /^(lfs|filter)\./.test(key))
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

/** Settings that name a list of patterns. Git gets a copy of the list. */
const lists = ["core.excludesfile","core.attributesfile"];
const escaped = (value: string) => '"' + value.replace(/[\\"]/g,"\\$&").replace(/\n/g,"\\n") + '"';
/** The text of a settings file, and the lists that it names, by the name of their setting. */
export interface PrivateFiles { config: string; lists: Map<string,string> }
export function writeSettings(settings: Setting[], place: string, base: string): PrivateFiles {
    const files: PrivateFiles = {config:"",lists:new Map()};
    for (const [key,value] of settings) {
        const [,section,sub,name] = partsOf(key);
        if (!section) continue;
        let used = value;
        if (lists.includes(key)) {
            let patterns = "";
            // Git also goes on without a list that is not there.
            try { patterns = text(resolve(base,value.replace(/^~(?=\/)/,homedir())),sizeLimit); } catch { /* empty */ }
            files.lists.set(name,patterns);
            used = join(place,name);
        }
        files.config += "[" + section + (sub === undefined ? "" : " " + escaped(sub)) + "]\n\t" + name + " = " + escaped(used) + "\n";
    }
    return files;
}
/** Makes `place` stand for the shared Git directory: other settings, everything else is the real one, also for writing. */
export function fillPlace(place: string, common: string, files: PrivateFiles) {
    for (const [name,patterns] of files.lists) writeFileSync(join(place,name),patterns);
    writeFileSync(join(place,"config"),files.config);
    for (const name of ["objects","refs","reftable","packed-refs","shallow","HEAD","logs","worktrees","info","lfs"]) {
        const target = join(common,name), file = ["packed-refs","shallow","HEAD"].includes(name);
        // Git may create the files later. Through the link they end up in the real directory.
        if (!file && !existsSync(target)) continue;
        try { symlinkSync(target,join(place,name),file ? "file" : "junction"); }
        // Windows allows links to files only with an extra right.
        catch (error) { if (process.platform !== "win32" || !file) throw error; if (existsSync(target)) copyFileSync(target,join(place,name)); }
    }
}

/** Removes the settings that a killed process left behind: they can hold a login. */
function clearPlaces() {
    for (const name of readdirSync(tmpdir())) {
        const pid = Number(/^ccc-git-(?:view|copy)-(\d+)-/.exec(name)?.[1]);
        if (!pid) continue;
        try { process.kill(pid,0); }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ESRCH") continue;
            try { rmSync(join(tmpdir(),name),{recursive:true,force:true}); } catch { /* It belongs to somebody else. */ }
        }
    }
}
let cleared = false;
/** A folder for copies of settings: a view stays while this process runs, a copy only for one piece of work. */
export function temporaryPlace(kind: "view" | "copy") {
    if (!cleared) clearPlaces();
    cleared = true;
    return mkdtempSync(join(tmpdir(),`ccc-git-${kind}-${process.pid}-`));
}

const views = new Map<string,number>(), unusedMs = 10 * 60000;
let root: string | undefined;
/**
 * How Git reads this folder from now on: with the settings of this very moment, and without commands that are not
 * allowed. An alias is one too: CCC uses none, but Git looks for one when it lacks a program. A command that is added a moment later has no effect. The place of the settings is kept for the next question.
 */
export function viewOf({directory,common}: {directory: string; common: string}, cwd: string, own: Setting[], refused: Setting[]): NodeJS.ProcessEnv {
    const kept = without(own,refused).filter(([key]) => !/^(include(if\..*)?\.path|alias\..*)$/s.test(key) && !["core.worktree","extensions.worktreeconfig"].includes(key));
    if (!root) {
        const made = root = temporaryPlace("view");
        process.once("exit",() => rmSync(made,{recursive:true,force:true}));
    }
    const links = ["objects","reftable","logs","worktrees","info","lfs"].filter(name => existsSync(join(common,name)));
    const files = writeSettings(kept,"@",cwd), place = join(root,digest(directory,cwd,...links,files.config,...files.lists.values()));
    const now = Date.now();
    for (const [old,used] of views) if (old !== place && now - used > unusedMs) { views.delete(old); rmSync(old,{recursive:true,force:true}); }
    if (!views.has(place) || !existsSync(join(place,"config"))) {
        rmSync(place,{recursive:true,force:true});
        mkdirSync(place,{recursive:true,mode:0o700});
        fillPlace(place,common,writeSettings(kept,place,cwd));
    }
    // After it has removed a working tree Git tries to remove the folder of all of them. Windows then removes the link to it, even if others are left.
    for (const name of links) if (!existsSync(join(place,name))) symlinkSync(join(common,name),join(place,name),"junction");
    views.set(place,now);
    return {GIT_DIR:directory,GIT_COMMON_DIR:place,GIT_WORK_TREE:cwd};
}
