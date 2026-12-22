import { ask, type Args } from "../../git/adapters/process.js";
import { targetBranch } from "../domain/index.js";

/** Reads only, contacts nothing. The answer is small, whoever wrote the configuration. */
async function git(cwd: string, ...args: Args<"safe">) {
    const {code,out,stopped} = await ask(args,{cwd,timeout:5000,limit:65536}).catch(() => ({code:null,out:Buffer.alloc(0),stopped:undefined}));
    return code === 0 && !stopped ? out.toString("utf8").trim() || undefined : undefined;
}
const refs = async (cwd: string, ...patterns: `refs/${string}`[]) => (await git(cwd,"for-each-ref","--format=%(refname)",...patterns))?.split("\n") ?? [];

/** Remote and branch of a connected folder. */
export async function describeCheckout(cwd: string): Promise<{remote?: string; branch?: string}> {
    const [remote,branch] = await Promise.all([git(cwd,"config","--get","remote.origin.url"),git(cwd,"symbolic-ref","--quiet","HEAD")]);
    return {...(remote ? {remote} : {}),...(branch ? {branch:branch.replace(/^refs\/heads\//,"")} : {})};
}
export const mergeTarget = async (cwd: string, base: string) =>
    targetBranch(base,await refs(cwd,`refs/heads/${base}`,`refs/tags/${base}`,`refs/remotes/${base}`,`refs/remotes/*/${base}`));
export const hasBranch = async (cwd: string, branch: string) =>
    (await refs(cwd,`refs/heads/${branch}`,`refs/remotes/origin/${branch}`)).some(ref => ref.endsWith("/" + branch));
