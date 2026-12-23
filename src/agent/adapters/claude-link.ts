import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { featureDirectory } from "../../server/adapters/json-store.js";

const files = [".claude-plugin/plugin.json","hooks/hooks.json","hooks/register.ts"];
const read = (path: string) => { try { return readFileSync(path,"utf8"); } catch { return undefined; } };
/** The extension of Claude Code that takes messages of CCC. A copy, because Claude writes its own files next to what it loads. */
export function claudeLink() {
    const source = fileURLToPath(new URL("../../../scripts/claude-link",import.meta.url)), folder = join(featureDirectory("claude-link"),"ccc-link");
    for (const file of files) {
        const text = readFileSync(join(source,file),"utf8"), path = join(folder,file);
        if (read(path) === text) continue;
        mkdirSync(dirname(path),{recursive:true,mode:0o700});
        writeFileSync(path,text,{mode:0o600});
    }
    return folder;
}
