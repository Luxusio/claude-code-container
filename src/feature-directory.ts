import { chmodSync, lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { cccHome } from "./home-layout.js";
import { refusedFile } from "./private-json.js";
import { ServerError } from "./server/adapters/errors.js";

export const persistentDirectory = () => join(cccHome(),"server");
/** Private folder of one feature that survives the deletion of run/. */
export function featureDirectory(name: string) {
    if (!/^[a-z][a-z-]{0,40}$/.test(name)) throw new Error("Invalid state name.");
    const directory = join(persistentDirectory(),name);
    for (const path of [persistentDirectory(),directory]) {
        mkdirSync(path,{recursive:true,mode:0o700});
        const stat = lstatSync(path);
        if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid()))
            throw new ServerError("state-unreadable","Expected a private directory: " + path,refusedFile(path));
        if (process.platform !== "win32") chmodSync(path,0o700);
    }
    return directory;
}
