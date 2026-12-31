import { wasTold } from "../app/errors";
import { withParticle } from "../app/particle";
import { button, checkbox, field, form, h, iconButton, input, select, setButton } from "../ui";
import type { References, RepositorySummary, Status } from "../../src/git/domain/model";
import type { Send } from "../app/contract";
import { otherBranch, pullWays } from "./branch-actions";
import { isCancelled, type Target } from "./folder";
import type { Git } from "./git";
import { operations } from "./words";

/** Fetch, pull and push. */
export class Remotes {
    private readonly fetchButton = button("Fetch",() => this.chooseFetch(),{kind:"quiet",icon:"refresh"});
    /** Has a place of its own, because any other result replaces the message. */
    private readonly cancelButton = button("",() => this.cancel(),{kind:"quiet"});
    private readonly pullButton = button("Pull",() => this.pull(),{kind:"quiet",icon:"down"});
    private readonly pushButton = button("Push",() => this.push(),{kind:"quiet",icon:"up"});
    private readonly waysButton = iconButton("open","Pull 방식 선택",() => this.git.menu(this.waysButton,pullWays.map(({value,label}) =>
        ({label,run:() => void this.pull(value)}))));
    readonly buttons = [this.fetchButton,this.pullButton,this.waysButton,this.pushButton,this.cancelButton];
    /** Quick pushes still asking the remote what is there, by checkout. Nothing was sent yet. */
    private readonly asking = new Map<string,AbortController>();
    constructor(private readonly git: Git) {
        for (const tool of [this.fetchButton,this.pullButton,this.pushButton]) tool.classList.add("git-tool");
        this.waysButton.classList.add("git-ways");
        this.waysButton.setAttribute("aria-haspopup","menu");
    }

