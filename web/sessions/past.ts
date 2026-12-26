import { RequestError, type App } from "../app/contract";
import { folderName } from "../app/dom";
import { ownText, register } from "../app/errors";
import { failure } from "../app/failure";
import { page } from "../app/page";
import type { Project } from "../app/store";
import { button, h, loading, row, time } from "../ui";
import { toolMark } from "./parts/session";
import { toolName } from "./parts/state";
import { startSession } from "./start";
import { archiveTalk, inApp, showInApp } from "./talk-archive";

/** A conversation that a CLI keeps. `open`: its CLI has it open now, in CCC or not. `app`: only its desktop app opens it. */
export interface FoundTalk { id: string; at: number; title?: string; runtime: string; environment: string; profile: string; open?: true; archived?: true; app?: true }
/** One of a folder of the project. */
interface Talk extends FoundTalk { checkout: string }
interface Answer { talks: Talk[]; incomplete: boolean }

register("past",{
    "conversation-gone":"이 대화의 기록이 더 이상 없습니다. 목록을 다시 읽었습니다.",
    "conversation-open":"이 대화는 다른 곳에서 이미 열려 있습니다. 거기서 계속하거나 먼저 종료하세요.",
});
const first = 8;
const placeText = ({environment,profile}: Talk) => environment === "docker" ? "Docker" + (profile === "default" ? "" : " · " + profile) : "";

/** Another terminal may have it open. Where its CLI does not tell, only the user knows. */
async function isWanted(app: App, project: Project, talk: Talk) {
    const other = !talk.open && page().store.sessions(project.id).find(s => s.source === "external" && s.state === "running" && s.refs.runtime === talk.runtime
        && s.refs.environment === talk.environment && s.refs.profile === talk.profile && s.refs.cwdRef === talk.checkout);
    return !other || await app.confirm({title:"다른 터미널에서 이 대화를 쓰고 있지 않나요?",
        text:"다른 터미널에서 " + toolName(talk.runtime) + "가 실행 중입니다. 같은 대화를 두 곳에서 이어가면 기록이 섞일 수 있습니다.",action:"이어가기"});
}
/** Opens it in a new session. False if that failed, which the user has been told. */
export async function continueTalk(app: App, project: Project, talk: Talk) {
    if (talk.app) return showInApp(app,talk);
    if (!await isWanted(app,project,talk)) return true;
    const {runtime,environment,profile,checkout} = talk, scope = {project:project.id,checkout,...(environment === "docker" ? {profile} : {})};
    const why = (error: unknown) => error instanceof RequestError && error.kind !== "defect" ? ownText(error,"past") : undefined;
    try {
        const {value:opened,told} = await app.change({about:"‘" + (talk.title ?? toolName(runtime)) + "’ 대화 이어가기",of:scope,why,
            done:value => value && "새 세션에서 열었습니다. 왼쪽 목록에서 고르세요.",
            run:startSession({project:project.id,checkout,environment,runtime,profile,conversation:talk.id})});
        if (opened && !told) app.select({project:opened.project,session:opened.id});
        return true;
    } catch (error) {
        app.failed(error,{scope,why:why(error)});
        return false;
    }
}

/** Conversations of a project from before, also those that began outside of CCC. Read when somebody looks, and never kept. */
export function createPast(app: App) {
    const {store,connection} = page(), root = h("section",{class:"past",hidden:true});
    let project: Project | undefined, answer: Answer | undefined, all = false, old = false, busy = false, asked = "", turn = 0;

    async function read(of: Project) {
        const mine = ++turn;
        try {
            const next = await connection.request<Answer>("conversationList",{project:of.id});
            if (mine !== turn) return;
            answer = next;
            draw();
        } catch (error) {
            if (mine !== turn) return;
            asked = "";
            root.hidden = false;
            root.replaceChildren(h("h2",{},"지난 대화"),failure(app,error,{again:() => show(of)}) ?? "");
        }
    }
    async function resume(talk: Talk) {
        const of = project!;
        if (busy) return;
        busy = true;
        try { if (!await continueTalk(app,of,talk)) void read(of); } finally { busy = false; }
    }
    async function archive(talk: Talk) {
        if (await archiveTalk(app,talk,{project:project!.id,checkout:talk.checkout})) await read(project!);
    }
    function draw() {
        if (!project || !answer) return;
        const {incomplete} = answer, talks = answer.talks.filter(t => !t.archived), put = answer.talks.filter(t => t.archived), several = project.checkouts.length > 1;
        root.hidden = !answer.talks.length && !incomplete;
        const folder = (id: string) => several && folderName(project!.checkouts.find(c => c.id === id)?.path ?? "");
        const rowOf = (talk: Talk) => row({lead:toolMark(talk.runtime),title:talk.title ?? "이름 없는 대화",
            tip:talk.app ? inApp(talk.runtime) : "새 세션에서 이어가기",data:{talk:talk.id},
            detail:h("span",{},[toolName(talk.runtime),talk.app && "앱",placeText(talk),folder(talk.checkout)].filter(Boolean).join(" · ") + " · ",talk.open ? "다른 곳에서 실행 중" : time(talk.at)),
            open:() => resume(talk),actions:[button(talk.archived ? "보관 해제" : "보관",() => archive(talk),{kind:"quiet"})]});
        const rows = (all ? talks : talks.slice(0,first)).map(rowOf);
        root.replaceChildren(h("h2",{},"지난 대화"),...(incomplete ? [h("p",{class:"ui-quiet"},"일부 기록을 읽지 못해 빠진 대화가 있을 수 있습니다.")] : []),...rows,
            ...(!all && talks.length > first ? [button("모두 보기 " + talks.length,() => { all = true; draw(); },{kind:"quiet"})] : []),
            ...(put.length ? [button((old ? "보관한 대화 접기 " : "보관한 대화 보기 ") + put.length,() => { old = !old; draw(); },{kind:"quiet"}),...(old ? put.map(rowOf) : [])] : []));
    }
    function show(next: Project) {
        // A session that began or ended since has changed the list.
        const now = JSON.stringify([next.id,next.checkouts,store.sessions(next.id).map(s => [s.id,s.state])]);
        if (next.id !== project?.id) {
            answer = undefined;
            all = old = false;
            root.hidden = false;
            root.replaceChildren(h("h2",{},"지난 대화"),loading("지난 대화를 찾는 중입니다."));
        }
        project = next;
        if (now === asked) return;
        asked = now;
        void read(next);
    }
    return {root,show,dispose() { turn++; }};
}
