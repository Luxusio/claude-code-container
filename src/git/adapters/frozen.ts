import { chmodSync, existsSync, mkdirSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ServerError } from "../../server/adapters/errors.js";
import type { Args } from "./process.js";
import type { Kept } from "./hook-moves.js";
import { plantHooks } from "./hook-tree.js";
import { alsoInside, apart, contentWith, noHooks, quoted, slashes, starter, userFile, type Hooks } from "./hooks.js";
import { fillPlace, lastValue, noteAdded, noteProcess, ownPrograms, temporaryPlace, userSettings, visible, writeSettings, type Setting, type Settings } from "./settings.js";
import { bringBack, goesOn, holdState, keepApart, MovedOn, withCommands } from "./stopped.js";

/** A repository as somebody has looked at it. What a change runs comes from here and is never read again. */
export interface Seen { cwd: string; gitDir: string; commonDir: string; settings: Settings; hooks: Hooks;
    /** Settings that the user has not allowed. */
    refused: Setting[];
    /** The names of its submodules. */
    submodules?: string[] }
export interface Frozen { place: string; env: NodeJS.ProcessEnv;
    /** Git works with the settings as they are at that moment. */
    isReal: boolean; started(pid: number): void;
    /** What Git said, with the names that the user knows. */
    said(words: string): string;
    /** Everything that Git has written is in its place after this. */
    done(): Kept | undefined }

const contents = new WeakMap<Hooks,Map<string,Buffer>>();
/** The allowed content of every hook and of its neighbours, from before the first change. A hook may replace itself or another one after that. */
function contentsOf(hooks: Hooks) {
    const last = contents.get(hooks);
    if (last) return last;
    const found = new Map<string,Buffer>();
    if (hooks.crowded) throw new ServerError("too-large","훅 폴더에 파일이 너무 많아 내용을 모두 확인할 수 없습니다. 실행하지 않았습니다. 훅만 있는 폴더를 core.hooksPath로 지정하세요: " + hooks.folder);
    if (!hooks.own) for (const file of [...hooks.list,...hooks.others]) {
        if (file.hash === undefined) throw new ServerError("too-large","훅 파일이 너무 커서 내용을 확인할 수 없습니다. 실행하지 않았습니다: " + file.path);
        const content = contentWith(file);
        if (!content) throw new ServerError("changed","방금 저장소의 훅이 바뀌었습니다. 내용을 다시 확인하세요: " + file.path);
        found.set(file.path,content);
    }
    contents.set(hooks,found);
    return found;
}
/** Git looks for edits inside of submodules only to mention them, and starts itself in there with the settings of that moment. */
function untouched(settings: Settings, submodules: string[]): Setting[] {
    const value = lastValue(settings,"diff.ignoresubmodules") === "all" ? "all" : "dirty";
    return [["diff.ignoresubmodules",value],...submodules.map((name): Setting => ["submodule." + name + ".ignore",value])];
}
/** In the way that Git reads it. */
const isOn = (value: string) => /^(true|yes|on|[+-]?0*[1-9]\d*[kmg]?)$/i.test(value);
const chosen = (settings: Settings, key: string) => isOn(lastValue(settings,key) ?? "");
/** Commands that replace files of the shared directory itself: a branch goes out of `packed-refs`, or `shallow` is written. They start no
 *  program besides a hook, except for a fetch, which rarely needs one of these files. */
function rewrites([name,what]: Args, commonDir: string, settings: Settings) {
    if (name === "update-ref" || name === "branch" || (name === "stash" && what === "drop")) return true;
    const prunes = () => chosen(settings,"fetch.prune") || settings.own.some(([key,value]) => /^remote\..*\.prune$/s.test(key) && isOn(value));
    return name === "fetch" && (existsSync(join(commonDir,"shallow")) || prunes());
}
/**
 * A private folder that Git takes for the shared Git directory during one change: with the settings and hooks that the
 * user has allowed, exactly as they were then. Everything else in there is the real directory. A program in a container
 * can write the real settings and hooks at any time, also while Git runs.
 */
