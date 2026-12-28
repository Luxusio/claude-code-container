import { realpathSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { slashes, within } from "./files.js";
import { arranged, fileWith, folderAbove, type HookFile, type HookName, type Later } from "./hooks.js";
import { read, text } from "./question.js";
import type { Repository } from "./repository.js";
import { written } from "./unsaved.js";

/** Git starts these after it has written the files of a merge or of a commit that it makes again, and stops if they fail. */
const during: HookName[] = ["pre-merge-commit","prepare-commit-msg","commit-msg"];
const most = 500, largest = 64 * 1024 * 1024;
/**
 * The hooks as they are once Git has written the files of `tree` over those of `from`, with the content that these get on disk.
 * Undefined if none of them changes or runs then, or if it cannot be told before: then the hook itself notices it (hook-start.ts).
 */
export async function hooksAhead(repo: Repository, from: string, tree: string, env?: NodeJS.ProcessEnv): Promise<Later | undefined> {
    const {cwd,hooks} = repo, {own,folder,base,crowded} = hooks;
    if (own || crowded || !folder || !base) return undefined;
    const above = folderAbove(folder,base), files = new Map<string,HookFile>([...hooks.list,...hooks.others].map(file => [file.path,file])), ways = new Set(hooks.ways);
    // A hook can be a link to a file of the project.
    const behind = new Map<string,string[]>();
    for (const path of files.keys()) {
        let real;
        try { real = realpathSync(path); } catch { return undefined; }
        behind.set(real,[...behind.get(real) ?? [],path]);
    }
    const wayOf = (path: string) => dirname(path) === above ? "../" + basename(path) : "./" + slashes(relative(folder,path));
    try {
        const touched = (await written(repo,from,tree,env)).flatMap(target => {
            const path = join(cwd,target.path), known = behind.get(path), isBeside = within(folder,path) || dirname(path) === above;
            return known || isBeside ? [{...target,at:path,isBeside,paths:known ?? [path]}] : [];
        });
        if (!touched.length || touched.length > most || touched.some(target => target.link)) return undefined;
        const kept = touched.filter(target => target.rule !== "gone"), modes = new Map<string,string>();
        if (kept.length) for (const line of (await text(repo,["ls-tree","-r","-z","--full-tree","--format=%(objectmode) %(objectname) %(path)",tree,...kept.map(target => target.path)],{env})).split("\0"))
            modes.set(line.split(" ").slice(2).join(" "),line.split(" ",1)[0]);
        const contents = new Map<string,Buffer>();
        for (const {path,at,rule,isBeside,paths} of touched) {
            if (rule === "gone") {
                for (const one of paths) files.delete(one);
                if (isBeside) ways.delete(wayOf(at));
                continue;
            }
            const mode = modes.get(path);
            if (!mode?.startsWith("100")) return undefined;
            const {out,truncated} = await read(repo,["cat-file","--filters",tree + ":" + path],{env,limit:largest});
            if (truncated) return undefined;
            for (const one of paths) {
                files.set(one,fileWith(one,out,mode === "100755"));
                contents.set(one,out);
            }
            if (isBeside) ways.add(wayOf(at));
        }
        const later = {...hooks,...arranged(folder,[...files.values()]),ways:[...ways]};
        return [...hooks.list,...later.list].some(({name}) => during.includes(name)) ? {hooks:later,contents} : undefined;
    } catch { return undefined; }
}
