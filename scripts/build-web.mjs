import { build, transform } from "esbuild-wasm";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

// The server reads only the names in manifest.json. src/web compiles next to this folder.
const directory = resolve("dist/web/assets");

/** A stylesheet belongs to the module that imports it. It arrives and applies with that module. */
const styles = {name:"styles",setup(b) {
    b.onLoad({filter:/\.css$/},async ({path}) => {
        const {code} = await transform(readFileSync(path,"utf8"),{loader:"css",minify:true});
        return {loader:"js",contents:`const s=document.createElement("style");s.textContent=${JSON.stringify(code)};document.head.append(s);`};
    });
}};
const common = {outdir:directory,bundle:true,minify:true,write:false,target:"es2022",legalComments:"inline"};
const [script,style] = await Promise.all([
    build({...common,entryPoints:{app:"web/app/main.ts"},platform:"browser",format:"esm",splitting:true,chunkNames:"[name]-[hash]",plugins:[styles],metafile:true}),
    build({...common,entryPoints:{app:"web/app/app.css"}}),
]);
const files = [...script.outputFiles,...style.outputFiles].sort((a,b) => a.path < b.path ? -1 : 1);
const hash = createHash("sha256");
rmSync(directory,{recursive:true,force:true});
mkdirSync(directory,{recursive:true});
for (const file of files) {
    hash.update(basename(file.path)).update(file.contents);
    writeFileSync(file.path,file.contents);
    writeFileSync(file.path + ".gz",gzipSync(file.contents));
}
writeFileSync(join(directory,"manifest.json"),JSON.stringify({build:hash.digest("hex").slice(0,16),files:files.map(f => basename(f.path))}));
