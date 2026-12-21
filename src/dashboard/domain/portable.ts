import { isObject } from "./document.js";

const secretWords = new Set(["pass","password","passwords","passwd","passphrase","pwd","pw","secret","secrets","token","credential","credentials","authorization","cookie","cookies","bearer","env","envs","dotenv","apikey","privatekey"]);
/** What a key belongs to if it opens something. An issue key or a sort key does not. */
const keyOwners = new Set(["api","private","access","secret","signing","sign","encryption","crypto","ssh","gpg","deploy","master","auth","client","license","session","shared","webhook","service","account","storage","hmac","jwt","ssl","tls"]);
const secretValue = [/\b(gh[pousr]_|github_pat_|glpat-|xox[abeprs]-|sk-|AKIA|ATATT)[\w-]{8,}/,/-----BEGIN [A-Z ]*PRIVATE KEY-----/,/\beyJ[\w-]{10,}\.[\w-]{10,}\./,
    /\bBearer\s+[\w.~+/-]{16,}/i,/:\/\/(?!git@)[^\s/?#@]+@/];
const localPath = /(^|[\s"'=(:,])(~[/\\]|\/(?:Users|home|root|var|private|tmp|etc|opt|mnt|Volumes|project|usr)(?:\/|$)|[A-Za-z]:[\\/]|\\\\[\w.-]+\\|file:\/\/)/;
/** `signingKey`, `SIGNING_KEY` and `my.signing-key` are the same name. */
const words = (key: string) => key.replace(/([a-z0-9])([A-Z])/g,"$1_$2").replace(/([A-Z])([A-Z][a-z])/g,"$1_$2").toLowerCase().split(/[^a-z]+/).filter(Boolean);
function secretName(key: string, value?: unknown) {
    const parts = words(key);
    return parts.some((w,i) => secretWords.has(w) || (w === "key" || w === "keys") && i > 0 && keyOwners.has(parts[i - 1])
        // A number of tokens is a limit. `environment: "docker"` says where something runs.
        || w === "tokens" && typeof value !== "number" || w === "environment" && (typeof value === "object" || parts.length > 1 && parts[i + 1]?.startsWith("var")));
}
/** `NAME=value` as in a list of variables, a command or an address. */
const assigned = (text: string) => [...text.matchAll(/(?<![\w.-])([A-Za-z_][\w.-]*)=(?=[^\s=])/g)].some(([,name]) => secretName(name));

/** Leaves out what must not travel in a file: tokens, environment values and folders of this computer.
 *  Every omission is listed, so the user knows what to enter again. */
export function withoutPrivate<T>(value: T, path = ""): {value: T; omitted: string[]} {
    const omitted: string[] = [];
    const visit = (item: unknown, at: string): unknown => {
        if (typeof item === "string") return secretValue.some(p => p.test(item)) || assigned(item) || localPath.test(item) || /^\/[^/\s]+\//.test(item) ? undefined : item;
        if (Array.isArray(item)) return item.flatMap((entry,i) => {
            const next = visit(entry,at + "[" + i + "]");
            if (next === undefined) omitted.push(at + "[" + i + "]");
            return next === undefined ? [] : [next];
        });
        if (!isObject(item)) return item;
        // One variable written as {name, value}.
        const named = typeof item.name === "string" && secretName(item.name);
        return Object.fromEntries(Object.entries(item).flatMap(([key,entry]) => {
            const here = at ? at + "." + key : key;
            const next = secretName(key,entry) || named && key === "value" ? undefined : visit(entry,here);
            if (next === undefined && entry !== undefined) omitted.push(here);
            return next === undefined ? [] : [[key,next]];
        }));
    };
    return {value:visit(value,path) as T,omitted};
}
