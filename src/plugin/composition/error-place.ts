import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";

/** What went wrong below, for example the refused address behind "fetch failed". */
function causeOf(error: unknown): string {
    const {cause} = (error ?? {}) as {cause?: unknown};
    if (!cause || typeof cause !== "object") return cause === undefined ? "" : String(cause);
    const {message,code,errors} = cause as {message?: unknown; code?: unknown; errors?: unknown[]};
    // Several addresses were tried: each has an error of its own, and the common one says nothing.
    const first = Array.isArray(errors) ? (errors[0] as {message?: unknown} | undefined)?.message : undefined;
    return String(message || first || code || "");
}
export function describeError(error: unknown): {code?: string; message: string} {
    const {code,message} = (error ?? {}) as {code?: unknown; message?: unknown};
    const known = typeof code === "string" && code ? code.slice(0,60) : undefined, text = String(message ?? error);
    // An error with a code of its own was written for the user.
    const cause = known ? "" : causeOf(error);
    return {...(known ? {code:known} : {}),message:(text + (cause && !text.includes(cause) ? " (" + cause + ")" : "")).slice(0,2000)};
}

/** Says where in the plugin an error comes from, as `<file>:<line>`. */
export function errorPlace(directory: string, main: string) {
    const root = realpathSync(directory);
    const starts = [pathToFileURL(root).href + "/",pathToFileURL(directory).href + "/",root + sep,directory + sep];
    function frame(stack: string): string | undefined {
        for (const line of stack.split("\n")) for (const start of starts) {
            const at = line.indexOf(start), found = at < 0 ? null : /^(.+?):(\d+)(:\d+)?\)?$/.exec(line.slice(at + start.length));
            if (found) return (start.startsWith("file:") ? decodeURI(found[1]) : found[1]) + ":" + found[2];
        }
        return undefined;
    }
    /** The engine does not say where a syntax error is. Checking the files that `main` leads to does, without running them. */
    function syntax(message: string): string | undefined {
        const files = [join(root,main)], end = Date.now() + 5000;
        for (let i = 0; i < files.length && i < 100 && Date.now() < end; i++) {
            const file = files[i], {stderr} = spawnSync(process.execPath,["--check",file],{encoding:"utf8",timeout:3000,windowsHide:true});
            const line = stderr?.includes("SyntaxError: " + message) ? /:(\d+)\r?\n/.exec(stderr)?.[1] : undefined;
            if (line) return relative(root,file).split(sep).join("/") + ":" + line;
            for (const [,name] of readFileSync(file,"utf8").matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"'\n]+\.m?js)["']/g)) {
                const next = join(dirname(file),name);
                if (next.startsWith(root + sep) && existsSync(next) && !files.includes(next)) files.push(next);
            }
        }
        return undefined;
    }
    return (error: unknown): string | undefined => {
        const {stack,message} = (error ?? {}) as {stack?: unknown; message?: unknown};
        const place = typeof stack === "string" ? frame(stack) : undefined;
        return place ?? (error instanceof SyntaxError ? syntax(String(message)) : undefined);
    };
}
