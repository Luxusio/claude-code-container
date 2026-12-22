import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, gzipSync } from "node:zlib";

/** Turns a copy of the built page into the page of another version: every hashed file gets another name,
 *  as after a real change. `directory` is dist/web/assets of the copy. */
export function rebuildPage(directory, version) {
    const manifest = JSON.parse(readFileSync(join(directory,"manifest.json"),"utf8"));
    const tag = createHash("sha256").update(version).digest("hex").slice(0,8).toUpperCase();
    const renamed = new Map(manifest.files.map(name => [name,name.replace(/-[A-Z0-9]{8,}\.js$/,"-" + tag + name.slice(-11,-3) + ".js")]));
    const next = new Map();
    for (const [name,target] of renamed) {
        let text = readFileSync(join(directory,name),"utf8");
        for (const [from,to] of renamed) if (from !== to) text = text.replaceAll(from,to);
        next.set(target,text);
        for (const file of [name,name + ".gz",name + ".br"]) rmSync(join(directory,file));
    }
    for (const [name,text] of next) {
        writeFileSync(join(directory,name),text);
        writeFileSync(join(directory,name + ".gz"),gzipSync(text));
        writeFileSync(join(directory,name + ".br"),brotliCompressSync(text));
    }
    if (![...renamed].some(([from,to]) => from !== to)) throw new Error("The page has no hashed files.");
    writeFileSync(join(directory,"manifest.json"),JSON.stringify({build:createHash("sha256").update(manifest.build + version).digest("hex").slice(0,16),files:[...next.keys()]}));
}
