import { lstat, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ask, type Args } from "../../git/adapters/process.js";
import { IntegrationError, targetBranch } from "../domain/index.js";

/** Git ends with the same code for a folder without a repository and for one that it cannot read. */
async function versioned(cwd: string) {
    const folder = await realpath(cwd).catch(() => undefined);
    if (folder === undefined) return true;
    for (let at = folder; ; at = dirname(at)) {
        const found = await lstat(join(at,".git")).then(() => true,error => (error as NodeJS.ErrnoException).code !== "ENOENT");
        if (found) return true;
        if (at === dirname(at)) return false;
    }
}
/** Reads only, contacts nothing. Undefined: there is no such thing. It throws if nobody can tell, because a branch that only
 *  seems to be missing would be made a second time. `none`: the exit code by which this command says that there is nothing. */
async function git(cwd: string, none: number | undefined, ...args: Args<"safe">) {
    const nothing = {code:null,out:Buffer.alloc(0),stopped:undefined};
    const {code,out,stopped} = await ask(args,{cwd,timeout:20000,limit:65536}).catch(() => nothing);
    // Nobody writes an address or a name of that size. It fits nothing that CCC knows.
    if (stopped === "size") return undefined;
    if (!stopped && code === 0) return out.toString("utf8").trim() || undefined;
    if (!stopped && code !== null && (code === none || !await versioned(cwd))) return undefined;
    throw new IntegrationError("failed",`작업 폴더 ${cwd}의 Git 정보를 읽지 못했습니다. 폴더가 있는지, Git에서 열리는지 확인한 뒤 다시 시도하세요.`);
}
const refs = async (cwd: string, ...patterns: `refs/${string}`[]) =>
    (await git(cwd,undefined,"for-each-ref","--format=%(refname)",...patterns))?.split("\n") ?? [];

/** Where Git really goes: the user can have a short form for addresses (`url.<address>.insteadOf`). */
async function remoteOf(cwd: string) {
    const written = await git(cwd,1,"config","--get","remote.origin.url");
    return written && (await git(cwd,2,"remote","get-url","origin"))?.split("\n")[0];
}
/** Remote and branch of a connected folder. */
export async function describeCheckout(cwd: string): Promise<{remote?: string; branch?: string}> {
    const [remote,branch] = await Promise.all([remoteOf(cwd),git(cwd,1,"symbolic-ref","--quiet","HEAD")]);
    return {...(remote ? {remote} : {}),...(branch ? {branch:branch.replace(/^refs\/heads\//,"")} : {})};
}
export const mergeTarget = async (cwd: string, base: string) =>
    targetBranch(base,await refs(cwd,`refs/heads/${base}`,`refs/tags/${base}`,`refs/remotes/${base}`,`refs/remotes/*/${base}`));
export const hasBranch = async (cwd: string, branch: string) =>
    (await refs(cwd,`refs/heads/${branch}`,`refs/remotes/origin/${branch}`)).some(ref => ref.endsWith("/" + branch));
