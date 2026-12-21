import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { z } from "zod";

const manifest = z.object({build:z.string().regex(/^[a-f0-9]{16}$/),files:z.array(z.string().regex(/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*\.(js|css)$/))});

const changing = (name: string) => name === "app.js" || name === "app.css";

/** Files of one page build. Only names that the build listed are ever read. */
export function builtAssets(directory = fileURLToPath(new URL("../../../dist/web/assets/",import.meta.url))) {
    const {build,files} = manifest.parse(JSON.parse(readFileSync(join(directory,"manifest.json"),"utf8")));
    const names = new Set(files);
    const content = (name: string) => readFileSync(join(directory,name));
    // Both names stay the same in every build. An update on disk must not reach pages of this server.
    const shell = new Map(files.filter(changing).flatMap(name => [name,name + ".gz"]).map(name => [name,content(name)]));
    return {
        build,
        /** The browser runs a file only with this content, whoever answers on the port at that moment. */
        integrity: new Map(files.map(name => [name,"sha256-" + createHash("sha256").update(shell.get(name) ?? content(name)).digest("base64")])),
        has: (name: string) => names.has(name),
        type: (name: string) => name.endsWith(".css") ? "text/css" : "text/javascript",
        /** Names with a content hash never change their content. */
        fixed: (name: string) => !changing(name),
        read: async (name: string, gzip: boolean) => { const own = name + (gzip ? ".gz" : ""); return shell.get(own) ?? readFile(join(directory,own)); },
    };
}
export type Assets = ReturnType<typeof builtAssets>;
