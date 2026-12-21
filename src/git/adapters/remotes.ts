import { ServerError } from "../../server/adapters/errors.js";
import type { Outcome } from "../domain/model.js";
import { commits } from "./history.js";
import { blocked, branchName, must, plan, refused, type Context, type Of, type Plan } from "./plan.js";
import { digest, isAncestor, type Repository } from "./repository.js";
import { maybe, read, redact, text, write } from "./run.js";

const names = async (repo: Repository) => (await text(repo.cwd,["remote"])).split("\n").filter(Boolean);
async function known(repo: Repository, remote: string) {
    if (!(await names(repo)).includes(remote)) throw new ServerError("no-remote","This remote is not set up in the repository.");
    return remote;
}
/** Where a push would go. More than one address cannot be confirmed or checked as one step. */
async function pushAddress(repo: Repository, remote: string) {
    const list = (await text(repo.cwd,["remote","get-url","--push","--all",remote])).split("\n").filter(Boolean);
    if (list.length !== 1) throw new ServerError("several-addresses","This remote has several push addresses. Push from a terminal.");
    return list[0];
}
/** Asks the remote itself. The local copy of its branches may be old. Empty: the branch does not exist there. */
async function remoteCommit(repo: Repository, address: string, target: string) {
    const {out,code} = await read(repo.cwd,["ls-remote","--",address,"refs/heads/" + target],{timeout:60000,codes:[0,128,1],env:{GIT_ALLOW_PROTOCOL:undefined}});
    if (code !== 0) throw new ServerError("remote-unreachable","The remote did not answer. Check the network and your access. Nothing was sent.");
    return out.toString("utf8").split("\n").map(l => l.split("\t")).find(([,ref]) => ref === "refs/heads/" + target)?.[0] ?? "";
}

export async function fetch({repo}: Context, {remote}: Of<"fetch">): Promise<Plan> {
    await known(repo,remote);
    return plan({},{target:remote},async () => {
        await must(repo,["fetch","--",remote],"fetch-failed","Git could not fetch. Check the network and your access.");
        return {state:"done"};
    });
}
export async function push({repo,now}: Context, request: Of<"push">): Promise<Plan> {
    const remote = await known(repo,request.remote), target = await branchName(repo,request.target), address = await pushAddress(repo,remote);
    const there = await remoteCommit(repo,address,target), here = now.head;
    const present = there !== "" && await maybe(repo.cwd,["cat-file","-e",there + "^{commit}"]) !== undefined;
    const ahead = present && here !== "" && await isAncestor(repo,there,here);
    const [sent,lost] = here ? await Promise.all([commits(repo,[here,"--not",...(present ? [there] : ["--remotes=" + remote])]),present && !ahead ? commits(repo,[there,"--not",here]) : undefined]) : [];
    const reason = !now.branch || !here ? blocked("no-branch","Switch to a branch with commits first.") : there === here ? blocked("up-to-date","The remote already has this commit.")
        : there && !present ? blocked("fetch-first","The remote has commits that are not here yet. Fetch first.") : {};
    return plan({head:here,branch:now.branch,address:digest(address),remote:there},{branch:now.branch,head:here,target:remote + "/" + target,targetSha:there,fastForward:!there || ahead,
        commits:sent?.commits,commitCount:sent?.total,lost:lost?.commits,remoteUrl:redact(address)},async (): Promise<Outcome> => {
        const ref = "refs/heads/" + target;
        // The remote takes the update only while its branch is still where the user saw it.
        const written = await write(repo.cwd,["push","--porcelain","--no-follow-tags","--force-with-lease=" + ref + ":" + there,"--",remote,here + ":" + ref]);
        const mark = written.output.split("\n").find(l => /^[ !*+\-=]\t/.test(l) && l.includes(":" + ref));
        if (written.code !== 0) {
            const now = await remoteCommit(repo,address,target).catch(() => undefined);
            // A clear refusal, or a hook on this computer that stopped the push before anything was sent.
            const clear = mark ? mark[0] === "!" && !mark.includes("[remote failure]") : written.code === 1;
            if (now !== here) throw clear ? refused("push-refused","The remote did not take the push. Nothing was overwritten.",written)
                : new ServerError("unconfirmed","The connection broke during the push. Look at the remote again before you push once more.",{output:written.output,remote:now ?? null});
        }
        if (request.upstream) {
            await write(repo.cwd,["config","branch." + now.branch + ".remote",remote]);
            await write(repo.cwd,["config","branch." + now.branch + ".merge",ref]);
        }
        return {state:"done",head:here,branch:target,...(written.code === 0 ? {} : {note:"answer-lost"})};
    },{...reason,...(lost ? {confirm:{field:"rewrite",message:`원격 ${remote}/${target}의 이력을 다시 씁니다. 원격에만 있는 커밋 ${lost.total}개가 그 브랜치에서 사라집니다.`}} : {})});
}
/** After a lost answer: does the remote have the commit? Sends nothing. */
export async function pushed(repo: Repository, request: Of<"push">, seen: Record<string,string>): Promise<Outcome | undefined> {
    const there = await remoteCommit(repo,await pushAddress(repo,request.remote),request.target).catch(() => undefined);
    return there && there === seen.head ? {state:"done",head:there,branch:request.target} : undefined;
}
