// Runs one operation for helpers/killed.ts and ends this process hard after a given step. A step is a change of the disk or a program that ended.
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [,, folder] = process.argv;
const { module, operation, args, after, matches } = JSON.parse(fs.readFileSync(join(folder, "order.json"), "utf8"));
const { appendFileSync, writeFileSync, readdirSync, rmSync, cpSync, lstatSync } = fs;
let active = false, inside = false, count = 0;

/** What the loader of TypeScript stores is no step of the operation. */
const cache = /[\\/]tsx-[^\\/]*[\\/]/;
const shown = value => typeof value === "string" || value instanceof URL ? String(value) : typeof value === "number" ? "#" + value : Buffer.isBuffer(value) ? value.toString() : "";

function step(name, detail, before) {
    // Functions of `fs` call each other.
    const outer = inside;
    inside = true;
    const shownStep = name + " " + detail;
    appendFileSync(join(folder, "steps"), JSON.stringify(shownStep) + "\n");
    inside = outer;
    if (matches !== undefined && !new RegExp(matches).test(shownStep)) return;
    if (++count !== after) return;
    before?.();
    process.kill(process.pid, "SIGKILL");
    // Windows ends the process a moment later.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
}
/** One native call that changes many things can be cut short in the middle. */
function half(name, args) {
    const [from, to] = args;
    try {
        if (/^(rm|cp)(Sync)?$/.test(name) && args.at(-1)?.recursive && lstatSync(from).isDirectory()) {
            const [first, second] = readdirSync(from);
            if (second === undefined) return undefined;
            return () => {
                if (name.startsWith("rm")) return rmSync(join(from, first), { recursive: true, force: true });
                fs.mkdirSync(to, { recursive: true });
                cpSync(join(from, first), join(to, first), { ...args[2], recursive: true });
            };
        }
        if (/^writeFile(Sync)?$/.test(name) && typeof from !== "number" && (typeof to === "string" || Buffer.isBuffer(to)) && to.length > 1) {
            return () => writeFileSync(from, to.slice(0, to.length >> 1), args[2]);
        }
    } catch { /* The real call reports it. */ }
    return undefined;
}

const changing = /^(appendFile|chmod|chown|copyFile|cp|ftruncate|lchmod|lchown|link|mkdir|mkdtemp|rename|rm|rmdir|symlink|truncate|unlink|utimes|write|writeFile|writev)$/;
const opensToWrite = flags => typeof flags === "number" ? (flags & (fs.constants.O_CREAT | fs.constants.O_TRUNC)) !== 0 : /[wa+]/.test(flags ?? "r");

function watch(target, name, promised) {
    const original = target[name], plain = name.replace(/Sync$/, "");
    if (typeof original !== "function") return;
    target[name] = function(...args) {
        const counted = active && !inside && !cache.test(args.map(shown).join(" ")) && (plain !== "open" || opensToWrite(args[1]));
        if (!counted) return Reflect.apply(original, this, args);
        const detail = /^(rename|copyFile|cp|link|symlink)$/.test(plain) ? shown(args[0]) + " -> " + shown(args[1]) : shown(args[0]);
        const cut = half(name, args);
        inside = true;
        try {
            if (cut) step(name + " (half)", detail, cut);
            const result = Reflect.apply(original, this, args);
            if (promised) return result.then(value => { step(name, detail); return value; });
            step(name, detail);
            return result;
        } finally { inside = false; }
    };
    Object.defineProperties(target[name], Object.fromEntries(Object.entries(Object.getOwnPropertyDescriptors(original)).filter(([key]) => !["length", "name", "prototype"].includes(key))));
}
for (const name of Object.keys(fs)) if (name.endsWith("Sync") && (changing.test(name.slice(0, -4)) || name === "openSync")) watch(fs, name, false);
for (const name of Object.keys(fs.promises)) if (changing.test(name) || name === "open") watch(fs.promises, name, true);
for (const name of ["spawnSync", "execFileSync", "execSync"]) {
    const original = childProcess[name];
    childProcess[name] = function(...args) {
        if (!active || inside) return Reflect.apply(original, this, args);
        inside = true;
        const detail = [shown(args[0]), ...(Array.isArray(args[1]) ? args[1].map(shown) : [])].join(" ");
        try { return Reflect.apply(original, this, args); }
        finally {
            step(name, detail);
            inside = false;
        }
    };
}
for (const name of ["spawn", "execFile", "exec"]) {
    const original = childProcess[name];
    childProcess[name] = function(...args) {
        const outer = inside;
        inside = true;
        let child;
        try { child = Reflect.apply(original, this, args); }
        finally { inside = outer; }
        if (active && !outer) {
            const detail = [shown(args[0]), ...(Array.isArray(args[1]) ? args[1].map(shown) : [])].join(" ");
            child.once("exit", () => step(name, detail));
        }
        return child;
    };
}
syncBuiltinESMExports();

let answer;
try {
    const made = (await import(module.startsWith("file:") ? module : pathToFileURL(module).href))[operation];
    if (typeof made !== "function") throw new Error(module + " has no function " + operation);
    active = true;
    try { answer = { value: await made(...args) }; }
    finally { active = false; }
} catch (error) {
    answer = { error: { name: error?.name, message: String(error?.message ?? error), code: error?.code, stack: error?.stack } };
}
writeFileSync(join(folder, "answer.json"), JSON.stringify(answer, (_, value) => typeof value === "bigint" ? String(value) : value));
process.exit(0);
