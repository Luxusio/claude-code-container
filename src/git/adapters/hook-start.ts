import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { slashes } from "./files.js";
import { quoted, type Hook, type HookName, type Hooks } from "./hooks.js";

/** Git does what it was asked to do in any case, and only then starts these. */
const after: HookName[] = ["post-applypatch","post-commit","post-checkout","post-merge","post-rewrite","post-index-change","post-receive","post-update"];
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
/**
 * What starts an allowed hook, always at its real place and among the real files. The text of a shell script comes from CCC, with the
 * path of the hook. Another program is the real file, and so is everything next to a hook: these are compared right before.
 * Answers for each hook a line that begins with `start`, which is "exec " or nothing.
 */
export function hookStarter({own,others}: Hooks, content: (path: string) => Buffer, place: string) {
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
    const listOf = (name: string, paths: string[]) => {
        const at = join(place,name);
        writeFileSync(at,paths.map(path => slashes(path) + "\n").join(""),{mode:0o600});
        return `$(git hash-object --no-filters --stdin-paths < ${quoted(slashes(at))} 2>/dev/null)`;
    };
    return (hook: Hook) => {
        const shell = shellFor(content(hook.path)), compared = [...(shell ? [] : [hook]),...others].map(({path}) => path), path = quoted(slashes(hook.path));
        const line = (start: string) => shell ? `${start}${shell} -c "$(cat ${quoted(slashes(copy(hook.path)))})" ${path} "$@"` : `${start}${path} "$@"`;
        copy(hook.path);
        if (!compared.length) return line;
        const allowed = listOf(hook.name + ".allowed",compared.map(copy)), now = listOf(hook.name + ".now",compared), isAfter = after.includes(hook.name);
        const changed = isAfter ? `echo ${hook.name} >> ${quoted(slashes(join(place,"skipped")))}`
            : `echo ${quoted(`CCC: 그 사이 훅이나 훅 옆의 파일이 바뀌어서 ${hook.name} 훅을 실행하지 않고 멈췄습니다. 다시 실행하면 바뀐 내용을 확인할 수 있습니다.`)} >&2; (exit 1)`;
        return (start: string) => `ccc_was=${allowed}; ccc_now=${now}\nif [ -n "$ccc_was" ] && [ "$ccc_was" = "$ccc_now" ]; then unset ccc_was ccc_now; ${line(start)}; else ${changed}; fi`;
    };
}
/** For a program that Git starts by this path. The mask of this process may have taken the right to run it. */
export function program(at: string, content: string) {
    writeFileSync(at,content,{mode:0o700});
    chmodSync(at,0o700);
}
