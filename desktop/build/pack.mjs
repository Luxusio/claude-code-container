import { build } from "esbuild-wasm";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

/** What runs as a program of its own. Each starts from hundreds of small files, and Windows looks at every one of them when it is read
 *  the first time, or again after a while: that took up to 20 seconds. In one file it takes one look. */
export const programs = ["index.js","session-ownership-guardian.js","system/composition/server-process.js","terminal/composition/owner-process.js",
    "environment/composition/environment-process.js","plugin/composition/host-process.js","server/composition/container-thread.js","packages/device-lab/dist/broker-entry.js"];
/** Many modules find files beside themselves. They go on to do so from inside of the program that has them now. */
const places = program => ({name:"places",setup(b) {
    b.onLoad({filter:/\.[cm]?js$/},({path}) => {
        const text = readFileSync(path,"utf8");
        if (!text.includes("import.meta.url")) return undefined;
        const from = relative(dirname(program),path).replaceAll("\\","/");
        return {loader:"js",contents:text.replaceAll("import.meta.url",`new URL(${JSON.stringify(from.startsWith(".") ? from : "./" + from)},import.meta.url).href`)};
    });
}});

/** Stay packages beside the programs: they look for their own files there, and are read only when a session borrows a browser or a phone. */
const external = ["playwright-core","usb"];

/** The part of `usb` that is a program for one system. npm installs only that of the computer that builds, so the others come from the place and with the sum that the lock file names. */
export function usbPart(lock, target) {
    const name = "node_modules/@node-usb/usb-" + target + (target.startsWith("win32") ? "-msvc" : ""), {resolved,integrity} = lock.packages[name] ?? {};
    if (!resolved || !/^sha512-/.test(integrity ?? "")) throw new Error("package-lock.json has no " + name);
    return {name,url:resolved,sum:integrity};
}
const sumOf = (bytes, kind) => kind === "sha512-" ? "sha512-" + createHash("sha512").update(bytes).digest("base64") : createHash("sha256").update(bytes).digest("hex");
/** A file with this sum. `kept`: from an earlier build, so that the next one needs no network. */
export async function load(url, sum, kept) {
    // npm writes its sums in another way.
    const isRight = bytes => sumOf(bytes,sum.startsWith("sha512-") ? "sha512-" : "") === sum;
    if (kept && existsSync(kept)) { const bytes = readFileSync(kept); if (isRight(bytes)) return bytes; }
    const response = await fetch(url);
    if (!response.ok) throw new Error(url + ": HTTP " + response.status);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!isRight(bytes)) throw new Error("This is not the expected file: " + url);
    if (kept) { mkdirSync(dirname(kept),{recursive:true}); writeFileSync(kept,bytes); }
    return bytes;
}
/** Puts each program of an installation of CCC into one file, at the same place. The other files stay, because some are started or read by their path. */
export async function pack(folder) {
    const root = resolve(folder), dist = join(root,"dist"), made = [];
    // One after the other: several at once confuse the first start of esbuild.
    for (const name of programs) {
        const program = join(dist,name);
        if (!existsSync(program)) throw new Error("This program of CCC is gone: " + name);
        const {outputFiles:[file]} = await build({entryPoints:[program],outfile:program,allowOverwrite:true,write:false,bundle:true,platform:"node",format:"esm",target:"node24",
            external,legalComments:"inline",logLevel:"error",plugins:[places(program)],
            // Packages of the old kind ask for the parts of Node.js this way.
            banner:{js:`import { createRequire as requireOf } from "node:module"; const require = requireOf(import.meta.url);`}});
        // Modules that await while they load and lead back to each other work as single files, but end without a word (code 13) in one file.
        const waits = file.text.match(/^\s+async "(?:[^"\n]*\/)?dist\/[^"\n]+"\(\)/m);
        if (waits) throw new Error(name + " has a module that awaits while it loads: " + waits[0].trim());
        made.push([program,file.contents]);
    }
    // One of them can also be a part of another.
    for (const [program,contents] of made) writeFileSync(program,contents);
}
/** Only authors of plugins and editors read types, and nobody reads maps here. */
export function thin(folder) {
    for (const entry of readdirSync(folder,{recursive:true,withFileTypes:true})) {
        const path = join(entry.parentPath,entry.name), at = relative(folder,path).replaceAll("\\","/");
        if (entry.isFile() && /^(?:dist|node_modules)\//.test(at) && !at.startsWith("dist/packages/plugin-sdk/") && !at.startsWith("dist/plugins/") && /\.(?:[cm]?ts|map|md|eslintrc)$/.test(at) && !/licen[cs]e/i.test(entry.name)) rmSync(path);
    }
}
/** Every file of a folder with its size. On Windows the app compares its copy with it, see src/program.ts. */
export function list(folder) {
    return Object.fromEntries(readdirSync(folder,{recursive:true,withFileTypes:true}).filter(entry => entry.isFile())
        .map(entry => join(entry.parentPath,entry.name)).map(path => [relative(folder,path).replaceAll("\\","/"),statSync(path).size]));
}