export function freeze({cwd,gitDir,commonDir,settings,hooks,refused,submodules = []}: Seen, args: Args, withHooks: boolean): Frozen {
    const used = withHooks ? hooks : noHooks, scripts = contentsOf(used), {own,user} = settings;
    const place = temporaryPlace("change"), made: string[] = [], continues = goesOn(args);
    // Git would make these in the private folder, and they would be gone with it.
    const need = (name: string) => { const path = join(commonDir,name); if (!existsSync(path)) { mkdirSync(path); made.push(path); } };
    const clear = () => {
        rmSync(place,{recursive:true,force:true,maxRetries:3});
        for (const path of made) try { rmdirSync(path); } catch { /* It is in use now. */ }
    };
    try {
        need("logs");
        if (args[0] === "worktree") need("worktrees");
        if ([...own,...user].some(([key]) => key.startsWith("filter.lfs."))) need("lfs");
        // The folder alone switches it on, so it is only made for those who have done that already.
        if (chosen(settings,"rerere.enabled")) need("rr-cache");
        const folder = join(place,"hooks");
        mkdirSync(folder,{mode:0o700});
        // Git starts a program that signs by its path, without a shell.
        let signers = 0;
        const signer = ([key,value]: Setting): Setting => {
            if (!/^gpg\.(.*\.)?program$/s.test(key)) return [key,value];
            const at = join(place,"sign-" + signers++);
            writeFileSync(at,`#!/bin/sh\n${apart("exec " + quoted(slashes(value.replace(/^~(?=\/)/,homedir()))) + ' "$@"')}\n`,{mode:0o700});
            chmodSync(at,0o700);
            return [key,slashes(at)];
        };
        // Work in the background would go on when this folder is gone.
        const kept: Setting[] = [...ownPrograms(settings,signer),...visible(own,refused).map(signer).filter(([key]) => !/^submodule\..*\.ignore$/s.test(key)),
            ["core.hookspath",folder],["gc.auto","0"],["maintenance.auto","false"],
            // The part that is shared would stay in the private folder.
            ...(continues ? [["core.splitindex","false"] as const] : []),...untouched(settings,submodules)];
        const linked = fillPlace(place,commonDir,writeSettings(kept,place,cwd),["modules","rr-cache","remotes","branches","svn","annex"]);
        // Without the right to make links there are copies of these files, and what Git writes there would be lost. The same goes for the
        // branch of the main folder when it gets another name: Git puts a file of its own in the place of the link.
        const real = (!linked && rewrites(args,commonDir,settings)) || args[0] === "branch";
        const state = continues ? holdState(place,{cwd,gitDir,commonDir}) : undefined;
        const {base} = used, planted = used.folder !== undefined && base !== undefined ? plantHooks({...used,folder:used.folder,base},path => scripts.get(path)!,place) : undefined;
        for (const hook of used.list) {
            const at = join(folder,hook.name);
            writeFileSync(at,starter(planted?.programs.get(hook) ?? hook.path,{place,common:commonDir,directory:gitDir,cwd,...(state ? {state} : {}),...(planted?.first ? {first:planted.first} : {})}),{mode:0o700});
            // The mask of this process may have taken the right to run it.
            for (const path of [at,...(planted ? [planted.programs.get(hook)!] : [])]) chmodSync(path,0o700);
        }
        noteAdded(place,args,commonDir);
        // The user can have settings for some Git directories only, and this one is at another path now.
        const all = join(place,"user");
        if (state) writeFileSync(all,userSettings(settings),{mode:0o600});
        return {place,// Programs that Git starts compare these, and a shell on Windows writes them with slashes.
            env:{GIT_DIR:slashes(state ?? gitDir),GIT_COMMON_DIR:slashes(real ? commonDir : place),GIT_WORK_TREE:slashes(cwd),...alsoInside(folder),...(state ? userFile(all) : {})},isReal:real,
            // A later server leaves this folder alone while Git still runs.
            started:pid => { try { noteProcess(place,pid); } catch { /* The disk is full. Git runs in any case. */ } },
            said:words => state ? withCommands(place,words) : words,
            done() {
                try { bringBack(place,true); }
                // The folder stays, so that a later server can do it.
                catch (error) {
                    if (error instanceof MovedOn) {
                        keepApart(place);
                        throw new ServerError("unconfirmed","Git이 실행되는 동안 다른 프로그램이 이 저장소의 HEAD를 바꿔서 결과를 적용하지 않았습니다. 현재 상태를 확인하세요.",undefined,{cause:error});
                    }
                    throw new ServerError("unconfirmed","Git은 끝났지만 결과를 .git 폴더에 옮기지 못했습니다. 디스크 공간과 폴더 권한을 확인한 뒤 CCC를 다시 시작하면 이어서 옮깁니다: " + gitDir,undefined,{cause:error});
                }
                try { return planted?.keep(); }
                catch (error) { throw new ServerError("unconfirmed","Git은 끝났지만 훅이 자기 폴더에서 바꾼 파일을 제자리에 옮기지 못했습니다. 훅 폴더의 권한과 디스크 공간을 확인하세요.",undefined,{cause:error}); }
                finally { clear(); }
            }};
    } catch (error) { clear(); throw error; }
}
