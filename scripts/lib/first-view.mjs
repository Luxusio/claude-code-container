import { build } from "esbuild-wasm";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const later = {name:"later",setup(b) { b.onResolve({filter:/.*/},({kind,path}) => kind === "dynamic-import" ? {path,external:true} : undefined); }};

/** For esbuild, before the other plugins. The page is always there before anything that it loads later. So everything it starts
 *  with goes into one file. Otherwise esbuild makes a file for every set of panels that share a part, and each of them costs a
 *  request, its hash in the page, and the names it shares with the others. `opened` are the modules that the page loads at once
 *  when it opens. They stay files of their own, but what they need comes with the page, because it is needed right away.
 *  `use` are the plugins of the build itself. */
export async function firstView(entry, opened, use) {
    const {metafile} = await build({entryPoints:[entry,...opened],bundle:true,write:false,metafile:true,format:"esm",outdir:"unused",plugins:[later,...use]});
    const starts = new Set([entry,...opened].map(file => resolve(file)));
    const needed = Object.values(metafile.outputs).flatMap(({inputs}) => Object.keys(inputs)).map(file => resolve(file));
    const own = [...new Set(needed)].filter(file => !starts.has(file));
    const first = new Set(own);
    return {name:"first-view",setup(b) {
        // `unusedParts` would call some of them free of effects, and then an import without names does not count.
        b.onResolve({filter:/^\.\.?\//},async ({path,importer,resolveDir,kind,pluginData}) => {
            if (pluginData === "resolved") return undefined;
            const found = await b.resolve(path,{importer,resolveDir,kind,pluginData:"resolved"});
            return first.has(found.path) ? {path:found.path} : undefined;
        });
        b.onResolve({filter:/^first-view$/},() => ({path:"first-view",namespace:"first-view"}));
        b.onLoad({filter:/.*/,namespace:"first-view"},() => ({contents:own.map(file => `import ${JSON.stringify(file)};`).join("\n"),resolveDir:resolve(".")}));
        b.onLoad({filter:/[\\/]web[\\/].*\.ts$/},({path}) => first.has(path) ? undefined
            : {contents:readFileSync(path,"utf8") + "\nimport \"first-view\";\n",loader:"ts"});
    }};
}
