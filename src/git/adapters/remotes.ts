import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ServerError } from "../../server/adapters/errors.js";
import { connectionProblem, passageProblem } from "../domain/connection.js";
import type { Outcome } from "../domain/model.js";
import { text as fileText } from "./files.js";
import { commits } from "./history.js";
import { blocked, branchName, follow, plan, refused, type Context, type Of, type Plan } from "./plan.js";
import { objection, receiverAt, receiving } from "./receivers.js";
import { commitOf, digest, followedBy, isAncestor, meantFor, remoteNames, type Repository, type Snapshot } from "./repository.js";
import { finish, maybe, read, redact, text, write, writeWithout } from "./run.js";

async function known(repo: Repository, remote: string) {
    if (!(await remoteNames(repo)).includes(remote)) throw new ServerError("no-remote","저장소에 없는 원격입니다.");
    return remote;
}
/** Where a push would go. More than one address cannot be confirmed or checked as one step. */
async function pushAddress(repo: Repository, remote: string) {
    const list = (await text(repo,["remote","get-url","--push","--all",remote])).split("\n").filter(Boolean);
    if (list.length !== 1) throw new ServerError("several-addresses","push 주소가 여러 개인 원격입니다. 터미널에서 push하세요.");
    return list[0];
}
/** The remote did not answer as it should. `code` and `message` are for what Git's words do not explain. `end`: what became of the work. */
function unreached(code: string, message: string, said: Parameters<typeof refused>[2], end = "") {
    const problem = said.timedOut ? undefined : connectionProblem(said.output);
    const text = problem === "login-required" ? "이 컴퓨터에 저장된 Git 로그인이 없거나 맞지 않습니다. 터미널에서 평소 쓰는 방법으로 Git에 로그인한 뒤 다시 시도하세요."
        : problem === "host-unknown" ? "이 컴퓨터에서 처음 접속하는 서버입니다. 터미널에서 ssh로 한 번 접속해 서버 키를 확인한 뒤 다시 시도하세요."
        : !said.timedOut && passageProblem(said.output) || message;
    return refused(problem ?? code,text + end,said);
}
/** With a person there, a program can ask for the sign-in in a browser. Ending it early would only make it ask again. */
const signIn = 5 * 60000, alone = 60000;
/** Asks the remote itself, and passes its words on if it does not answer. */
async function askRemote(repo: Repository, options: string[], address: string, what: string, timeout: number, signal?: AbortSignal) {
    const {out,err,code} = await read(repo,["ls-remote",...options,"--",address,what],{timeout,signal,codes:[0,128,1],env:{GIT_ALLOW_PROTOCOL:undefined}});
    if (code !== 0) throw unreached("remote-unreachable","원격에 연결하지 못했습니다. 네트워크와 접근 권한을 확인하세요.",{output:err.trim(),timedOut:false}," 보낸 내용은 없습니다.");
    return out.toString("utf8");
}
/** The local copy of its branches may be old. Empty: the branch does not exist there. */
async function remoteCommit(repo: Repository, address: string, target: string, timeout = alone, signal?: AbortSignal) {
    return (await askRemote(repo,[],address,"refs/heads/" + target,timeout,signal)).split("\n").map(l => l.split("\t")).find(([,ref]) => ref === "refs/heads/" + target)?.[0] ?? "";
}

/** Where a branch goes that nobody is asked about, and the branch it will be merged into. The remote says itself which one that is.
 *  A merge request is made at `origin` for a branch in there, so another one only counts where there is no `origin`. */
export async function destination(repo: Repository, branch: string): Promise<{remote: string; base: string}> {
    const all = await remoteNames(repo), own = all.includes("origin") ? "origin" : await maybe(repo,["config","--get","branch." + branch + ".remote"]);
    const remote = own && all.includes(own) ? own : all.length === 1 ? all[0] : undefined;
    if (!remote) throw new ServerError("no-remote",all.length ? "원격이 여러 개라 올릴 곳을 정할 수 없습니다." : "이 저장소에는 원격이 없습니다.");
    const base = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(await askRemote(repo,["--symref"],await pushAddress(repo,remote),"HEAD",alone))?.[1];
    if (!base) throw new ServerError("no-branch","원격의 기본 브랜치를 알 수 없습니다.");
    return {remote,base};
}

