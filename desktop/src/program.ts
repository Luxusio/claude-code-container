import { join } from "node:path";

/** What the app brings along: a complete CCC installation and the Node.js that runs it. Both are ordinary files, because
 *  CCC starts further programs from them and terminals go on using them after the app has ended. */
export const bundled = (resources: string) => ({
    node:join(resources,"runtime",process.platform === "win32" ? "node.exe" : "bin/node"),
    server:join(resources,"runtime","ccc","dist","system","composition","server-process.js"),
});
