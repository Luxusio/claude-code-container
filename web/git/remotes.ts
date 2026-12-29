import { withParticle } from "../app/particle";
import { button, checkbox, field, form, h, iconButton, input, select, setButton } from "../ui";
import type { Status } from "../../src/git/domain/model";
import type { Send } from "../app/contract";
import { otherBranch, pullWays } from "./branch-actions";
import type { Git } from "./git";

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
    /** A push that still asks the remote what is there. Nothing was sent yet. */
    private asking?: {checkout?: string; stop: AbortController};
    constructor(private readonly git: Git) {
        for (const tool of [this.fetchButton,this.pullButton,this.pushButton]) tool.classList.add("git-tool");
        this.waysButton.classList.add("git-ways");
        this.waysButton.setAttribute("aria-haspopup","menu");
    }

    draw() {
        const {folder} = this.git, {status,refs} = folder, fetches = folder.waits("fetch"), fetching = fetches.size > 0, pushing = folder.waits("push").size > 0 || !!this.asking && this.asking.checkout === folder.checkout;
        const stopped = folder.blocked || (folder.busy ? "다른 변경을 처리하는 중입니다." : "");
        const none = refs && !refs.remoteNames.length ? "연결된 원격 저장소가 없습니다. 터미널에서 git remote add origin <주소>를 실행해 연결하세요." : refs ? "" : "브랜치를 아직 읽지 못했습니다.";
        const waits = fetching ? "가져오는 중입니다." : "";
        const pull = status?.operation ? "진행 중인 작업을 먼저 끝내세요." : status?.upstream ? this.target.follows ? status.ahead === undefined ? this.missing(status.upstream) : "" : `이 브랜치는 원격이 아니라 이 컴퓨터의 ${status.upstream} 브랜치를 따라갑니다. 브랜치 목록에서 병합하세요.` : "현재 브랜치가 따라가는 원격 브랜치가 없습니다.";
        const push = !status?.head ? "커밋이 아직 없습니다." : status.detached ? "브랜치에 있을 때만 보낼 수 있습니다." : "";
        setButton(this.fetchButton,{blocked:stopped || none || waits});
        for (const button of [this.pullButton,this.waysButton]) setButton(button,{blocked:stopped || none || waits || pull});
        setButton(this.pushButton,{blocked:stopped || none || push});
        this.cancelButton.hidden = !fetching && !pushing;
        setButton(this.cancelButton,{label:pushing ? "Push 취소" : [...fetches.values()].join(", ") + " 가져오기 취소"});
    }
    /** Nothing is known to be there, for example because a colleague has deleted it. */
    private missing(upstream: string) {
        return `원격에 ${upstream} 브랜치가 없습니다. Push하면 다시 만들어집니다. 그 사이 원격에 생겼다면 Fetch로 먼저 읽으세요.`;
    }
    /** The remote and the branch there that belong to the present branch. */
    private get target() {
        const names = this.git.folder.refs?.remoteNames ?? [], up = this.git.folder.status?.upstream ?? "";
        const remote = [...names].sort((a,b) => b.length - a.length).find(n => up.startsWith(n + "/"));
        return {follows:!!remote,remote:remote ?? (names.includes("origin") ? "origin" : names[0]),
            branch:remote ? up.slice(remote.length + 1) : this.git.folder.status?.branch ?? ""};
    }
    /** Where a push goes. The user can have told Git to send to another remote than the one that a branch follows, such as an own copy of the project. */
    private get place() {
        const {target} = this, {pushRemote,branch = ""} = this.git.folder.status ?? {};
        return !pushRemote || pushRemote === target.remote ? target : {follows:false,remote:pushRemote,branch:this.isStandIn(this.git.folder.status!) ? target.branch : branch};
    }
    private async cancel() {
        const {app,folder} = this.git, {project} = folder.scope, pushes = folder.waits("push"), ids = [...(pushes.size ? pushes : folder.waits("fetch")).keys()];
        if (this.asking && !pushes.size) return this.asking.stop.abort();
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
        try { await app.change({about:pushes.size ? "Push 취소" : "가져오기 취소",of:{project},done,run}); }
        catch (error) { this.git.failed(error); }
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
        const end = this.git.message.progress(names.join(", ") + "에서 가져오는 중…");
        try {
            await this.git.runAll(names.map(remote => ({request:{kind:"fetch",remote},seen:{}})),{
                done:"모든 원격의 브랜치를 새로 읽었습니다: " + names.join(", "),
                missed:left => "완료를 확인하지 못한 원격: " + left.flatMap(r => r.kind === "fetch" ? [r.remote] : []).join(", "),
            });
        } finally { end(); }
    }
    private async fetch(remote = this.target.remote) {
        if (!remote) return false;
        const end = this.git.message.progress(remote + "에서 가져오는 중…");
        try { return await this.git.run({kind:"fetch",remote},{},`${remote}의 브랜치를 새로 읽었습니다.`); }
        finally { end(); }
    }
    /** Pull is what it does: first fetch, then a merge or rebase that is looked at before it runs. */
    private async pull(way?: string, seen = this.git.folder.status!, {remote} = this.target) {
        const {folder,branchActions,message} = this.git, upstream = seen.upstream!, here = this.git.choices.now("folder");
        if (!await this.fetch(remote) || !here()) return;
        const now = await folder.now().catch(error => { this.git.failed(error); return undefined; });
        if (!now || !here()) return;
        // The remote branch belongs to the branch that was shown, and to no other.
        if (now.branch !== seen.branch || now.upstream !== upstream) message.say(`가져오는 동안 현재 브랜치가 바뀌어 합치지 않았습니다. ${now.branch || "지금 상태"}에서 받으려면 Pull을 다시 누르세요.`,{kind:"state"});
        else if (now.behind === undefined) message.say(this.missing(upstream),{kind:"state"});
        else if (now.behind === 0) message.say("이미 최신입니다.");
        else await branchActions.merge("refs/remotes/" + upstream,upstream,now,way);
    }
    private async push() {
        const {folder,message} = this.git, seen = folder.status!, here = this.git.choices.now("folder");
        // An agent or a terminal may have turned to another branch since, with another place on the remote.
        await folder.hold(() => folder.poll());
        if (!here()) return;
        const status = folder.status!, target = this.place;
        if (!status.branch) return message.say("그 사이 브랜치가 없는 상태로 바뀌어 보내지 않았습니다. 브랜치로 전환한 뒤 Push를 다시 누르세요.",{kind:"state"});
        // Git lets a new branch follow the one that it began at. Whether the work belongs there is for the user to say.
        if (target.follows && target.branch !== status.branch && !this.isStandIn(status) && !status.meant) return this.send(seen,status,{...target,branch:status.branch},target.branch);
        // Both sides have commits of their own. Usually the user wants to have both, and only after an amend or a rebase the own ones instead.
        if (!target.follows || !status.ahead || !status.behind) return this.send(seen,status,target);
        const way = select([{value:"pull",label:"Pull로 받아 합친 뒤 다시 Push (권장)"},{value:"replace",label:`원격의 커밋 ${status.behind}개를 지우고 내 커밋으로 바꾸기`}]);
        const {remote,branch} = target;
        return form({title:"원격에 새 커밋이 있습니다",about:"",action:"계속",body:[h("p",{},`${remote}/${branch}에 내 브랜치에 없는 커밋이 ${status.behind}개 있습니다.`),field("방법",way).root],
            failed:error => { this.git.failed(error); return undefined; },submit:async () => undefined})
            .then(agreed => { if (agreed && here()) return way.value === "pull" ? this.pull(undefined,status,target) : this.send(seen,status,target); });
    }
    /** CCC gave the branch its name itself. The user only knows the one that it stands for. */
    private isStandIn({branch,upstream}: Status) {
        const {repositories,checkout} = this.git.folder, own = repositories.find(r => r.checkout === checkout)?.standIn;
        return own?.branch === branch && own.upstream === upstream;
    }
    /** `seen`: what the panel showed when the user pressed. `status`: what the target was chosen for.
     *  `followed`: the branch follows this one of another name on the remote, and the user has not said yet which of both is meant. */
    private async send(seen: Status, status: Status, {remote,branch}: Remotes["target"], followed?: string) {
        const {refs} = this.git.folder;
        const where = select(refs!.remoteNames.map(value => ({value,label:value})),{value:remote}), target = input({value:branch,code:true,max:250});
        const either = followed ? select([{value:branch,label:`${remote}/${branch} (같은 이름)`},{value:followed,label:`${remote}/${followed} (지금 따라가는 브랜치)`}]) : undefined;
        const {upstream} = status, ahead = () => upstream === where.value + "/" + target.value.trim() && status.ahead;
        let follow = !upstream || !!followed;
        const {message,folder} = this.git, waits = `${remote}에 보내는 중… 원격이 답할 때까지 기다립니다.`, asking = {checkout:folder.checkout,stop:new AbortController()};
        const quick = !!upstream && (upstream === remote + "/" + branch || status.pushRemote === remote && refs!.remotes.some(known => known.name === remote + "/" + branch));
        this.asking = quick ? asking : undefined;
        const end = quick ? message.progress(waits) : undefined;
        await this.git.ask({
            signal:asking.stop.signal,
            far:{says:waits,label:"Push 취소",stop:() => this.cancel()},
            // A branch that is new there gets its name from the user.
            quick,
            says:() => ({text:ahead() ? `커밋 ${ahead()}개를 ${where.value}/${target.value.trim()}에 보냈습니다.` : `${where.value}/${target.value.trim()}에 보냈습니다.`}),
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
        }).finally(() => { if (this.asking === asking) this.asking = undefined; });
        end?.();
        this.git.held(() => this.draw());
        if (asking.stop.signal.aborted && folder.checkout === asking.checkout) message.say("Push를 취소했습니다. 보낸 내용은 없습니다.");
    }
}
