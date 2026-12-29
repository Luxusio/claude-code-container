import type { App } from "../app/contract";
import { page } from "../app/page";
import type { FoundTalk } from "./past";
import { talkName } from "./parts/state";

let last: object | undefined, starting: {talk: FoundTalk; renew?: () => void} | undefined;
const visits = () => page().store.visits();

/** The user pressed something that leads elsewhere. The answer tells whether they have pressed something else since then, which is
 *  what they want now. Nothing opens for the earlier press unless its session was asked for already. */
export function wish() {
    let mine = {}, before = visits();
    last = mine;
    const given = () => last !== mine || visits() !== before;
    given.renew = () => { mine = {}; before = visits(); last = mine; };
    return given;
}
export type Wish = ReturnType<typeof wish>;
/** Whether the session of a conversation is on its way. No second one starts beside it, and who pressed another conversation hears why.
 *  Pressing the same conversation again renews its wish so it comes to the front once ready. */
export function isStarting(app: App, talk: FoundTalk) {
    if (!starting) return false;
    if (starting.talk.id === talk.id) starting.renew?.();
    else app.say("‘" + talkName(starting.talk) + "’ 대화를 여는 중입니다. 열린 뒤에 ‘" + talkName(talk) + "’ 대화를 다시 누르세요.");
    return true;
}
/** Nothing awaits between the question above and this. */
export async function starts<T>(talk: FoundTalk, run: () => Promise<T>, renew?: () => void) {
    starting = {talk,renew};
    try { return await run(); } finally { starting = undefined; }
}
