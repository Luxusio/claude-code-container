// Not a command of its own. A running server and the login service start it by path.
//   check          prints whether this version can reach the terminals that run now
//   serve [pid]    starts the user's server without connecting a folder. `pid` starts it again when it asks for it.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { serveUser } from "../../server/composition/user-server.js";
import { ownerStatus } from "../../terminal/adapters/owner-client.js";
import { ownerDirectory } from "../../terminal/adapters/state.js";
import { CLI_VERSION } from "../../utils.js";
import type { Readiness } from "../domain/update.js";

async function owner(): Promise<Readiness["owner"]> {
    try {
        const {kind} = await ownerStatus(ownerDirectory());
        return kind === "live" ? "reachable" : kind === "absent" ? "absent" : "silent";
    } catch { return "incompatible"; } // another protocol, or an address this version cannot read
}
const [mode,parent] = process.argv.slice(2);
try {
    if (mode === "check") console.log(JSON.stringify({release:CLI_VERSION,owner:await owner()} satisfies Readiness));
    else if (mode === "serve") await serveUser(join(dirname(fileURLToPath(import.meta.url)),"../../index.js"),undefined,Number(parent) === process.ppid);
    else throw new Error("Use ccc agent serve.");
} catch (error) {
    console.error("CCC server: " + (error as Error).message);
    process.exit(1);
}
