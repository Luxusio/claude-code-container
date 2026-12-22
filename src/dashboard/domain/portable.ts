import { isObject } from "./document.js";

const secretWords = new Set(["pass","pwd","pw","authorization","cookie","cookies","bearer","env","envs","dotenv"]);
/** Also at the end of a name without capitals, such as `dbpassword`. */
const secretEnd = /(password|passwd|passphrase|secret|credential)s?$|token$/;
/** What a key belongs to if it opens something. An issue key or a sort key does not. */
const keyOwners = new Set(["api","private","access","secret","signing","sign","encryption","crypto","ssh","gpg","deploy","master","auth","client","license","session","shared","webhook","service","account","storage","hmac","jwt","ssl","tls"]);
const ownedKey = new RegExp("(" + [...keyOwners].join("|") + ")keys?$");
const secretValue = [/\b(gh[pousr]_|github_pat_|glpat-|xox[abeprs]-|sk-|AKIA|ATATT)[\w-]{8,}/,/-----BEGIN [A-Z ]*PRIVATE KEY-----/,/\beyJ[\w-]{10,}\.[\w-]{10,}\./,
    /\bBearer\s+[\w.~+/-]{16,}/i,/:\/\/(?!git@)[^\s/?#@]+@/,
    // Whoever knows the address of a webhook may use it.
    /\b(hooks\.slack\.com|hooks\.zapier\.com|webhook\.office\.com|logic\.azure\.com|hook\.[\w.-]{0,20}make\.com|maker\.ifttt\.com)[:/]./i,/\/(web)?hooks?\/(?=[^\s"']{0,200}\d)[^\s"']{16,}/i,/\bapi\.telegram\.org\/bot\d/i];
/** `Basic` followed by an encoded name and password. In a title the word is followed by something else. */
const basic = (text: string) => [...text.matchAll(/\bBasic\s+([\w+/]{4,}={0,2})/gi)].some(([,code]) => { try { return /^[^:\x00-\x1f]*:[^\x00-\x1f]*$/.test(atob(code)); } catch { return false; } });
const localPath = /(^|[\s"'=(:,])(~[/\\]|\/(?:Users|home|root|var|private|tmp|etc|opt|mnt|Volumes|project|usr)(?:\/|$)|[A-Za-z]:[\\/]|\\\\[\w.-]+\\|file:\/\/)/;
/** `signingKey`, `SIGNING_KEY` and `my.signing-key` are the same name. */
const words = (key: string) => key.replace(/([a-z0-9])([A-Z])/g,"$1_$2").replace(/([A-Z])([A-Z][a-z])/g,"$1_$2").toLowerCase().split(/[^a-z]+/).filter(Boolean);
function secretName(key: string, value?: unknown) {
    const parts = words(key);
    return parts.some((w,i) => secretWords.has(w) || secretEnd.test(w) || ownedKey.test(w) || (w === "key" || w === "keys") && i > 0 && keyOwners.has(parts[i - 1])
        // A number of tokens is a limit. `environment: "docker"` says where something runs.
        || w.endsWith("tokens") && typeof value !== "number" || w === "environment" && (typeof value === "object" || parts.length > 1 && parts[i + 1]?.startsWith("var")));
}
/** `NAME=value` as in a list of variables, a command or an address. */
const assigned = (text: string) => [...text.matchAll(/(?<![\w.-])([A-Za-z_][\w.-]*)=(?=[^\s=])/g)].some(([,name]) => secretName(name));

/** A known form of a token, a login in an address, or a variable whose name says that it is secret. */
export const looksSecret = (text: string) => secretValue.some(p => p.test(text)) || basic(text) || assigned(text);

/** Leaves out what must not travel in a file: tokens, environment values and folders of this computer.
 *  Every omission is listed, so the user knows what to enter again. */
export function withoutPrivate<T>(value: T, path = ""): {value: T; omitted: string[]} {
    const omitted: string[] = [];
    const visit = (item: unknown, at: string): unknown => {
        if (typeof item === "string") return looksSecret(item) || localPath.test(item) || /^\/[^/\s]+\//.test(item) ? undefined : item;
        if (Array.isArray(item)) return item.flatMap((entry,i) => {
            const next = visit(entry,at + "[" + i + "]");
            if (next === undefined) omitted.push(at + "[" + i + "]");
            return next === undefined ? [] : [next];
        });
        if (!isObject(item)) return item;
        // One variable written as {name, value} or {key, value}.
        const named = [item.name,item.key].some(name => typeof name === "string" && secretName(name));
        return Object.fromEntries(Object.entries(item).flatMap(([key,entry]) => {
            const here = at ? at + "." + key : key;
            const next = secretName(key,entry) || named && key === "value" ? undefined : visit(entry,here);
            if (next === undefined && entry !== undefined) omitted.push(here);
            return next === undefined ? [] : [[key,next]];
        }));
    };
    return {value:visit(value,path) as T,omitted};
}
