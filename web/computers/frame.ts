import "./frame.css";
import type { PanelModule } from "../app/contract";
import type { Computer } from "../app/computers";
import { failure } from "../app/failure";
import { page } from "../app/page";
import { onTheme, themeChoice } from "../app/theme";
import type { FromAround, FromInside } from "../app/within";
import { button, h, loading } from "../ui";
import { askAddress, askComputer } from "./connect";

/** The page of one other computer, which stays open for as long as this one. `at`: what it shows as far as this page knows. */
interface Frame { place: HTMLElement; frame?: HTMLIFrameElement; origin?: string; at?: string; ready: boolean; opening: boolean; waiting: FromAround[] }

/** Shows the page of the computer that was chosen, and leads it to what was chosen there. */
export const mount: PanelModule["mount"] = (root,app) => {
    const {store,computers} = page(), frames = new Map<string,Frame>(), bar = h("div",{class:"computer-bar",attrs:{role:"status"},hidden:true}), places = h("div",{class:"computer-place"});
    let visible = false, visits = -1, said = "";
    root.append(h("div",{class:"computer"},bar,places));
    function tell(of: Frame, message: FromAround) {
        if (of.ready && of.origin) of.frame?.contentWindow?.postMessage(message,of.origin);
        else of.waiting = [...of.waiting.filter(m => m.ccc !== message.ccc),message];
    }
    async function open(computer: string, of: Frame, at: string) {
        if (of.opening) return;
        of.opening = true;
        of.place.replaceChildren(loading());
        try {
            const {origin,url} = await app.request<{origin: string; url: string}>("computerOpen",{id:computer});
            of.origin = origin;
            of.at = at;
            of.ready = false;
            of.frame = h("iframe",{src:url + (at ? "#" + at : ""),ariaLabel:computers.find(computer)?.name ?? "다른 컴퓨터",allow:"clipboard-read; clipboard-write; fullscreen"});
            of.place.replaceChildren(of.frame);
            if (visible) of.frame.focus();
        } catch (error) {
            const shown = failure(app,error,{again:() => open(computer,of,at)});
            of.place.replaceChildren(...(shown ? [h("div",{class:"panel-failed"},shown)] : []));
        } finally { of.opening = false; }
    }
    function drawBar(computer: Computer | undefined) {
        const state = computer?.state, text = computer && (state === "away" || state === "removed") ? state + computer.name : "";
        if (text === said) return;
        said = text;
        bar.hidden = !text;
        if (!text || !computer) return bar.replaceChildren();
        const {name} = computer;
        // Drawn once for each state, so that a screen reader says it once.
        bar.replaceChildren(...(state === "away" ? [h("span",{},h("strong",{},name + "에 연결할 수 없습니다.")," 켜져 있는지 확인하세요. 다시 켜지면 자동으로 연결됩니다. 주소가 바뀌었다면 연결 주소를 수정하세요."),button("연결 주소 수정",() => askAddress(app,computer))]
            : [h("span",{},h("strong",{},name + "에서 이 컴퓨터의 연결을 해제했습니다.")," 다시 쓰려면 새 연결 코드가 필요합니다."),button("다시 연결",() => askComputer(app,computer.address))]));
    }
    function draw() {
        const view = store.view();
        if (!visible || !("page" in view) || !view.computer) return;
        const {computer:id,at = ""} = view, computer = computers.find(id);
        // It was removed, here or in another window.
        if (!computer && computers.name()) { frames.get(id)?.place.remove(); frames.delete(id); return store.show({page:"home"},true); }
        let of = frames.get(id);
        if (!of) {
            of = {place:h("div",{}),ready:false,opening:false,waiting:[]};
            frames.set(id,of);
            places.append(of.place);
        }
        for (const [other,{place}] of frames) place.hidden = other !== id;
        drawBar(computer);
        // It may not ask any more, and nothing of the other computer stays on the screen.
        if (computer?.state === "removed" && of.frame) { of.frame = undefined; of.ready = false; of.waiting = []; of.place.replaceChildren(); }
        const lost = computer?.state === "away" || computer?.state === "removed";
        of.place.inert = lost;
        places.classList.toggle("away",lost);
        const chosen = visits !== store.visits();
        visits = store.visits();
        if (!of.frame) { if (computer?.state === "connected") void open(id,of,at); else if (!of.opening && !of.place.childElementCount && !lost) of.place.replaceChildren(loading()); return; }
        if (!chosen) return;
        if (of.at !== at) { of.at = at; tell(of,{ccc:"show",at}); }
        of.frame.focus();
    }
    function heard({source,origin,data}: MessageEvent<FromInside | null>) {
        const [id,of] = [...frames].find(([,f]) => f.frame && f.frame.contentWindow === source && f.origin === origin) ?? [];
        if (!id || !of || !data) return;
        if (data.ccc === "ready") {
            of.ready = true;
            tell(of,{ccc:"theme",choice:themeChoice()});
            tell(of,{ccc:"name",name:computers.find(id)?.name ?? ""});
            for (const message of of.waiting.splice(0)) tell(of,message);
        } else if (data.ccc === "shown" && typeof data.at === "string") {
            of.at = data.at;
            const view = store.view();
            // Nobody chose this here, so going back goes back in there.
            if ("page" in view && view.computer === id && view.at !== data.at) { store.show({page:"computer",computer:id,at:data.at},true); visits = store.visits(); }
        } else if (data.ccc === "open" && typeof data.url === "string") {
            void app.request<{url: string}>("computerPort",{id,url:data.url}).then(({url}) => { window.open(url,"_blank","noopener,noreferrer"); },app.failed);
        } else if (data.ccc === "sidebar") document.body.classList.toggle(data.over ? "menu" : "compact");
    }
    window.addEventListener("message",heard);
    const off = [store.on(draw),computers.on(draw),onTheme(() => { for (const of of frames.values()) tell(of,{ccc:"theme",choice:themeChoice()}); })];
    makeThere = id => { store.show({page:"computer",computer:id}); draw(); const of = frames.get(id); if (of) tell(of,{ccc:"new-project"}); };
    for (const id of wanted.splice(0)) makeThere(id);
    return {
        setVisible(next) { visible = next; draw(); },
        dispose() { window.removeEventListener("message",heard); for (const end of off) end(); makeThere = undefined; root.replaceChildren(); },
    };
};
let makeThere: ((computer: string) => void) | undefined;
const wanted: string[] = [];
/** Asks on the page of another computer for the name of a new project. */
export function newProjectThere(computer: string) {
    if (makeThere) return makeThere(computer);
    wanted.push(computer);
    page().store.show({page:"computer",computer});
}
