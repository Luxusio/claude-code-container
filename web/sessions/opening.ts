import type { App } from "../app/contract";
import { page } from "../app/page";
import type { FoundTalk } from "./past";
import { talkName } from "./parts/state";

let last: object | undefined, starting: FoundTalk | undefined;
const visits = () => { try { return page().store.visits?.() ?? 0; } catch { return 0; } };

/** The user pressed something that leads elsewhere. The answer tells whether they have pressed something else since then, which is
 *  what they want now. Nothing opens for the earlier press unless its session was asked for already. */
export function wish() {
    const mine = {}, before = visits();
    last = mine;
    return () => last !== mine || visits() !== before;
}
/** Whether the session of a conversation is on its way. No second one starts beside it, and who pressed another conversation hears why. */
export function isStarting(app: App, talk: FoundTalk) {
    if (!starting) return false;
    if (starting.id !== talk.id) app.say("‘" + talkName(starting) + "’ 대화를 여는 중입니다. 열린 뒤에 ‘" + talkName(talk) + "’ 대화를 다시 누르세요.");
    return true;
}
/** Nothing awaits between the question above and this. */
export async function starts<T>(talk: FoundTalk, run: () => Promise<T>) {
    starting = talk;
    try { return await run(); } finally { starting = undefined; }
}
