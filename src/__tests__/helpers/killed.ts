import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export interface Operation {
    /** The file with the operation. Give `new URL("../../src/…/x.ts", import.meta.url)`. */
    module: URL | string;
    /** The name of an exported function. What it takes and returns must survive JSON. */
    operation: string;
    args?: unknown[];
    cwd?: string;
    env?: NodeJS.ProcessEnv;
}
export interface Ended {
    /** False if the operation needed fewer steps than that. */
    killed: boolean;
    /** Every change of the disk and every program that ended, up to the end. */
    steps: string[];
    value?: unknown;
    error?: Error & { code?: string };
}
const child = fileURLToPath(new URL("./killed-child.mjs", import.meta.url));
const tsx = import.meta.resolve("tsx");

/** Runs the operation in a process of its own, and ends that process hard, without any clean-up, right after its step number `after`.
 *  0 lets it finish. With `matches` only such steps count, for a kill at one known place. Large single steps count twice: "(half)" ends in the middle of a write, or of the copy or removal of a folder.
 *
 *  Not seen: programs in the middle of their work, databases, streams and calls of `fs` with a callback. */
export async function killedAfter(after: number, {module,operation,args = [],cwd,env}: Operation, matches?: RegExp): Promise<Ended> {
    const folder = mkdtempSync(join(tmpdir(),"ccc-killed-"));
    try {
        writeFileSync(join(folder,"order.json"),JSON.stringify({module:String(module),operation,args,after,matches:matches?.source}));
        const run = spawn(process.execPath,["--import",tsx,child,folder],{cwd,env:{...process.env,...env},stdio:["ignore","pipe","pipe"],windowsHide:true});
        let output = "";
        for (const stream of [run.stdout,run.stderr]) stream.on("data",data => output += data);
        await new Promise((done,failed) => { run.once("error",failed); run.once("exit",done); });
        const read = (name: string) => existsSync(join(folder,name)) ? readFileSync(join(folder,name),"utf8") : "";
        const steps = read("steps").split("\n").filter(Boolean).map(line => JSON.parse(line) as string), answer = read("answer.json");
        if (after && (matches ? steps.filter(step => matches.test(step)) : steps).length >= after) return {killed:true,steps};
        if (!answer) throw new Error("The operation " + operation + " ended without an answer.\n" + output);
        const {value,error} = JSON.parse(answer) as {value?: unknown; error?: {message: string}};
        return {killed:false,steps,value,...error && {error:Object.assign(new Error(error.message),error)}};
    } finally { rmSync(folder,{recursive:true,force:true}); }
}

/** Ends the operation after its first step, in a fresh place after its second, and so on until it finishes.
 *  `prepare` makes the place, `check` looks at what is left there and throws if a promise is broken. */
export async function killedAtEveryStep<T>(prepare: () => T | Promise<T>, operation: (place: T) => Operation, check: (place: T, ended: Ended) => unknown, most = 500) {
    for (let after = 1; after <= most; after++) {
        const place = await prepare(), ended = await killedAfter(after,operation(place));
        try { await check(place,ended); }
        catch (error) {
            const where = ended.killed ? "Killed after step " + after : "Not killed";
            throw new Error((error as Error).message + "\n" + where + ":\n  " + ended.steps.join("\n  "),{cause:error});
        }
        if (!ended.killed) return after - 1;
    }
    throw new Error("The operation has more than " + most + " steps.");
}
