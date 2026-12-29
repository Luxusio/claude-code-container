import type { App } from "../app/contract";
import { button } from "../ui/atoms/button";
import { h } from "../ui/element";
import "./parts/lent.css";

interface Held { id: string; name: string; holder?: { session: string; has?: true } }

/** Says in a session that it has something of the user now, and takes it back. The settings show the same, but nobody looks there meanwhile. */
export function createLent(app: App) {
    const root = h("div",{class:"borrow-lent",hidden:true});
    let session: string | undefined, all: (Held & {isPhone: boolean})[] = [], asked = 0;
    function draw() {
        const own = session === undefined ? undefined : all.find(d => d.holder?.session === session && d.holder?.has);
        root.hidden = !own;
        if (own) root.replaceChildren(h("span",{class:"clip"},"‘" + own.name + "’ " + (own.isPhone ? "휴대폰을" : "브라우저를") + " AI에게 빌려준 상태입니다."),
            button("돌려받기",() => app.change({about:"돌려받기",done:() => undefined,run:send => own.isPhone ? send("borrowTakeBackPhone",{phone:own.id}) : send("borrowTakeBack",{browser:own.id})}).then(() => undefined,app.failed),{data:{key:"borrow-take-back"}}));
    }
    async function read() {
        if (session === undefined) return;
        const mine = ++asked;
        try {
            const {browsers,phones} = await app.request<{browsers: Held[]; phones: Held[]}>("borrowList");
            if (mine !== asked) return;
            all = [...browsers.map(b => ({...b,isPhone:false})),...phones.map(p => ({...p,isPhone:true}))];
            draw();
        } catch { /* The next change asks again, and the settings say what is wrong. */ }
    }
    const off = app.onEvents(["borrow.changed"],() => void read());
    return {root,show(next: string | undefined) { if (next !== session) { session = next; if (!next) { asked++; all = []; } draw(); void read(); } },dispose() { asked++; off(); }};
}
