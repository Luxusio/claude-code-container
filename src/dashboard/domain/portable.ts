import { isObject } from "./document.js";

const secretName = /(^|[_-])(pass(word|wd|phrase)?|secret|token|api[_-]?key|private[_-]?key|access[_-]?key|credentials?|authorization|cookie|bearer|env)$/i;
const secretValue = [/\b(gh[pousr]_|github_pat_|glpat-|xox[abeprs]-|sk-|AKIA|ATATT)[\w-]{8,}/,/-----BEGIN [A-Z ]*PRIVATE KEY-----/,/\beyJ[\w-]{10,}\.[\w-]{10,}\./,
    /\bBearer\s+[\w.~+/-]{16,}/i,/:\/\/[^\s/@:]*:[^\s/@]+@/];
const localPath = /(^|[\s"'=(:,])(~[/\\]|\/(?:Users|home|root|var|private|tmp|etc|opt|mnt|Volumes|project|usr)(?:\/|$)|[A-Za-z]:[\\/]|\\\\[\w.-]+\\|file:\/\/)/;
const words = (key: string) => key.replace(/([a-z0-9])([A-Z])/g,"$1_$2");

/** Leaves out what must not travel in a file: tokens, environment values and folders of this computer.
 *  Every omission is listed, so the user knows what to enter again. */
export function withoutPrivate<T>(value: T, path = ""): {value: T; omitted: string[]} {
    const omitted: string[] = [];
    const visit = (item: unknown, at: string): unknown => {
        if (typeof item === "string") return secretValue.some(p => p.test(item)) || localPath.test(item) || /^\/[^/\s]+\//.test(item) ? undefined : item;
        if (Array.isArray(item)) return item.flatMap((entry,i) => {
            const next = visit(entry,at + "[" + i + "]");
            if (next === undefined) omitted.push(at + "[" + i + "]");
            return next === undefined ? [] : [next];
        });
        if (!isObject(item)) return item;
        return Object.fromEntries(Object.entries(item).flatMap(([key,entry]) => {
            const here = at ? at + "." + key : key;
            const next = secretName.test(words(key)) || key === "environment" && isObject(entry) ? undefined : visit(entry,here);
            if (next === undefined && entry !== undefined) omitted.push(here);
            return next === undefined ? [] : [[key,next]];
        }));
    };
    return {value:visit(value,path) as T,omitted};
}
