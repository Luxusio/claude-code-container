import { createHash } from "node:crypto";
import { basename, resolve } from "node:path";
import { diff, status } from "../adapters/read.js";
import type { Change } from "../domain/status.js";

function key(row:Change) {
    return createHash("sha256").update(row.layer + "\0" + row.path).digest("hex");
}

export function createGitPanel(root:string) {
    const directory = resolve(root);
    let pending: ReturnType<typeof status> | undefined;
    const snapshot = () => pending ??= status(directory).finally(()=>{pending = undefined;});
    return async (action:string, params:unknown) => {
        if (action === "gitStatus") {
            const { cwd, changes, branch, truncated } = await snapshot();
            return {repository:basename(cwd),branch,truncated,changes:changes.map(row=>({...row,id:key(row)}))};
        }
        if (action !== "gitDiff" || !params || typeof params !== "object" || !("id" in params)
            || typeof params.id !== "string" || !/^[a-f0-9]{64}$/.test(params.id))
            throw Error("Select a changed file.");
        // Revalidate against Git every time. An ID is only a selector, never
        // permission to read an arbitrary path supplied by a client.
        const { cwd, changes } = await snapshot();
        const change = changes.find(row=>key(row)===params.id);
        if (!change) throw Error("Refresh the file list.");
        return diff(cwd,change);
    };
}
