import { randomInt } from "node:crypto";
import { normalize, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { answerOf, CccError, statusOf, type FailureAnswer } from "../domain/index.js";

/** Folder of the compiled or the original sources of CCC. */
const source = fileURLToPath(new URL("../../",import.meta.url));
const disk = new Set(["ENOSPC","EDQUOT","EROFS","EIO"]);
const systemCode = (error: unknown) => {
    const {code} = (error ?? {}) as {code?: unknown};
    return typeof code === "string" && /^(?:E[A-Z0-9]{2,20}|ERR_[A-Z0-9_]{2,60})$/.test(code) ? code : undefined;
};

/** "    at async Class.name [as other] (address:line:column)" */
const frame = /^\s+at (?:(?:async )?([\w$.<>#]{1,80})(?: \[as [\w$]+\])? \()?(?:async )?(.+?)(:\d+:\d+)\)?$/;

/** Places inside CCC, relative to its own folder. The first lines of a stack repeat the message, which can hold a secret, so
 *  only the last unbroken block of places counts, and of each one only what the engine wrote about code of CCC. */
export function placesOf(error: unknown): string[] {
    if (!(error instanceof Error) || typeof error.stack !== "string") return [];
    const at = error.message ? error.stack.indexOf(error.message) : -1;
    const lines = (at < 0 ? error.stack : error.stack.slice(at + error.message.length)).split("\n");
    const start = lines.map(line => /^\s+at /.test(line)).lastIndexOf(false) + 1;
    return lines.slice(start).flatMap(line => {
        const [,name = "",address = "",position = ""] = frame.exec(line) ?? [];
        let path = address;
        try { path = address.startsWith("file:") ? fileURLToPath(address) : normalize(address); } catch { return []; }
        if (!path.startsWith(source)) return [];
        return [(name ? name + " " : "") + relative(source,path).split(sep).join("/") + position];
    }).slice(0,12);
}
/** The class of an exception and where it arose, down to its first cause. Never its message. */
function described(error: unknown): string {
    const parts: string[] = [];
    for (let current = error, depth = 0; current !== undefined && depth < 4; depth++) {
        const name = current instanceof Error ? current.constructor.name : typeof current;
        const code = current instanceof CccError ? current.code : systemCode(current);
        const {incident} = (current ?? {}) as {incident?: unknown};
        const elsewhere = typeof incident === "string" && /^[\d-]{1,20}$/.test(incident) ? "incident " + incident + " in the output of the terminal owner" : "";
        const what = [/^[$A-Za-z]{1,60}$/.test(name) ? name : "Error",code,elsewhere].filter(Boolean).join(" ");
        parts.push([what,...placesOf(current)].join("\n    "));
        current = current instanceof Error ? current.cause : undefined;
    }
    return parts.join("\n  caused by ");
}
/** A file or folder that the user may not change. Programs and connections that are refused have no path of a file. */
const closed = (error: unknown) => {
    const {code,path,syscall} = (error ?? {}) as NodeJS.ErrnoException;
    return (code === "EACCES" || code === "EPERM") && typeof path === "string" && !syscall?.startsWith("spawn");
};
/** Known causes that reach this place as exceptions of Node.js or of the shared lock. */
export function foreseen(error: unknown): CccError | undefined {
    if (error instanceof CccError) return error;
    const {code,remedy} = (error ?? {}) as {code?: unknown; remedy?: unknown};
    if (disk.has(String(code)) || closed(error))
        return new CccError("disk","CCC could not write to the disk. Check the free space and the permissions.",{cause:error});
    if (code === "shared-mutation-lock-timeout") return new CccError("busy",typeof remedy === "string" ? remedy : "Another CCC process still changes this. Try again in a moment.",{cause:error});
}
export interface Attempt {
    /** Name of the request. Only names that CCC knows, because it is written to the log. */
    action: string;
    /** The request changes something and had begun. */
    changes?: boolean;
    /** Which fields of the request the server could not read. Names of the schema only. */
    fields?: string[];
}
export interface IncidentPorts { now(): Date; number(): string; log(line: string): void }
const native: IncidentPorts = {
    now:() => new Date(),
    number:() => String(randomInt(1e8)).padStart(8,"0").replace(/(?=.{4}$)/,"-"),
    log:line => console.error(line),
};

/** Writes down a failure of work that no request waits for. `work` is a text of CCC. The message of the error can hold foreign text. */
export function noted(work: string, error: unknown, ports: IncidentPorts = native) {
    ports.log(ports.now().toISOString() + " " + work + ": " + described(error));
}

/** One fault must not end a process that holds the shells or the pages of the user. */
export function outliveFaults() {
    process.on("uncaughtException",error => noted("Unexpected",error));
    process.on("unhandledRejection",error => noted("Unexpected",error));
    // On a full disk no line gets into the log file. Nobody else hears of that, or each line about it would be the next one that fails, without end.
    process.stderr.on("error",() => { /* The next line may have room again. */ });
}

/** Ctrl+C reaches every program of that terminal, so also a helper that works for the server. Windows tells it by a number. */
const interrupted = (error: unknown) => {
    const {signal,code} = (error ?? {}) as {signal?: unknown; code?: unknown};
    return signal === "SIGINT" || code === 0xC000013A;
};
/** Writes down failures of background work. `closing`: the program ends, so whatever is refused for that reason is no failure and
 *  would only fill the terminal of the user with places in the code. */
export const reporter = (closing: () => boolean, ports: IncidentPorts = native) => (error: unknown) => {
    if (closing() && ((error as {code?: unknown} | undefined)?.code === "closing" || interrupted(error))) return;
    noted("Background work",error,ports);
};

/** The answer to a request that failed. The only place that writes failures of requests to the output of the server:
 *  one line for `outside` and `unsure`, everything that helps to find it for a defect. No parameters, no message, no foreign paths. */
export function failed(error: unknown, {action,changes = false,fields = []}: Attempt, ports: IncidentPorts = native): {status: number; body: FailureAnswer} {
    const known = foreseen(error);
    const body = known ? answerOf(known) : {code:"internal",kind:"defect" as const,message:"CCC failed because of an internal error."};
    const head = ports.now().toISOString() + " " + action + " " + body.code;
    if (body.kind === "outside" || body.kind === "unsure") ports.log(head + (known?.cause === undefined ? "" : " " + (systemCode(known.cause) ?? "")));
    if (body.kind !== "defect") return {status:statusOf(body.kind),body};
    const incident = ports.number();
    ports.log("Incident " + incident + " " + [head,...fields].join(" ") + "\n  " + described(error));
    return {status:statusOf("defect"),body:{...body,incident,...(changes ? {uncertain:true as const} : {})}};
}
