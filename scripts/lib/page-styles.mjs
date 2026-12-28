import { transform } from "esbuild-wasm";
import { readFileSync } from "node:fs";

/** For esbuild. A stylesheet belongs to the module that imports it. It arrives and applies with that module. */
export const pageStyles = {name:"styles",setup(b) {
    b.onLoad({filter:/\.css$/},async ({path}) => {
        const {code} = await transform(readFileSync(path,"utf8"),{loader:"css",minify:true});
        return {loader:"js",contents:`const s=document.createElement("style");s.textContent=${JSON.stringify(code)};document.head.append(s);`};
    });
}};
/** For esbuild. A part of `web/ui` that nobody uses brings nothing along, also not its styles.
 *  The lists of all parts carry the styles that every part shares, so they always count.
 *  The domain in `src` only holds values and functions, so a panel gets what it uses of it and not what its list names. */
export const unusedParts = {name:"parts",setup(b) {
    b.onResolve({filter:/^\.\.?\//},async ({path,importer,resolveDir,kind,pluginData}) => {
        if (pluginData === "resolved" || path.endsWith(".css")) return undefined;
        const found = await b.resolve(path,{importer,resolveDir,kind,pluginData:"resolved"});
        return /[\\/]web[\\/]ui[\\/](?!.*index\.ts$)|[\\/]src[\\/]\w[\w-]*[\\/]domain[\\/]/.test(found.path) ? {...found,sideEffects:false} : found;
    });
}};
