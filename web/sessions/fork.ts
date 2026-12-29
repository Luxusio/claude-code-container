import type { App } from "../app/contract";
import { failure } from "../app/failure";
import { load } from "../app/page";
import type { Session } from "../app/store";
import { button, effects, form, h, leaveDialog } from "../ui";
import { runtimes } from "./parts/state";
import { scopeOf } from "../app/where";
import { samePlace, whyNot } from "./resume";
import { startSession, undecided } from "./start";

/** Why the conversation cannot be copied. Empty if it can. */
export function forkBlocked({fork,refs,state}: Session) {
    if (fork === "unsupported") return runtimes[refs.runtime] + "에는 대화를 복사해 새 세션으로 여는 문서화된 명령이 없습니다.";
    if (fork === "unknown" && state !== "running") return "이 세션의 AI 도구가 대화를 알려 주지 않아 복사할 대화를 알 수 없습니다.";
    if (fork === "unknown") return "AI 도구가 아직 대화를 알려 주지 않았습니다. 첫 메시지를 보낸 뒤 포크할 수 있습니다.";
    return "";
}
/** Copies the conversation into a new session beside the original. Pressing again after a lost answer repeats the same request. */
export async function forkSession(app: App, session: Session) {
    const place = samePlace(session), start = startSession({...place,forkOf:session.id});
    let made: Session | undefined, main: ((state: {blocked: string}) => void) | undefined, last = {blocked:""};
    const docker = place.environment === "docker" ? await load(() => import("./container")) : undefined, container = docker?.containerFor(app,place,state => { last = state; main?.(state); });
    const copy = button("새 작업 사본 만들기",() => {
        if (leaveDialog(copy)) app.open("repositories",{project:session.project,checkout:session.refs.cwdRef});
    });
    const accepted = await form({title:"세션을 포크할까요?",about:session.id,action:"포크",body:[
        h("p",{},"지금까지의 대화를 복사한 새 세션을 이 세션 아래에 엽니다. 원래 세션은 그대로 계속됩니다."),
        effects([{text:"두 세션이 같은 폴더에서 일합니다. 같은 파일을 함께 바꾸면 서로의 변경을 덮어쓸 수 있습니다.",tone:"wait"},
            {text:"따로 일하게 하려면 새 작업 사본을 만들고 거기서 새 세션을 시작하세요. 이 대화는 옮겨지지 않습니다."}]),copy,container?.root ?? null],
        opened(set) { main = set; set(last); },
        prepare:container?.ensure,
        async submit() {
            try { made = await start(); }
            catch (error) { if (!undecided(error)) container?.look(); throw error; }
        },
        failed:error => docker && error === docker.said ? undefined : failure(app,error,{scope:scopeOf(session),why:whyNot(session,error)})}).finally(() => container?.end());
    if (accepted && made) app.select({project:made.project,session:made.id});
}
