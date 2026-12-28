import { setTimeout as delay } from "node:timers/promises";
import { ServerError } from "../../server/adapters/errors.js";
import type { Outcome } from "../domain/model.js";
import { commits } from "./history.js";
import { blocked, branchName, plan, refused, type Context, type Of, type Plan } from "./plan.js";
import { commitOf, digest, isAncestor, type Repository } from "./repository.js";
import { maybe, read, redact, text, write, writeWithout } from "./run.js";

const names = async (repo: Repository) => (await text(repo,["remote"])).split("\n").filter(Boolean);
async function known(repo: Repository, remote: string) {
    if (!(await names(repo)).includes(remote)) throw new ServerError("no-remote","저장소에 없는 원격입니다.");
    return remote;
}
/** Where a push would go. More than one address cannot be confirmed or checked as one step. */
async function pushAddress(repo: Repository, remote: string) {
    const list = (await text(repo,["remote","get-url","--push","--all",remote])).split("\n").filter(Boolean);
    if (list.length !== 1) throw new ServerError("several-addresses","push 주소가 여러 개인 원격입니다. 터미널에서 push하세요.");
    return list[0];
}
/** Asks the remote itself. The local copy of its branches may be old. Empty: the branch does not exist there. */
async function remoteCommit(repo: Repository, address: string, target: string) {
    const {out,code} = await read(repo,["ls-remote","--",address,"refs/heads/" + target],{timeout:60000,codes:[0,128,1],env:{GIT_ALLOW_PROTOCOL:undefined}});
    if (code !== 0) throw new ServerError("remote-unreachable","원격에 연결하지 못했습니다. 네트워크와 접근 권한을 확인하세요. 보낸 내용은 없습니다.");
    return out.toString("utf8").split("\n").map(l => l.split("\t")).find(([,ref]) => ref === "refs/heads/" + target)?.[0] ?? "";
}

/** Where a branch goes that nobody is asked about, and the branch it will be merged into. The remote says itself which one that is. */
export async function destination(repo: Repository, branch: string): Promise<{remote: string; base: string}> {
    const all = await names(repo), own = await maybe(repo,["config","--get","branch." + branch + ".remote"]);
    const remote = own && all.includes(own) ? own : all.length === 1 ? all[0] : all.includes("origin") ? "origin" : undefined;
    if (!remote) throw new ServerError("no-remote",all.length ? "원격이 여러 개라 올릴 곳을 정할 수 없습니다." : "이 저장소에는 원격이 없습니다.");
    const {out,code} = await read(repo,["ls-remote","--symref","--",await pushAddress(repo,remote),"HEAD"],{timeout:60000,codes:[0,128,1],env:{GIT_ALLOW_PROTOCOL:undefined}});
    if (code !== 0) throw new ServerError("remote-unreachable","원격에 연결하지 못했습니다. 네트워크와 접근 권한을 확인하세요. 보낸 내용은 없습니다.");
    const base = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(out.toString("utf8"))?.[1];
    if (!base) throw new ServerError("no-branch","원격의 기본 브랜치를 알 수 없습니다.");
    return {remote,base};
}

