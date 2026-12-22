import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { z } from "zod";

/** How a file is packed for the way to the browser. */
export type Encoding = "br" | "gzip";
const manifest = z.object({build:z.string().regex(/^[a-f0-9]{16}$/),files:z.array(z.string().regex(/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*\.(js|css)$/))});

const changing = (name: string) => name === "app.js" || name === "app.css";

/** Files of one page build. Only names that the build listed are ever read.
 *  Everything is read at once: an update replaces this folder while the server still shows its own page. */
export function builtAssets(directory = fileURLToPath(new URL("../../../dist/web/assets/",import.meta.url))) {
    const {build,files} = manifest.parse(JSON.parse(readFileSync(join(directory,"manifest.json"),"utf8")));
    const content = new Map(["",".gz",".br"].flatMap(end => files.map(name => name + end)).map(name => [name,readFileSync(join(directory,name))]));
    const names = new Set(files);
    return {
        build,
        /** The browser runs a file only with this content, whoever answers on the port at that moment. */
        integrity: new Map(files.map(name => [name,"sha256-" + createHash("sha256").update(content.get(name)!).digest("base64")])),
        has: (name: string) => names.has(name),
        type: (name: string) => name.endsWith(".css") ? "text/css" : "text/javascript",
        /** Names with a content hash never change their content. */
        fixed: (name: string) => !changing(name),
        read: (name: string, encoding?: Encoding) => content.get(name + (encoding === "br" ? ".br" : encoding ? ".gz" : ""))!,
    };
}
export type Assets = ReturnType<typeof builtAssets>;
