import { realpathSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { slashes, within } from "./files.js";
import { arranged, fileWith, folderAbove, type HookFile, type HookName, type Hooks, type Later } from "./hooks.js";
import { merged } from "./plan.js";
import { read, text } from "./question.js";
import type { Repository } from "./repository.js";
import { applied, written } from "./unsaved.js";

/** Git starts these after it has written the files of a merge or of a commit that it makes again, and stops if they fail. */
const during: HookName[] = ["pre-merge-commit","prepare-commit-msg","commit-msg"];
const most = 500, mostStates = 20, largest = 1024 * 1024;
/** `conflict`: in one of the hooks, so that Git stops there in any case. `unknown`: it cannot be told before, and the hook itself will notice it (hook-start.ts). */
type Unclear = "conflict" | "unknown";
interface Place { hooks: Hooks; folder: string; above?: string; files: Map<string,HookFile>; /** Which of them lead to a real file. A hook can be a link to one of the project. */ behind: Map<string,string[]> }
/** Where hooks are that the files of a commit can change. */
function placeOf({hooks}: Repository): Place | "unknown" | undefined {
    const {own,folder,base,crowded,list,others} = hooks;
    if (own || !folder || !base) return undefined;
    if (crowded) return "unknown";
    const files = new Map<string,HookFile>([...list,...others].map(file => [file.path,file])), behind = new Map<string,string[]>();
    for (const path of files.keys()) {
        let real;
        try { real = realpathSync(path); } catch { return "unknown"; }
        behind.set(real,[...behind.get(real) ?? [],path]);
    }
    return {hooks,folder,above:folderAbove(folder,base),files,behind};
}
const hookNamed = (path: string) => basename(path).replace(/\.exe$/,"");
const isDuring = (all: string[]) => all.some(name => (during as string[]).includes(name));
/** Files that Git has written before in the same change, with what they got. From then on the line ends that the user gave them are gone, also where the content is the old one. */
type Rewritten = Map<string,{entry: string; out: Buffer} | undefined>;
/** The hooks once Git has written the files of `tree` over those of `from`, with the content that these get on disk. Undefined if none changes that runs then. */
async function look(repo: Repository, place: Place, from: string, tree: string, conflicts: string[], rewritten: Rewritten, env?: NodeJS.ProcessEnv): Promise<Later | Unclear | undefined> {
    const {hooks,folder,above,behind} = place, files = new Map(place.files), ways = new Set(hooks.ways);
    const wayOf = (path: string) => dirname(path) === above ? "../" + basename(path) : "./" + slashes(relative(folder,path));
    const changed = new Map((await written(repo,from,tree,env)).map(({path,link}) => [path,link]));
    const touched = [...new Set([...changed.keys(),...rewritten.keys()])].flatMap(name => {
        const path = join(repo.cwd,name), known = behind.get(path), isBeside = within(folder,path) || dirname(path) === above;
        return known || isBeside ? [{path:name,link:changed.get(name),at:path,isBeside,paths:known ?? [path]}] : [];
    });
    for (const {path} of touched) if (!rewritten.has(path)) rewritten.set(path,undefined);
    if (!touched.length || !isDuring([...hooks.list.map(({name}) => name),...touched.map(({path}) => hookNamed(path))])) return undefined;
    if (touched.some(({path}) => conflicts.includes(path))) return "conflict";
    if (touched.length > most || touched.some(target => target.link)) return "unknown";
    const entries = new Map<string,string>(), contents = new Map<string,Buffer>();
    for (const line of (await text(repo,["ls-tree","-r","-z","--full-tree","--format=%(objectmode) %(objectname) %(path)",tree,...touched.map(target => target.path)],{env})).split("\0")) {
        const [mode,object,...path] = line.split(" ");
        entries.set(path.join(" "),mode + " " + object);
    }
    for (const {path,at,isBeside,paths} of touched) {
        const entry = entries.get(path), last = rewritten.get(path);
        if (!entry) {
            for (const one of paths) files.delete(one);
            if (isBeside) ways.delete(wayOf(at));
            continue;
        }
        if (!entry.startsWith("100")) return "unknown";
        // Git writes them by the attributes that come with them, and leaves those alone that stay as they are.
        const {out,truncated} = last?.entry === entry ? {...last,truncated:false} : await read(repo,["cat-file","--filters",tree + ":" + path],{env:{...env,GIT_ATTR_SOURCE:tree},limit:largest});
        rewritten.set(path,{entry,out});
        for (const one of paths) {
            const file = truncated ? undefined : fileWith(one,out,entry.startsWith("100755 "));
            if (!file) return "unknown";
            files.set(one,file);
            contents.set(one,out);
        }
        if (isBeside) ways.add(wayOf(at));
    }
    return {hooks:{...hooks,...arranged(folder,[...files.values()]),ways:[...ways]},contents};
}
/** The hooks as they are after a change that brings the files of `tree`. Undefined also if that cannot be told before. */
export async function hooksAhead(repo: Repository, from: string, tree: string, env?: NodeJS.ProcessEnv): Promise<Later | undefined> {
    const place = placeOf(repo);
    if (!place || place === "unknown") return undefined;
    const found = await look(repo,place,from,tree,[],new Map(),env).catch(() => undefined);
    return typeof found === "string" ? undefined : found;
}
/**
 * The hooks at each step of a rebase: Git goes to `onto` and makes the commits of `range` again there, which leave `base`. `now`: what the folder has.
 * Undefined if a step cannot be told before. `begins`: Git also goes to `onto` itself, and puts back these files that are not as in `now`.
 */
export async function hooksAlong(repo: Repository, now: string, onto: string, base: string | undefined, range: string[], begins?: string[]): Promise<Later[] | undefined> {
    const place = placeOf(repo), all: Later[] = [];
    if (!place) return all;
    if (place === "unknown") return undefined;
    try {
        // Without one of these nothing stops on the way, however long that is.
        const writes = [...(begins ? await written(repo,now,onto) : []),...await applied(repo,range)].map(({path}) => path);
        if (!isDuring([...place.hooks.list.map(({name}) => name),...writes.map(hookNamed),...(begins ?? []).map(hookNamed)])) return all;
        const rewritten: Rewritten = new Map((begins ?? []).map(path => [path,undefined]));
        const first = begins ? await look(repo,place,now,onto,[],rewritten) : undefined;
        if (typeof first === "string") return undefined;
        if (first) all.push(first);
        // Only these change them. The files of the others do not matter here.
        const paths = [...new Set([place.above ?? place.folder,...place.behind.keys()].filter(path => within(repo.cwd,path)).map(path => slashes(relative(repo.cwd,path)) || "."))];
        if (paths.length > most) return undefined;
        const steps = paths.length ? (await text(repo,["log","--reverse","--topo-order","--full-history","--no-merges","--format=%H",...range,"--",...paths])).split("\n").filter(Boolean) : [];
        if (steps.length > mostStates) return undefined;
        for (const step of steps) {
            const next = await merged(repo,[...(base ? ["--merge-base=" + base] : []),onto,step],async (tree,conflicts,env) => ({found:await look(repo,place,now,tree,conflicts,rewritten,env)}));
            if (!next || next.found === "unknown") return undefined;
            if (next.found === "conflict") break;
            if (next.found) all.push(next.found);
        }
        return all;
    } catch { return undefined; }
}
