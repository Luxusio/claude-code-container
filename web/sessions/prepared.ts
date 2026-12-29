import type { App, Change } from "../app/contract";
import { failure } from "../app/failure";
import { load, page } from "../app/page";
import type { Session } from "../app/store";
import { form, h } from "../ui";
import { lacksContainer, type Place } from "./place";
import { undecided } from "./start";

/** Opens a session in a place that is settled already. If its container does not run, for example since the computer was started
 *  again, a dialog prepares it first, as for a new session. Whoever closes that dialog gets no session. */
export async function openPrepared(app: App, place: Place, dialog: {title: string; action: string},
    start: () => Promise<Session>, change: Omit<Change<Session>,"run">): Promise<{value?: Session; told: boolean}> {
    const before = JSON.stringify(page().store.view());
    const left = () => !!change.shown && !change.shown() || JSON.stringify(page().store.view()) !== before;
    try { return await app.change({...change,run:start}); }
    catch (error) {
        if (place.environment !== "docker" || !lacksContainer((error as {code?: string}).code) || left()) throw error;
        const {containerFor,said} = await load(() => import("./container"));
        if (left()) throw error;
        let value: Session | undefined, main: ((state: {blocked: string}) => void) | undefined, last = {blocked:""};
        const container = containerFor(app,place,state => { last = state; main?.(state); });
        try {
            await form({...dialog,about:change.about,body:[h("p",{},"컨테이너를 먼저 준비한 뒤 대화를 엽니다."),container.root],begin:true,opened(set) { main = set; set(last); },
                prepare:container.ensure,
                async submit() {
                    try { value = await start(); }
                    catch (error) { if (!undecided(error)) container.look(); throw error; }
                },
                failed:error => error === said ? undefined : failure(app,error,{scope:change.of,why:change.why?.(error)})});
        } finally { container.end(); }
        return {value,told:false};
    }
}
