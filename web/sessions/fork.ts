import type { App } from "../app/contract";
import { explain } from "../app/errors";
import type { Session } from "../app/store";
import { button, effects, form, h, notice } from "../ui";
import { runtimes } from "./parts/state";
import { samePlace, whyNot } from "./resume";
import { startSession, undecided } from "./start";

/** Why the conversation cannot be copied. Empty if it can. */
export function forkBlocked({fork,refs,state}: Session) {
    if (fork === "unsupported") return runtimes[refs.runtime] + "에는 대화를 복사해 새 세션으로 여는 문서화된 명령이 없습니다.";
    if (fork === "unknown" && state !== "running") return "이 세션의 CLI가 대화를 알려 주지 않아 복사할 대화를 알 수 없습니다.";
    if (fork === "unknown") return "CLI가 아직 대화를 알려 주지 않았습니다. 첫 메시지를 보낸 뒤 포크할 수 있습니다.";
    return "";
}
/** Copies the conversation into a new session beside the original. Pressing again after a lost answer repeats the same request. */
export async function forkSession(app: App, session: Session) {
    let start = startSession({...samePlace(session),forkOf:session.id}), made: Session | undefined;
    const copy = button("새 작업 사본 만들기",() => {
        copy.closest("dialog")?.close();
        app.open("repositories",{project:session.project,checkout:session.refs.cwdRef});
    });
    const accepted = await form({title:"세션을 포크할까요?",action:"포크",body:[
        h("p",{},"지금까지의 대화를 복사한 새 세션을 이 세션 아래에 엽니다. 원래 세션은 그대로 계속됩니다."),
        effects([{text:"두 세션이 같은 폴더에서 일합니다. 같은 파일을 함께 바꾸면 서로의 변경을 덮어쓸 수 있습니다.",tone:"wait"},
            {text:"따로 일하게 하려면 새 작업 사본을 만들고 거기서 새 세션을 시작하세요. 이 대화는 옮겨지지 않습니다."}]),copy],
        async submit() {
            try { made = await start(); }
            catch (error) {
                if (!undecided(error)) start = startSession({...samePlace(session),forkOf:session.id});
                throw error;
            }
        },
        failed(error) {
            const shown = explain(error);
            return shown && notice({...shown,text:whyNot(session,error)});
        }});
    if (accepted && made) app.select({project:made.project,session:made.id});
}
