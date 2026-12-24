// Not a command of its own. A running server and the login service start it by path.
//   check          prints whether this version can start and reach the terminals that run now. Changes nothing.
//   serve [pid]    starts the user's server without connecting a folder. `pid` starts it again when it asks for it.
import "@ccc/device-lab/program-search.js";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeProjects } from "../../project/composition/native.js";
import { readOperations } from "../../server/composition/operations.js";
import { readCoordinator } from "../../server/adapters/state.js";
import { serveUser } from "../../server/composition/user-server.js";
import { ownerStatus, ownerWorks } from "../../terminal/adapters/owner-client.js";
import { ownerDirectory } from "../../terminal/adapters/state.js";
import { CLI_VERSION } from "../../utils.js";
import { builtAssets } from "../../web/adapters/assets.js";
import type { Readiness } from "../domain/update.js";

async function owner(): Promise<Readiness["owner"]> {
    try {
        const {kind} = await ownerStatus(ownerDirectory());
        return kind === "live" ? "reachable" : kind === "absent" || kind === "incompatible" ? kind : "silent";
    } catch { return "incompatible"; } // an address this version cannot read
}
/** Data without which this version refuses to start or to carry out any request that writes.
 *  The list of terminal sessions is not among it: a living owner keeps it itself, and the next one sets a damaged file aside.
 *  So does the server with damaged agent links. Newer ones count, because the agents of that project could not work with this version. */
function state(): Readiness["state"] {
    try {
        const projects = nativeProjects().list(true);
        readOperations();
        for (const {id} of projects) try { readCoordinator(id); } catch (error) { if ((error as {code?: string}).code === "state-newer") throw error; }
        return "readable";
    } catch (error) { return (error as {code?: string}).code === "state-newer" ? "newer" : "unreadable"; }
}
/** Tries everything that could keep this version from starting. Afterwards nobody would be left to say why. */
async function check(): Promise<Readiness> {
    builtAssets();
    if (!await ownerWorks()) throw new Error("No terminal can be opened.");
    return {release:CLI_VERSION,owner:await owner(),state:state()};
}
const [mode,parent] = process.argv.slice(2);
try {
    if (mode === "check") console.log(JSON.stringify(await check()));
    else if (mode === "serve") await serveUser(join(dirname(fileURLToPath(import.meta.url)),"../../index.js"),undefined,parent ? Number(parent) : undefined);
    else throw new Error("Use ccc agent serve.");
} catch (error) {
    console.error("CCC server: " + (error as Error).message);
    process.exit(1);
}
