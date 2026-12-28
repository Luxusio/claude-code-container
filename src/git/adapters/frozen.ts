import { chmodSync, existsSync, mkdirSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ServerError } from "../../server/adapters/errors.js";
import type { Args } from "./process.js";
import { contentWith, noHooks, starter, type Hooks } from "./hooks.js";
import { fillPlace, temporaryPlace, visible, writeSettings, type Setting, type Settings } from "./settings.js";

/** A repository as somebody has looked at it. What a change runs comes from here and is never read again. */
export interface Seen { cwd: string; gitDir: string; commonDir: string; settings: Settings; hooks: Hooks;
    /** Settings that the user has not allowed. */
    refused: Setting[] }
export interface Frozen { env: NodeJS.ProcessEnv; config: string[]; started(pid: number): void; done(): void }

const contents = new WeakMap<Hooks,Map<string,Buffer>>();
/** The allowed content of every hook, from before the first change. A hook may replace itself or another one after that. */
function contentsOf(hooks: Hooks) {
    const last = contents.get(hooks);
    if (last) return last;
    const found = new Map<string,Buffer>();
    if (!hooks.own) for (const hook of hooks.list) {
        if (hook.hash === undefined) throw new ServerError("too-large","훅 파일이 너무 커서 내용을 확인할 수 없습니다. 실행하지 않았습니다: " + hook.path);
        const content = contentWith(hook);
        if (!content) throw new ServerError("changed","방금 저장소의 훅이 바뀌었습니다. 내용을 다시 확인하세요: " + hook.path);
        found.set(hook.name,content);
    }
    contents.set(hooks,found);
    return found;
}
/** These may delete a branch out of `packed-refs`, or write `shallow`. */
const rewrites = new Set(["update-ref","branch","stash","fetch"]);
/**
 * A private folder that Git takes for the shared Git directory during one change: with the settings and hooks that the
 * user has allowed, exactly as they were then. Everything else in there is the real directory. A program in a container
 * can write the real settings and hooks at any time, also while Git runs.
 */
export function freeze({cwd,gitDir,commonDir,settings,hooks,refused}: Seen, args: Args, withHooks: boolean): Frozen {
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
        const chosen = own.filter(([key]) => key === "rerere.enabled").at(-1)?.[1];
        if (chosen === undefined ? user.has("rerere.enabled\ntrue") : chosen === "true") need("rr-cache");
        const folder = join(place,"hooks"), copies = join(place,"allowed");
        for (const path of [folder,copies]) mkdirSync(path,{mode:0o700});
        // Work in the background would go on when this folder is gone.
        const kept: Setting[] = [...visible(own,refused),["core.hookspath",folder],["gc.auto","0"],["maintenance.auto","false"]];
        const linked = fillPlace(place,commonDir,writeSettings(kept,place,cwd),["modules","rr-cache","remotes","branches","svn","annex"]);
        // Without the right to make links there are copies of these files, and what Git writes there would be lost.
        const real = !linked && rewrites.has(args[0]);
        for (const hook of used.list) {
            const content = scripts.get(hook.name), copy = join(copies,hook.name + (hook.path.endsWith(".exe") ? ".exe" : ""));
            if (content) writeFileSync(copy,content,{mode:0o700});
            writeFileSync(join(folder,hook.name),starter(hook,content,copy,{place,common:commonDir,directory:gitDir,cwd}),{mode:0o700});
            // The mask of this process may have taken the right to run it.
            for (const path of [copy,join(folder,hook.name)]) if (existsSync(path)) chmodSync(path,0o700);
        }
        return {env:real ? {} : {GIT_DIR:gitDir,GIT_COMMON_DIR:place,GIT_WORK_TREE:cwd},config:real ? ["core.hooksPath=" + folder] : [],
            // A later server leaves this folder alone while Git still runs.
            started:pid => { try { writeFileSync(join(place,"pid"),String(pid)); } catch { /* The disk is full. Git runs in any case. */ } },done};
    } catch (error) { done(); throw error; }
}