const silence = 120000;
export async function fetch({repo,signal}: Context, {remote}: Of<"fetch">): Promise<Plan> {
    await known(repo,remote);
    return plan({},{target:remote},async () => {
        const written = await write(repo,["fetch","--progress","--no-recurse-submodules","--",remote],{idle:silence,signal});
        if (written.cancelled) throw new ServerError("cancelled","가져오기를 취소했습니다.");
        if (written.code !== 0) throw refused("fetch-failed","가져오지 못했습니다. 네트워크와 접근 권한을 확인하세요.",written);
        return {state:"done"};
    });
}
/** A check of the user that must not be left out in silence, such as the upload of large files by Git LFS. */
const checksPush = ({hooks}: Repository) => hooks.list.some(({name}) => name === "pre-push");
/** Git starts the hooks and settings of a repository on this computer itself, and a session can write them, and also the address. */
const isFolder = (address: string) => /^file:/i.test(address) || !(/^[a-z][a-z0-9+.-]*:\/\//i.test(address) || /^[^/\\]{2,}:/.test(address));
export async function push({repo,now}: Context, request: Of<"push">): Promise<Plan> {
    const remote = await known(repo,request.remote), target = await branchName(repo,request.target), address = await pushAddress(repo,remote);
    const there = await remoteCommit(repo,address,target), here = now.head;
    const present = there !== "" && await commitOf(repo,there) !== undefined;
    const ahead = present && here !== "" && await isAncestor(repo,there,here);
    const [sent,lost] = here ? await Promise.all([commits(repo,[here,"--not",...(present ? [there] : ["--remotes=" + remote])]),present && !ahead ? commits(repo,[there,"--not",here]) : undefined]) : [];
    const reason = !now.branch || !here ? blocked("no-branch","커밋이 있는 브랜치로 먼저 전환하세요.") : there === here ? blocked("up-to-date","원격에 이미 이 커밋이 있습니다.")
        : request.unattended && checksPush(repo) ? blocked("not-permitted","이 저장소에는 push 전에 실행되는 프로그램(pre-push 훅)이 있습니다. 자동화는 이 프로그램을 실행하지 않으므로 직접 push하세요.")
        : request.unattended && isFolder(address) ? blocked("not-permitted","이 컴퓨터의 폴더로 보내는 원격입니다. 그 폴더의 저장소에 있는 프로그램이 실행될 수 있어 자동화는 보내지 않습니다. 직접 push하세요.")
        : there && !present ? blocked("fetch-first","원격에 아직 받지 않은 커밋이 있습니다. 먼저 Pull로 받아 합친 뒤 다시 Push하세요.") : {};
    // The panel shows no submodule, so it sends none. The check of the user for commits that are missing there stays.
    const recurse = await maybe(repo,["config","--get","push.recurseSubmodules"]);
    const submodules = !recurse || /^(no|false|off|0)$/i.test(recurse) ? "no" : "check";
    return plan({head:here,branch:now.branch,address:digest(address),remote:there},{branch:now.branch,head:here,target:remote + "/" + target,targetSha:there,fastForward:!there || ahead,
        commits:sent?.commits,commitCount:sent?.total,lost:lost?.commits,remoteUrl:redact(address)},async (): Promise<Outcome> => {
        const ref = "refs/heads/" + target;
        // The remote takes the update only while its branch is still where the user saw it.
        const written = await (request.unattended ? writeWithout : write)(repo,["push","--porcelain","--no-follow-tags","--recurse-submodules=" + submodules,
            "--force-with-lease=" + ref + ":" + there,"--",remote,here + ":" + ref]);
        const mark = written.output.split("\n").find(l => /^[ !*+\-=]\t/.test(l) && l.includes(":" + ref));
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
        if (request.upstream) {
            await write(repo,["config","--replace-all","branch." + now.branch + ".remote",remote]);
            await write(repo,["config","--replace-all","branch." + now.branch + ".merge",ref]);
        }
        return {state:"done",head:here,branch:target,...(written.code === 0 ? {} : {note:"answer-lost"})};
    },{...reason,...(lost ? {confirm:{field:"rewrite",message:`원격 ${remote}/${target}의 이력을 다시 씁니다. 원격에만 있는 커밋 ${lost.total}개가 그 브랜치에서 사라집니다.`}} : {})});
}
/** After a lost answer: does the remote have the commit? Sends nothing. */
export async function pushed(repo: Repository, request: Of<"push">, seen: Record<string,string>): Promise<Outcome | undefined> {
    const there = await remoteCommit(repo,await pushAddress(repo,request.remote),request.target).catch(() => undefined);
    return there && there === seen.head ? {state:"done",head:there,branch:request.target} : undefined;
}
