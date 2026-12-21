import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
/** Remote and branch of a connected folder. Reads only, contacts nothing. */
export async function describeCheckout(cwd: string): Promise<{remote?: string; branch?: string}> {
    const git = async (...args: string[]) => {
        try { return (await run("git",["-C",cwd,...args],{timeout:5000,env:{...process.env,GIT_OPTIONAL_LOCKS:"0",GIT_TERMINAL_PROMPT:"0"}})).stdout.trim() || undefined; }
        catch { return undefined; }
    };
    const [remote,branch] = await Promise.all([git("config","--get","remote.origin.url"),git("symbolic-ref","--short","-q","HEAD")]);
    return {...(remote ? {remote} : {}),...(branch ? {branch} : {})};
}