    draw() {
        const {folder} = this.git, {status,refs} = folder, fetches = folder.waits("fetch"), fetching = fetches.size > 0, pushing = folder.waits("push").size > 0 || (folder.checkout !== undefined && this.asking.has(folder.checkout));
        const stopped = folder.blocked || (folder.busy ? "다른 변경을 처리하는 중입니다." : "");
        const none = refs && !refs.remoteNames.length ? "연결된 원격 저장소가 없습니다. 터미널에서 git remote add origin <주소>를 실행해 연결하세요." : refs ? "" : "브랜치를 아직 읽지 못했습니다.";
        const waits = fetching ? "가져오는 중입니다." : "";
        const pull = status?.operation ? "진행 중인 작업을 먼저 끝내세요." : status?.upstream ? this.target.follows ? "" : `이 브랜치는 원격이 아니라 이 컴퓨터의 ${status.upstream} 브랜치를 따라갑니다. 브랜치 목록에서 병합하세요.` : "현재 브랜치가 따라가는 원격 브랜치가 없습니다.";
        const push = !status?.head ? "커밋이 아직 없습니다." : status.detached ? "브랜치에 있을 때만 보낼 수 있습니다." : "";
        setButton(this.fetchButton,{blocked:stopped || none || waits});
        for (const button of [this.pullButton,this.waysButton]) setButton(button,{blocked:stopped || none || waits || pull});
        setButton(this.pushButton,{blocked:stopped || none || push});
        this.cancelButton.hidden = !fetching && !pushing;
        setButton(this.cancelButton,{label:pushing ? "Push 취소" : [...fetches.values()].join(", ") + " 가져오기 취소"});
    }
    /** The remote and the branch there that belong to the present branch. */
    private get target() { return this.targetOf(this.git.folder.status,this.git.folder.refs); }
    private targetOf(status: Status | undefined, refs: References | undefined) {
        const names = refs?.remoteNames ?? [], up = status?.upstream ?? "";
        const remote = [...names].sort((a,b) => b.length - a.length).find(n => up.startsWith(n + "/"));
        return {follows:!!remote,remote:remote ?? (names.includes("origin") ? "origin" : names[0]),
            branch:remote ? up.slice(remote.length + 1) : status?.branch ?? ""};
    }
    /** Where a push goes. The user can have told Git to send to another remote than the one that a branch follows, such as an own copy of the project. */
    private placeOf(status: Status, refs: References | undefined, standIn: RepositorySummary["standIn"]) {
        const target = this.targetOf(status,refs), {pushRemote,branch = ""} = status;
        return !pushRemote || pushRemote === target.remote ? target : {follows:false,remote:pushRemote,branch:this.isStandIn(status,standIn) ? target.branch : branch};
    }
    private async cancel(target?: Target): Promise<boolean> {
        const {app,folder} = this.git, project = target?.project ?? folder.scope.project, checkout = target?.checkout ?? folder.checkout;
        const pushes = folder.waits("push",checkout), ids = [...(pushes.size ? pushes : folder.waits("fetch",checkout)).keys()];
        if (checkout && !pushes.size && this.asking.has(checkout)) { this.asking.get(checkout)!.abort(); return true; }
        if (!ids.length) return true;
        const stop = async (send: Send, requestId: string) => {
            // The server may not have begun with it yet, and then has nothing to stop.
            while (folder.isWaiting(requestId)) {
                const {stopped} = await send<{stopped: boolean}>("gitCancel",{project,requestId});
                if (stopped) return;
                await new Promise(done => setTimeout(done,200));
            }
        };
        // The end of the work says that it was cancelled.
        const done = () => undefined;
        const run = (send: Send) => Promise.all(ids.map(id => stop(send,id)));
        try { await app.change({about:pushes.size ? "Push 취소" : "가져오기 취소",of:{project},shown:() => project === folder.scope.project && checkout === folder.checkout,done,run}); return true; }
        catch (error) { this.git.failed(error,target); return false; }
    }
    private chooseFetch() {
        const names = this.git.folder.refs?.remoteNames ?? [];
        if (names.length < 2) {
            void this.fetch();
            return;
        }
        this.git.menu(this.fetchButton,[...names.map(name => ({label:name,run:() => void this.fetch(name)})),
            {label:"모든 원격",run:() => void this.fetchAll(names)}]);
    }
    private async fetchAll(names: string[]) {
        const target = this.git.folder.target();
        const end = this.git.message.progress(names.join(", ") + "에서 가져오는 중…");
        try {
            await this.git.runAll(names.map(remote => ({request:{kind:"fetch",remote},seen:{}})),{
                target,
                done:"모든 원격의 브랜치를 새로 읽었습니다: " + names.join(", "),
                missed:left => "완료를 확인하지 못한 원격: " + left.flatMap(r => r.kind === "fetch" ? [r.remote] : []).join(", "),
            });
        } finally { end(); }
    }
    private async fetch(remote = this.target.remote, target = this.git.folder.target()) {
        if (!remote) return false;
        const end = !target || this.git.folder.isShown(target) ? this.git.message.progress(remote + "에서 가져오는 중…") : undefined;
        try { return await this.git.run({kind:"fetch",remote},{},`${remote}의 브랜치를 새로 읽었습니다.`,target); }
        finally { end?.(); }
    }
    /** Pull is what it does: first fetch, then a merge or rebase that is looked at before it runs. */
    private async pull(way?: string, seen = this.git.folder.status, {follows,remote} = this.target, target = this.git.folder.target()) {
        const {folder,branchActions} = this.git, upstream = seen?.upstream;
        if (!target || !seen || !upstream || !follows || !remote || seen.operation || folder.locked(seen) || folder.isBusy(target) || folder.waits("fetch",target.checkout).size > 0) return;
        const end = folder.isShown(target) ? this.git.message.progress(remote + "에서 가져오는 중…") : undefined;
        let now: Status | undefined;
        try {
            ({value:now} = await folder.change("Pull",() => undefined,async (send,at) => {
                await folder.runStep({request:{kind:"fetch",remote},seen:{}},send,at);
                return send<Status>("gitStatus",at);
            },undefined,target));
        } catch (error) {
            if (wasTold(error)) return;
            if (isCancelled(error)) this.git.tell(target,"Pull","가져오기를 취소했습니다.",{kind:"info",open:false});
            else this.git.failed(error,target,"Pull");
            return;
        } finally {
            end?.();
            await folder.poll(target);
        }
        // The remote branch belongs to the branch that was shown, and to no other.
        if (now.branch !== seen.branch || now.upstream !== upstream) this.git.tell(target,"Pull",`가져오는 동안 현재 브랜치가 바뀌어 합치지 않았습니다. ${now.branch || "지금 상태"}에서 받으려면 Pull을 다시 누르세요.`);
        // Without a commit of its own a branch is never ahead or behind, whatever the remote has.
        else if (now.head && now.behind === undefined) this.git.tell(target,"Pull",`원격에 ${upstream} 브랜치가 없어 받을 것이 없습니다. Push하면 다시 만들어집니다.`);
        else if (now.behind === 0) this.git.tell(target,"Pull","이미 최신입니다.",{kind:"info",open:false});
        else await branchActions.merge("refs/remotes/" + upstream,upstream,now,way,{target});
    }
    private async push() {
        const {folder} = this.git, repoTarget = folder.target(), seen = folder.status, refs = folder.refs;
        if (!repoTarget || !seen || !refs) return;
        const standIn = folder.repositories.find(r => r.checkout === repoTarget.checkout)?.standIn, here = this.git.choices.now("folder");
        // An agent or a terminal may have turned to another branch since, with another place on the remote.
        const status = await folder.hold(() => folder.now(repoTarget),repoTarget).catch(error => { this.git.failed(error,repoTarget,"Push"); return undefined; });
        if (!status) return;
        const dest = this.placeOf(status,refs,standIn);
        if (!status.branch) return this.git.tell(repoTarget,"Push","그 사이 브랜치가 없는 상태로 바뀌어 보내지 않았습니다. 브랜치로 전환한 뒤 Push를 다시 누르세요.");
        // Git lets a new branch follow the one that it began at. Whether the work belongs there is for the user to say.
        if (dest.follows && dest.branch !== status.branch && !this.isStandIn(status,standIn) && !status.meant) return this.send(seen,status,{...dest,branch:status.branch},{followed:dest.branch,refs,target:repoTarget});
        // Both sides have commits of their own. Usually the user wants to have both, and only after an amend or a rebase the own ones instead.
        if (!dest.follows || !status.ahead || !status.behind) return this.send(seen,status,dest,{refs,target:repoTarget});
        const {remote,branch} = dest;
        if (status.operation) { this.git.tell(repoTarget,"Push",`${operations[status.operation.kind]} 작업이 진행 중이고 ${remote}/${branch}에 내 브랜치에 없는 커밋이 ${status.behind}개 있어 Pull로 합칠 수 없습니다. 진행 중인 작업을 먼저 끝낸 뒤 다시 시도하세요.`); return; }
        if (!here() || !folder.isShown(repoTarget)) { this.git.tell(repoTarget,"Push","원격에 새 커밋이 있어 확인이 필요하므로 보내지 않았습니다. Git 화면에서 확인한 뒤 Push를 다시 누르세요."); return; }
        const way = select([{value:"pull",label:"Pull로 받아 합친 뒤 다시 Push (권장)"},{value:"replace",label:`원격의 커밋 ${status.behind}개를 지우고 내 커밋으로 바꾸기`}]);
        return form({title:"원격에 새 커밋이 있습니다",about:"",action:"계속",body:[h("p",{},`${remote}/${branch}에 내 브랜치에 없는 커밋이 ${status.behind}개 있습니다.`),field("방법",way).root],
            failed:error => { this.git.failed(error,repoTarget,"Push"); return undefined; },submit:async () => undefined})
            .then(agreed => {
                if (!agreed || !here()) return;
                if (way.value !== "pull") return this.send(seen,status,dest,{refs,target:repoTarget});
                const live = folder.isAt(repoTarget) ? folder.status : undefined;
                const current = live && live !== seen && live.stamp !== seen.stamp ? live : status;
                if (current.operation) { this.git.tell(repoTarget,"Push",`${operations[current.operation.kind]} 작업이 진행 중이라 Pull로 합칠 수 없습니다. 진행 중인 작업을 먼저 끝낸 뒤 다시 시도하세요.`); return; }
                if (folder.waits("fetch",repoTarget.checkout).size > 0) { this.git.tell(repoTarget,"Push","가져오는 중이라 지금 Pull할 수 없습니다. 끝난 뒤 다시 시도하세요.",{kind:"info",open:false}); return; }
                if (current.untrusted) { this.git.tell(repoTarget,"Push","허용하지 않은 설정이나 훅이 있어 Pull할 수 없습니다. 먼저 허용한 뒤 다시 시도하세요."); return; }
                if (folder.locked(current) || folder.isBusy(repoTarget)) { this.git.tell(repoTarget,"Push","다른 Git 작업이 진행 중이라 지금 Pull할 수 없습니다. 끝난 뒤 다시 시도하세요.",{kind:"info",open:false}); return; }
                if (!current.upstream || current.branch !== status.branch || current.upstream !== status.upstream) { this.git.tell(repoTarget,"Push","그 사이 브랜치나 원격 연결이 바뀌어 Pull할 수 없습니다. 현재 상태를 확인한 뒤 다시 시도하세요."); return; }
                return this.pull(undefined,current,dest,repoTarget);
            });
    }
    /** CCC gave the branch its name itself. The user only knows the one that it stands for. */
    private isStandIn({branch,upstream}: Status, own: RepositorySummary["standIn"]) {
        return own?.branch === branch && own.upstream === upstream;
    }
    /** `seen`: what the panel showed when the user pressed. `status`: what the target was chosen for.
     *  `followed`: the branch follows this one of another name on the remote, and the user has not said yet which of both is meant. */
    private async send(seen: Status, status: Status, {remote,branch}: Remotes["target"], {followed,refs,target:repoTarget}: {followed?: string; refs: References; target: Target}) {
        const where = select(refs.remoteNames.map(value => ({value,label:value})),{value:remote}), target = input({value:branch,code:true,max:250});
        const either = followed ? select([{value:branch,label:`${remote}/${branch} (같은 이름)`},{value:followed,label:`${remote}/${followed} (지금 따라가는 브랜치)`}]) : undefined;
        const {upstream} = status;
        let follow = !upstream || !!followed;
        const {message} = this.git, waits = `${remote}에 보내는 중… 원격이 답할 때까지 기다립니다.`, stop = new AbortController();
        const quick = !followed && !!upstream && (upstream === remote + "/" + branch || status.pushRemote === remote && refs.remotes.some(known => known.name === remote + "/" + branch));
        let ran = false;
        const clearAsking = () => { if (this.asking.get(repoTarget.checkout) === stop) this.asking.delete(repoTarget.checkout); };
        if (quick) this.asking.set(repoTarget.checkout,stop);
        const end = quick && this.git.folder.isShown(repoTarget) ? message.progress(waits) : undefined;
        await this.git.ask({
            target:repoTarget,
            before:status,
            what:"Push",
            signal:stop.signal,
            started:() => { ran = true; clearAsking(); },
            far:{says:waits,label:"Push 취소",stop:() => this.cancel(repoTarget)},
            // A branch that is new there gets its name from the user.
            quick,
            says:(_outcome,preview) => {
                const count = preview?.facts.commitCount, place = preview?.facts.target ?? `${where.value}/${target.value.trim()}`;
                return {text:count ? `커밋 ${count}개를 ${place}에 보냈습니다.` : `${place}에 보냈습니다.`};
            },
            title:"Push",
            action:"Push",
            shown:{ids:{head:seen.head,branch:seen.branch}},
            over:({ids}) => otherBranch(ids,status,"보내지","Push를"),
            request:() => target.value.trim() ? {kind:"push",remote:where.value,target:target.value.trim(),...(follow ? {upstream:true} : {})} : undefined,
            fields:refresh => {
                // The remote is known already. The name is what the user came for, and Enter there sends.
                (either ?? target).autofocus = true;
                target.addEventListener("input",refresh);
                where.addEventListener("change",refresh);
                either?.addEventListener("change",() => {
                    where.value = remote!;
                    target.value = either.value;
                    refresh();
                });
                return [...(either ? [h("p",{},`${branch} 브랜치는 이름이 다른 ${withParticle(upstream!,"을","를")} 따라갑니다. 어디로 보낼지 고르세요.`),field("보낼 곳",either).root] : []),field("원격",where).root,field("원격 브랜치",target).root,checkbox("이 원격 브랜치를 계속 사용",{checked:follow,onchange(checked) {
                    follow = checked;
                    refresh();
                }})];
            },
        }).finally(clearAsking);
        end?.();
        this.git.held(() => this.draw());
        if (!ran && stop.signal.aborted) this.git.tell(repoTarget,"Push","Push를 취소했습니다. 보낸 내용은 없습니다.",{kind:"info",open:false});
    }
}
