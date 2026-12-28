import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { slashes } from "./files.js";
import { insideGit, quoted, samples, type Hook, type HookName, type Hooks } from "./hooks.js";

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
/** What `filesIn` (hooks.ts) leaves out, for `find`. */
const leftOut = (top: boolean) => `${top ? "-path ./.git -prune -o " : ""}-path '*/.git/*' ${[...insideGit,"hooks/*"].map(name => `! -path '*/.git/${name}' `).join("")}-prune -o ! -type d `
    + samples.map(name => `! -path ./${name} ! -path '*/.git/hooks/${name}' `).join("") + "-print";
/**
 * What starts an allowed hook, always at its real place and among the real files. The text of a shell script comes from CCC, with the
 * path of the hook. Another program is the real file, and so is everything next to a hook: these are compared right before, and nothing
 * may be new there.
 * Answers for each hook a line that begins with `start`, which is "exec " or nothing.
 */
export function hookStarter({own,folder,others,ways,top}: Hooks, content: (path: string) => Buffer, place: string) {
    if (own) return ({path}: Hook) => (start: string) => `${start}${quoted(slashes(path))} "$@"`;
    const held = join(place,"held"), copies = new Map<string,string>();
    mkdirSync(held,{mode:0o700});
    const copy = (path: string) => {
        const last = copies.get(path);
        if (last) return last;
        const at = join(held,copies.size + "-" + basename(path).replace(/[^\w.-]/g,"_"));
        writeFileSync(at,content(path),{mode:0o600});
        copies.set(path,at);
        return at;
    };
    const lines = (name: string, all: string[]) => {
        const at = join(place,name);
        writeFileSync(at,all.map(line => slashes(line) + "\n").join(""),{mode:0o600});
        return quoted(slashes(at));
    };
    const hashes = (name: string, paths: string[]) => `$(git hash-object --no-filters --stdin-paths < ${lines(name,paths)} 2>/dev/null)`;
    // Like `filesIn` and `readFiles` (hooks.ts).
    const known = lines("known",ways.map(way => way.startsWith("../") ? way : "./" + way)), listed = leftOut(top === true);
    const found = `$(cd ${quoted(slashes(folder!))} && find -L . ${listed} 2>/dev/null${ways.some(way => way.startsWith("../")) ? "; find -L .. -maxdepth 1 ! -type d -print 2>/dev/null" : ""})`;
    return (hook: Hook) => {
        const shell = shellFor(content(hook.path)), compared = [...(shell ? [] : [hook]),...others].map(({path}) => path), path = quoted(slashes(hook.path));
        const held = copy(hook.path), line = (start: string) => shell ? `${start}${shell} -c "$(cat ${quoted(slashes(held))})" ${path} "$@"` : `${start}${path} "$@"`;
        const isAfter = after.includes(hook.name), changed = isAfter ? `echo ${hook.name} >> ${quoted(slashes(join(place,"skipped")))}`
            : `echo ${quoted(`CCC: 그 사이 훅이나 훅 옆의 파일이 바뀌어서 ${hook.name} 훅을 실행하지 않고 멈췄습니다. 다시 실행하면 바뀐 내용을 확인할 수 있습니다.`)} >&2; (exit 1)`;
        const same = compared.length ? `ccc_was=${hashes(hook.name + ".allowed",compared.map(copy))}; ccc_now=${hashes(hook.name + ".now",compared)}` : "ccc_was=1; ccc_now=1";
        // The hook itself is always there. Without it nothing was listed.
        return (start: string) => [`ccc_found=${found}; case $ccc_found in *${quoted("./" + basename(hook.path))}*) ;; *) ccc_found=;; esac`,
            `ccc_new=$(printf '%s\\n' "$ccc_found" | LC_ALL=C grep -cvxF -f ${known}); ${same}`,
            `if [ "$ccc_new" = 0 ] && [ -n "$ccc_was" ] && [ "$ccc_was" = "$ccc_now" ]; then unset ccc_found ccc_new ccc_was ccc_now; ${line(start)}; else ${changed}; fi`].join("\n");
    };
}
/** For a program that Git starts by this path. The mask of this process may have taken the right to run it. */
export function program(at: string, content: string) {
    writeFileSync(at,content,{mode:0o700});
    chmodSync(at,0o700);
}
