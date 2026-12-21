import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { targetBranch } from "../domain/index.js";

const run = promisify(execFile);
// An outer Git command must not redirect ours to another repository.
const selectors = /^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|PREFIX|CONFIG_PARAMETERS)$/;
/** Reads only, contacts nothing. The answer is small, whoever wrote the configuration. */
async function git(cwd: string, ...args: string[]) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !selectors.test(name)));
    try { return (await run("git",["-C",cwd,...args],{timeout:5000,maxBuffer:65536,env:{...env,GIT_OPTIONAL_LOCKS:"0",GIT_TERMINAL_PROMPT:"0"}})).stdout.trim() || undefined; }
    catch { return undefined; }
}
const refs = async (cwd: string, ...patterns: string[]) => (await git(cwd,"for-each-ref","--format=%(refname)",...patterns))?.split("\n") ?? [];

/** Remote and branch of a connected folder. */
export async function describeCheckout(cwd: string): Promise<{remote?: string; branch?: string}> {
    const [remote,branch] = await Promise.all([git(cwd,"config","--get","remote.origin.url"),git(cwd,"symbolic-ref","--short","-q","HEAD")]);
    return {...(remote ? {remote} : {}),...(branch ? {branch} : {})};
}
export const mergeTarget = async (cwd: string, base: string) =>
    targetBranch(base,await refs(cwd,"refs/heads/" + base,"refs/tags/" + base,"refs/remotes/" + base,"refs/remotes/*/" + base));
export const hasBranch = async (cwd: string, branch: string) => (await refs(cwd,"refs/heads/" + branch,"refs/remotes/origin/" + branch)).some(ref => ref.endsWith("/" + branch));
