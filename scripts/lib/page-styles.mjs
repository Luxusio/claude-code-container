import { transform } from "esbuild-wasm";
import { readFileSync } from "node:fs";

/** For esbuild. A stylesheet belongs to the module that imports it. It arrives and applies with that module. */
export const pageStyles = {name:"styles",setup(b) {
    b.onLoad({filter:/\.css$/},async ({path}) => {
        const {code} = await transform(readFileSync(path,"utf8"),{loader:"css",minify:true});
        return {loader:"js",contents:`const s=document.createElement("style");s.textContent=${JSON.stringify(code)};document.head.append(s);`};
    });
}};