const silence = 120000, sendingSilence = 15 * 60000;
/** Git lists there what the last fetch has found. A branch that is gone keeps its local copy, so that one tells nothing. */
function hasFetched(repo: Repository, branch: string) {
    const list = fileText(join(repo.gitDir,"FETCH_HEAD"),32 * 1024 * 1024);
    // What is no branch there has its whole name, such as refs/meta/config.
    return [`\tbranch '${branch}' of `,`\t'${branch}' of `].some(entry => list.includes(entry));
}
/** What the remote itself calls the branch that is `branch` here. The settings of a remote can give its branches other names. */
function nameThere(repo: Repository, {branch: own,upstream}: Snapshot, remote: string, branch: string) {
    const followed = upstream === remote + "/" + branch ? followedBy(repo,own) : undefined;
    return followed?.remote === remote ? followed.merge.replace(/^refs\/heads\//,"") : branch;
}
export async function fetch({repo,now,signal}: Context, {remote,branch}: Of<"fetch">): Promise<Plan> {
    await known(repo,remote);
    return plan({},{target:remote},async () => {
        const written = await write(repo,["fetch","--progress","--no-recurse-submodules","--",remote],{idle:silence,signal});
        if (written.cancelled) throw new ServerError("cancelled","가져오기를 취소했습니다.");
        if (written.code !== 0) throw unreached("fetch-failed","가져오지 못했습니다. 네트워크와 접근 권한을 확인하세요.",written);
        const there = branch === undefined ? undefined : nameThere(repo,now,remote,branch);
        if (there !== undefined && !hasFetched(repo,there))
            throw new ServerError("missing",`원격 ${remote}에 ${there} 브랜치가 없어 받을 것이 없습니다. 이 컴퓨터의 커밋은 그대로 있습니다. 다시 올리려면 Push를 누르고, 이미 합쳐서 지운 브랜치라면 다른 브랜치로 전환하세요.`);
        return {state:"done"};
    });
}
/** A check of the user that must not be left out in silence, such as the upload of large files by Git LFS. */
const checksPush = ({hooks}: Repository) => hooks.list.some(({name}) => name === "pre-push");
export async function push({repo,now,signal}: Context, request: Of<"push">): Promise<Plan> {
    const remote = await known(repo,request.remote), target = await branchName(repo,request.target), address = await pushAddress(repo,remote);
    const there = await remoteCommit(repo,address,target,request.unattended ? alone : signIn,signal), here = now.head;
    const present = there !== "" && await commitOf(repo,there) !== undefined;
    const ahead = present && here !== "" && await isAncestor(repo,there,here);
    const [sent,lost] = here ? await Promise.all([commits(repo,[here,"--not",...(present ? [there] : ["--remotes=" + remote])]),present && !ahead ? commits(repo,[there,"--not",here]) : undefined]) : [];
    // Pull only brings what the branch follows, which can be nothing or another branch than the one it is sent to.
    const followed = now.upstream ? followedBy(repo,now.branch) : undefined, pulls = followed?.remote === remote && followed.merge === "refs/heads/" + target;
    const reason = !now.branch || !here ? blocked("no-branch","커밋이 있는 브랜치로 먼저 전환하세요.") : there === here ? blocked("up-to-date","원격에 이미 이 커밋이 있습니다.")
        : request.unattended && checksPush(repo) ? blocked("not-permitted","이 저장소에는 push 전에 실행되는 프로그램(pre-push 훅)이 있습니다. 자동화는 이 프로그램을 실행하지 않으므로 직접 push하세요.")
        : there && !present ? blocked("fetch-first","원격에 아직 받지 않은 커밋이 있습니다. " + (pulls ? "먼저 Pull로 받아 합친 뒤 다시 Push하세요."
            : `먼저 Fetch로 받고, 브랜치 목록에서 ${remote}/${target}을(를) ${now.branch}에 병합한 뒤 다시 Push하세요.`)) : {};
    // A program that the user has allowed or set up for the other side stands for itself.
    const {own,user} = repo.settings, receivepack = "remote." + remote + ".receivepack";
    const isOwn = own.some(([key]) => key === receivepack) || user.some(([key]) => key === receivepack);
    const receiver = "blocked" in reason || isOwn ? undefined : await receiverAt(address,repo.cwd), stop = receiver && objection(receiver,!!request.unattended);
    if (stop) return stop;
    // The panel shows no submodule, so it sends none. The check of the user for commits that are missing there stays.
    const recurse = await maybe(repo,["config","--get","push.recurseSubmodules"]);
    const submodules = !recurse || /^(no|false|off|0)$/i.test(recurse) ? "no" : "check";
    return plan({head:here,branch:now.branch,address:digest(address),remote:there},{branch:now.branch,head:here,target:remote + "/" + target,targetSha:there,fastForward:!there || ahead,
        commits:sent?.commits,commitCount:sent?.total,lost:lost?.commits,remoteUrl:redact(address)},async (): Promise<Outcome> => {
        const ref = "refs/heads/" + target;
        // The remote takes the update only while its branch is still where the user saw it.
        const other = receiver && receiving(receiver);
        const written = await (request.unattended ? writeWithout : write)(repo,["push","--porcelain","--progress","--no-follow-tags","--recurse-submodules=" + submodules,
            "--force-with-lease=" + ref + ":" + there,...(other ? [other.option] : []),"--",remote,here + ":" + ref],{idle:sendingSilence,signal}).finally(() => { if (other) finish(other); });
        const mark = written.output.split("\n").find(l => /^[ !*+\-=]\t/.test(l) && l.includes(":" + ref));
        // A remote that says nothing would not answer the question either.
        if (written.cancelled) throw new ServerError("unconfirmed","Push를 멈췄습니다. 그 전에 원격에 도착했을 수도 있습니다. 네트워크를 확인한 뒤 Fetch로 원격의 상태를 확인하세요.",{output:written.output,remote:null});
        if (written.code !== 0) {
            // A refusal of the remote, or something on this computer that stopped the push before anything was sent.
            const clear = mark ? mark[0] === "!" && !mark.includes("[remote failure]") : written.code === 1;
            // The remote may still be working on what it received. Asking again is safe, sending again is not.
            let now: string | undefined;
            for (let tries = 0; tries < (clear ? 1 : 4) && now !== here; tries++) {
                if (tries) await delay(1000);
                now = await remoteCommit(repo,address,target).catch(() => undefined);
            }
            if (now !== here) {
                // Only the answer of the remote says what is there now.
                if (!clear || now === undefined)
                    throw new ServerError("unconfirmed","push가 끝나지 않았고 결과를 알 수 없습니다. 원격 상태를 확인한 뒤 다시 결정하세요.",{output:written.output,remote:now ?? null});
                const since = now === there ? "원격은 그대로입니다."
                    : now === "" ? "그 사이 원격 브랜치가 삭제되었습니다." : "그 사이 원격 브랜치가 다른 커밋으로 바뀌었습니다.";
                throw refused("push-refused","push가 거절되었습니다. " + since,written);
            }
        }
        const note = request.upstream ? await follow(repo,now.branch,remote,ref) : undefined;
        // Without the mark the user is only asked again.
        if (request.upstream && !note && target !== now.branch) await write(repo,["config","--replace-all",...meantFor(now.branch,{remote,merge:ref})]);
        return {state:"done",head:here,branch:target,...(written.code === 0 ? note ? {note} : {} : {note:note ? "연결이 끊겼지만 원격에 반영된 것을 확인했습니다. " + note : "answer-lost"})};
    },{...reason,...(lost ? {confirm:{field:"rewrite",message:`원격 ${remote}/${target}의 이력을 다시 씁니다. 원격에만 있는 커밋 ${lost.total}개가 그 브랜치에서 사라집니다.`}} : {})});
}
/** After a lost answer: does the remote have the commit? Sends nothing. */
export async function pushed(repo: Repository, request: Of<"push">, seen: Record<string,string>): Promise<Outcome | undefined> {
    const there = await remoteCommit(repo,await pushAddress(repo,request.remote),request.target).catch(() => undefined);
    return there && there === seen.head ? {state:"done",head:there,branch:request.target} : undefined;
}
