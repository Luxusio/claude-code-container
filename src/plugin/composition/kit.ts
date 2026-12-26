import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PluginError, parsePlugin, pluginFile } from "../domain/index.js";

/** Guide, example, types and check for authors, as shipped with this CCC. Absent when it runs from its sources. */
export function kit(): string | undefined {
    const folder = fileURLToPath(new URL("../../packages/plugin-sdk",import.meta.url));
    return existsSync(folder + "/check.mjs") ? folder : undefined;
}

export interface Shipped { id: string; title: string; description: string; path: string }
/** Plugins that come with this CCC. They are installed like any other folder, and follow it when CCC is updated. */
const places = () => [new URL("../../plugins",import.meta.url),new URL("../../../plugins",import.meta.url)].map(url => fileURLToPath(url));
export function shipped(platform: string, folders = places()): Shipped[] {
    const folder = folders.find(path => existsSync(path));
    return folder ? readdirSync(folder,{withFileTypes:true}).filter(e => e.isDirectory() && existsSync(join(folder,e.name,pluginFile))).flatMap(({name}) => {
        const path = join(folder,name);
        try {
            const files = readdirSync(path,{recursive:true,withFileTypes:true}).filter(e => e.isFile()).map(e => join(e.parentPath,e.name));
            const {name:id,title,description} = parsePlugin(files.map(file => ({path:file.slice(path.length + 1).replaceAll("\\","/"),bytes:readFileSync(file)})),platform);
            return [{id,title,description,path}];
        } catch (error) { if (error instanceof PluginError) return []; throw error; } // Not for this computer.
    }) : [];
}
/** Each version of CCC has these plugins in its own folder, and that of an earlier one may be gone. Any other path stays. */
export function shippedNow(id: string, path: string, folders = places()): string {
    if (!path.replaceAll("\\","/").endsWith("/dist/plugins/" + id)) return path;
    const own = folders.find(folder => existsSync(join(folder,id,pluginFile)));
    return own ? join(realpathSync(own),id) : path;
}
