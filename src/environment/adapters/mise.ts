import { existsSync } from "node:fs";
import { join } from "node:path";
import { runtimeSpawnSync } from "../../container-runtime.js";

/** Only looks. The file is never trusted, installed from or executed here. */
export const miseFile = (root: string) => ["mise.toml",".mise.toml","mise/config.toml",".config/mise.toml",".config/mise/config.toml",".tool-versions"]
    .find(name => existsSync(join(root,name)));

/** Whether the user trusted every mise file that applies in this folder. Mise has no machine-readable form of this answer.
 *  So only what is known to mean yes counts, and any other answer means no: a line for each file, or the statement that there is none. */
export function projectToolsTrusted(container: string, folder: string) {
    const shown = runtimeSpawnSync(["exec","-w",folder,"-e","MISE_TRUSTED_CONFIG_PATHS=",container,"/home/ccc/.local/bin/mise","trust","--show"],
        {encoding:"utf8",timeout:10000,killSignal:"SIGKILL"});
    if (shown.error || shown.status !== 0) return false;
    const files = shown.stdout.split("\n").filter(line => line.trim());
    return files.length ? files.every(line => /: trusted\s*$/.test(line)) : /\bNo trusted config files found\b/.test(shown.stderr);
}
