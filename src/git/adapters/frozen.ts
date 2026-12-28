import { chmodSync, existsSync, mkdirSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ServerError } from "../../server/adapters/errors.js";
import type { Args } from "./process.js";
import { plantHooks } from "./hook-tree.js";
import { alsoInside, contentWith, noHooks, starter, type Hooks } from "./hooks.js";
import { fillPlace, noteAdded, temporaryPlace, visible, writeSettings, type Setting, type Settings } from "./settings.js";

/** A repository as somebody has looked at it. What a change runs comes from here and is never read again. */
export interface Seen { cwd: string; gitDir: string; commonDir: string; settings: Settings; hooks: Hooks;
    /** Settings that the user has not allowed. */
    refused: Setting[];
    /** The names of its submodules. */
    submodules?: string[] }
export interface Frozen { place: string; env: NodeJS.ProcessEnv;
    /** Git works with the settings as they are at that moment. */
    isReal: boolean; started(pid: number): void; done(): void }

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
function untouched({own,user}: Settings, submodules: string[]): Setting[] {
    const value = own.filter(([key]) => key === "diff.ignoresubmodules").at(-1)?.[1] === "all" || user.has("diff.ignoresubmodules\nall") ? "all" : "dirty";
    return [["diff.ignoresubmodules",value],...submodules.map((name): Setting => ["submodule." + name + ".ignore",value])];
}
/** In the way that Git reads it. */
const isOn = (value: string) => /^(true|yes|on|[+-]?0*[1-9]\d*[kmg]?)$/i.test(value);
/** What the user has set for all repositories counts only without a word of this one. */
function chosen({own,user}: Settings, key: string) {
    const value = own.filter(([name]) => name === key).at(-1)?.[1];
    return value === undefined ? [...user].some(entry => entry.startsWith(key + "\n") && isOn(entry.slice(key.length + 1))) : isOn(value);
}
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
    const place = temporaryPlace("change"), made: string[] = [];
    // Git would make these in the private folder, and they would be gone with it.
    const need = (name: string) => { const path = join(commonDir,name); if (!existsSync(path)) { mkdirSync(path); made.push(path); } };
    const done = () => {
        rmSync(place,{recursive:true,force:true,maxRetries:3});
        for (const path of made) try { rmdirSync(path); } catch { /* It is in use now. */ }
    };
    try {
        need("logs");
        if (args[0] === "worktree") need("worktrees");
        if ([...own.map(([key]) => key),...user].some(key => key.startsWith("filter.lfs."))) need("lfs");
        // The folder alone switches it on, so it is only made for those who have done that already.
        if (chosen(settings,"rerere.enabled")) need("rr-cache");
        const folder = join(place,"hooks");
        mkdirSync(folder,{mode:0o700});
        // Work in the background would go on when this folder is gone.
        const kept: Setting[] = [...visible(own,refused).filter(([key]) => !/^submodule\..*\.ignore$/s.test(key)),
            ["core.hookspath",folder],["gc.auto","0"],["maintenance.auto","false"],...untouched(settings,submodules)];
        const linked = fillPlace(place,commonDir,writeSettings(kept,place,cwd),["modules","rr-cache","remotes","branches","svn","annex"]);
        // Without the right to make links there are copies of these files, and what Git writes there would be lost. The same goes for the
        // branch of the main folder when it gets another name in a working copy.
        const isMoved = args[0] === "branch" && gitDir !== commonDir, real = (!linked && rewrites(args,commonDir,settings)) || isMoved;
        const {base} = used, planted = used.folder !== undefined && base !== undefined ? plantHooks({...used,folder:used.folder,base},path => scripts.get(path)!,place) : undefined;
        for (const hook of used.list) {
            const at = join(folder,hook.name);
            writeFileSync(at,starter(planted?.get(hook) ?? hook.path,{place,common:commonDir,directory:gitDir,cwd}),{mode:0o700});
            // The mask of this process may have taken the right to run it.
            for (const path of [at,...(planted ? [planted.get(hook)!] : [])]) chmodSync(path,0o700);
        }
        noteAdded(place,args,commonDir);
        return {place,env:{GIT_DIR:gitDir,GIT_COMMON_DIR:real ? commonDir : place,GIT_WORK_TREE:cwd,...alsoInside(folder)},isReal:real,
            // A later server leaves this folder alone while Git still runs.
            started:pid => { try { writeFileSync(join(place,"pid"),String(pid)); } catch { /* The disk is full. Git runs in any case. */ } },done};
    } catch (error) { done(); throw error; }
}
