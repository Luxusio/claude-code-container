import { build } from "esbuild-wasm";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const later = {name:"later",setup(b) { b.onResolve({filter:/.*/},({kind,path}) => kind === "dynamic-import" ? {path,external:true} : undefined); }};
/** Every file that `entry` brings with it, without what it loads later. */
async function broughtBy(entry, use) {
    const {metafile} = await build({entryPoints:[entry],bundle:true,write:false,metafile:true,format:"esm",outdir:"unused",plugins:[later,...use]});
    return Object.keys(metafile.outputs).filter(name => name.endsWith(".js")).flatMap(name => Object.keys(metafile.outputs[name].inputs)).map(file => resolve(file));
}

/** For esbuild, before the other plugins. The page is always there before anything that it loads later. So everything it starts
 *  with goes into one file, and the parts of `panel`, which it shows first, into a second one. Otherwise esbuild makes a file for
 *  every set of panels that share a part, and each of them costs a request and its hash in the page. `use` are the plugins of the
 *  build itself. */
export async function firstView(entry, panel, use) {
    const [page,shown] = await Promise.all([broughtBy(entry,use),broughtBy(panel,use)]);
    const own = page.filter(file => file !== resolve(entry)), parts = shown.filter(file => !page.includes(file) && file !== resolve(panel));
    const groups = {"first-view":own,"first-panel":parts}, known = new Set([...page,...parts]);
    return {name:"first-view",setup(b) {
        // `unusedParts` would call some of them free of effects, and then an import without names does not count.
        b.onResolve({filter:/^\.\.?\//},async ({path,importer,resolveDir,kind,pluginData}) => {
            if (pluginData === "resolved") return undefined;
            const found = await b.resolve(path,{importer,resolveDir,kind,pluginData:"resolved"});
            return known.has(found.path) ? {path:found.path} : undefined;
        });
        b.onResolve({filter:/^first-(view|panel)$/},({path}) => ({path,namespace:"first-view"}));
        b.onLoad({filter:/.*/,namespace:"first-view"},({path}) => ({contents:groups[path].map(file => `import ${JSON.stringify(file)};`).join("\n"),resolveDir:resolve(".")}));
        b.onLoad({filter:/[\\/]web[\\/].*\.ts$/},({path}) => {
            if (page.includes(path)) return undefined;
            const needed = parts.includes(path) ? ["first-view"] : ["first-view","first-panel"];
            return {contents:readFileSync(path,"utf8") + needed.map(name => `\nimport "${name}";`).join("") + "\n",loader:"ts"};
        });
    }};
}
