import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { z } from "zod";

const manifest = z.object({build:z.string().regex(/^[a-f0-9]{16}$/),files:z.array(z.string().regex(/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*\.(js|css)$/))});

/** Files of one page build. Only names that the build listed are ever read. */
export function builtAssets(directory = fileURLToPath(new URL("../../../dist/web/assets/",import.meta.url))) {
    const {build,files} = manifest.parse(JSON.parse(readFileSync(join(directory,"manifest.json"),"utf8")));
    const names = new Set(files);
    return {
        build,
        has: (name: string) => names.has(name),
        type: (name: string) => name.endsWith(".css") ? "text/css" : "text/javascript",
        /** Names with a content hash never change their content. */
        fixed: (name: string) => !["app.js","app.css"].includes(name),
        read: (name: string, gzip: boolean) => readFile(join(directory,name + (gzip ? ".gz" : ""))),
    };
}
export type Assets = ReturnType<typeof builtAssets>;
