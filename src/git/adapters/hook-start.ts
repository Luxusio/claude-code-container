import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { slashes } from "./files.js";
import { quoted, startsIn, type HookName, type Hooks } from "./hooks.js";

/** Git has changed something before it starts these, and only a hook with this content could say that it has to be taken back. */
const after: HookName[] = ["reference-transaction","post-applypatch","post-commit","post-checkout","post-merge","post-rewrite","post-index-change","post-receive","post-update"];
/** Windows takes no longer command. */
const longest = 30000;
/** The shell with its options for a script that behaves the same as text for `-c`. Any other program needs a file, and finds itself by its path. */
function shellFor(content: Buffer): string | undefined {
    const text = content.toString("utf8"), [first] = text.split("\n",1);
    if (content.length > longest || text.includes("\0") || text.includes("BASH_SOURCE")) return undefined;
    // Git starts a text without this line with its shell.
    if (!first.startsWith("#!")) return "sh";
    return /^#![ \t]*(\/usr\/bin\/env[ \t]+(?:sh|bash|dash)|\/\S*\/(?:sh|bash|dash)(?:[ \t]+-[eufvx]+)?)[ \t]*$/.exec(first)?.[1];
}
/** Like `walk` (hooks.ts). */
const everyFile = "-name .git -print -prune -o ! -type d -print 2>/dev/null";
/**
 * What starts an allowed hook, always at its real place and among the real files. The text of a shell script comes from CCC, with the
 * path of the hook. Another program is the real file, and so is everything next to a hook: these are compared right before, and nothing
 * may be new there. Where the change itself writes other ones (`later`), these may be there instead, but only all of them together.
 * Answers for each hook a line that begins with `start`, which is "exec " or nothing.
 */
export function hookStarter(hooks: Hooks, content: (path: string) => Buffer, place: string) {
    const {own,list,later = []} = hooks;
    if (own) return (name: HookName) => (start: string) => `${start}${quoted(slashes(list.find(hook => hook.name === name)!.path))} "$@"`;
    const held = join(place,"held"), copies = new Map<Buffer,string>();
    mkdirSync(held,{mode:0o700});
    const copy = (path: string, content: Buffer) => {
        const last = copies.get(content);
        if (last) return last;
        const at = join(held,copies.size + "-" + basename(path).replace(/[^\w.-]/g,"_"));
        writeFileSync(at,content,{mode:0o600});
        copies.set(content,at);
        return at;
    };
    const lines = (name: string, all: string[]) => {
        const at = join(place,name);
        writeFileSync(at,all.map(line => slashes(line) + "\n").join(""),{mode:0o600});
        return quoted(slashes(at));
    };
    const hashes = (name: string, paths: string[]) => `$(git hash-object --no-filters --stdin-paths < ${lines(name,paths)} 2>/dev/null)`;
    /** Lines that set `ccc_same` if everything is as in these, and the one that then starts the hook. */
    const state = ({folder,list,others,repositories,ways,top}: Hooks, content: (path: string) => Buffer, id: string) => {
        const known = lines("known" + id,ways), from = repositories.flatMap(place => startsIn.map(name => quoted(slashes(join(place,name)))));
        const found = `$(cd ${quoted(slashes(folder!))} && find -L . ${top ? "-path ./.git -prune -o " : ""}${everyFile}${from.length ? `; find -L ${from.join(" ")} ${everyFile}` : ""}`
            + `${ways.some(way => way.startsWith("../")) ? "; find -L .. -maxdepth 1 ! -type d -print 2>/dev/null" : ""})`;
        return (name: HookName) => {
            const hook = list.find(hook => hook.name === name), shell = hook && shellFor(content(hook.path));
            // Which text runs depends on what the change has written.
            const compared = [...(hook && (!shell || later.length) ? [hook] : []),...others].map(({path}) => path), path = quoted(slashes((hook ?? {path:join(folder!,name)}).path));
            const line = (start: string) => !hook ? ":" : shell ? `${start}${shell} -c "$(cat ${quoted(slashes(copy(hook.path,content(hook.path))))})" ${path} "$@"` : `${start}${path} "$@"`;
            const same = compared.length ? `ccc_was=${hashes(name + ".allowed" + id,compared.map(path => copy(path,content(path))))}; ccc_now=${hashes(name + ".now" + id,compared)}` : "ccc_was=1; ccc_now=1";
            return {line,check:[
                // A hook itself is always there. Without it nothing was listed. One that the change brings or removes may be missing with its folder.
                `ccc_found=${found}; ` + (hook ? `case $ccc_found in *${quoted("./" + basename(hook.path))}*) ;; *) ccc_found=;; esac` : `[ ! -e ${path} ] || ccc_found=there`),
                `ccc_new=$(printf '%s\\n' "$ccc_found" | LC_ALL=C grep -cvxF ${hook ? "" : "-e '' "}-f ${known}); ${same}`,
                `ccc_same=; if [ "$ccc_new" = 0 ] && [ -n "$ccc_was" ] && [ "$ccc_was" = "$ccc_now" ]; then ccc_same=1; fi`].join("\n")};
        };
    };
    const states = [state(hooks,content,""),...later.map((next,n) => state(next.hooks,path => next.contents.get(path) ?? content(path),"." + (n + 1)))];
    return (name: HookName) => {
        const changed = after.includes(name) ? `echo ${name} >> ${quoted(slashes(join(place,"skipped")))}`
            : `echo ${quoted(`CCC: 그 사이 훅이나 훅 옆의 파일이 바뀌어서 ${name} 훅을 실행하지 않고 멈췄습니다. 다시 실행하면 바뀐 내용을 확인할 수 있습니다.`)} >&2; (exit 1)`;
        const all = states.map(state => state(name));
        return (start: string) => all.reduceRight((otherwise,{check,line}) =>
            `${check}\nif [ -n "$ccc_same" ]; then unset ccc_found ccc_new ccc_was ccc_now ccc_same; ${line(start)}; else\n${otherwise}\nfi`,changed);
    };
}
/** For a program that Git starts by this path. The mask of this process may have taken the right to run it. */
export function program(at: string, content: string) {
    writeFileSync(at,content,{mode:0o700});
    chmodSync(at,0o700);
}
