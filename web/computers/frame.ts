import "./frame.css";
import { localPage } from "../../src/computer/domain/index.js";
import type { PanelModule } from "../app/contract";
import type { Computer } from "../app/computers";
import { failure } from "../app/failure";
import { page } from "../app/page";
import { onTheme, themeChoice } from "../app/theme";
import type { FromAround, FromInside } from "../app/within";
import { button, h, loading, notice } from "../ui";
import { askAddress, askComputer } from "./connect";

/** The page of one other computer, which stays open for as long as this one. `at`: what it shows as far as this page knows. */
interface Frame { place: HTMLElement; frame?: HTMLIFrameElement; origin?: string; at?: string; ready: boolean; opening: boolean; waiting: FromAround[];
    /** Of the computer when its address was asked for. */ number?: string; /** What was told last. */ name?: string; lost?: boolean; /** Ports that the user has let it open. */ ports: Set<string>;
    /** It could not be opened, and the failure is on the screen. */ failed?: boolean; /** The computer was away before the page in the frame said a word, so it may be the failure of the browser. */ missed?: boolean;
    /** It had the keyboard when the connection was lost. */ typed?: boolean; /** Until then it may not ask again. */ quiet: number; late?: ReturnType<typeof setTimeout> }

/** So long the page of another computer may take to say that it is there. */
const lateMs = 20_000;
/** So long a browser takes a press for the reason of what follows. */
const pressMs = 6000;

/** Shows the page of the computer that was chosen, and leads it to what was chosen there. */
export const mount: PanelModule["mount"] = (root,app) => {
    const {store,computers,connection} = page(), frames = new Map<string,Frame>(), bar = h("div",{class:"computer-bar",attrs:{role:"status"},hidden:true}), places = h("div",{class:"computer-place"});
    let visible = false, visits = -1, said = "", asking = false;
    root.append(h("div",{class:"computer"},bar,places));
    function tell(of: Frame, message: FromAround) {
        if (of.ready && of.origin) of.frame?.contentWindow?.postMessage(message,of.origin);
        else of.waiting = [...of.waiting.filter(m => m.ccc !== message.ccc),message];
    }
    /** Shows `of.at`, which the user may change while it is being opened. */
    async function open(computer: string, of: Frame) {
        if (of.opening) return;
        of.opening = true;
        of.ready = of.failed = of.missed = false;
        clearTimeout(of.late);
        of.frame = undefined;
        of.number = computers.find(computer)?.number;
        of.place.replaceChildren(loading());
        try {
            const {origin,url,unknown} = await app.request<{origin: string; url: string; unknown?: true}>("computerOpen",{id:computer});
            if (frames.get(computer) !== of) return;
            const {at} = of;
            of.origin = origin;
            of.name = of.lost = undefined;
            // It may be a computer that somebody has taken over. It must not put another page in the place of this one.
            of.frame = h("iframe",{attrs:{sandbox:"allow-scripts allow-same-origin allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox"},src:url + (at ? "#" + at : ""),ariaLabel:computers.find(computer)?.name ?? "다른 컴퓨터",// It writes to the clipboard after a press. What the user copies elsewhere is not its business, and it does not take the keyboard by itself.
                allow:"clipboard-write; fullscreen; focus-without-user-activation 'none'"});
            of.place.replaceChildren(of.frame);
            // Whoever types somewhere else meanwhile goes on there.
            if (visible && !of.place.hidden && !document.activeElement?.matches("input,textarea")) of.frame.focus();
            const {frame} = of;
            of.late = setTimeout(() => {
                // While the computer is away the page says that, and tries again afterwards.
                if (of.frame !== frame || of.ready || of.place.inert) return;
                of.frame = undefined;
                failed(notice({kind:"outside",title:"화면을 불러오지 못했습니다",text:(computers.find(computer)?.name ?? "다른 컴퓨터") + "에서 화면이 오지 않았습니다. "
                    + (unknown ? "이 macOS의 Safari에서는 다른 컴퓨터의 화면이 열리지 않습니다. CCC 앱이나 Chrome, Firefox에서 여세요." : "다시 시도하세요. 계속되면 그 컴퓨터의 CCC를 다시 시작하세요.")},{again}));
            },lateMs);
        } catch (error) { failed(failure(app,error,{again})); }
        finally { of.opening = false; }
        function again() { return open(computer,of); }
        function failed(shown: HTMLElement | undefined) {
            of.failed = true;
            of.place.replaceChildren(...(shown ? [h("div",{class:"panel-failed"},shown)] : []));
            draw();
        }
    }
    /** CCC here was started again, or the computer was connected once more: then its page may have another address here. With the same one the page finds back by itself. */
    async function lookAgain(id: string, of: Frame, number: string | undefined) {
        of.number = number;
        try {
            const {origin} = await app.request<{origin: string}>("computerOpen",{id});
            if (of.frame && of.number === number && origin !== of.origin) await open(id,of);
        } catch { if (of.number === number) of.number = undefined; /* the next change of the list asks again */ }
    }
    function drawBar(computer: Computer | undefined) {
        const state = computer?.state, text = computer && (state === "away" || state === "removed") ? state + computer.name : "";
        if (text === said) return;
        said = text;
        bar.hidden = !text;
        if (!text || !computer) return bar.replaceChildren();
        const {name} = computer;
        // Drawn once for each state, so that a screen reader says it once.
        bar.replaceChildren(...(state === "away" ? [h("span",{},h("strong",{},name + "에 연결할 수 없습니다.")," 켜져 있는지, 그 컴퓨터에서 ‘다른 컴퓨터의 연결 허용’이 켜져 있는지 확인하세요. 연결할 수 있게 되면 자동으로 연결됩니다. 주소가 바뀌었다면 연결 주소를 수정하세요."),button("연결 주소 수정",() => askAddress(app,computer))]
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
            of = {place:h("div",{}),ready:false,opening:false,waiting:[],ports:new Set(),quiet:0};
            frames.set(id,of);
            places.append(of.place);
        }
        for (const [other,{place}] of frames) place.hidden = other !== id;
        drawBar(computer);
        // It may not ask any more, and nothing of the other computer stays on the screen.
        if (computer?.state === "removed") { of.waiting = []; of.ports.clear(); if (of.frame) { of.frame = undefined; of.ready = false; of.place.replaceChildren(); } }
        const lost = computer?.state === "away" || computer?.state === "removed";
        // The bar above says it.
        if (lost && !of.frame) { of.failed = false; of.place.replaceChildren(); }
        if (lost && of.frame && !of.ready) of.missed = true;
        if (lost && !of.place.inert) of.typed = of.frame !== undefined && document.activeElement === of.frame;
        of.place.inert = lost;
        // Without a page that can be used, the way to the side bar has to be here. So it has when CCC here does not answer: the page says that beside it.
        document.body.classList.toggle("led",of.ready && !lost && connection.online());
        const chosen = visits !== store.visits();
        visits = store.visits();
        if (chosen) of.quiet = 0;
        if (!of.frame || of.missed && !lost) {
            of.at = chosen ? at : of.at ?? at;
            if (computer?.state === "connected" && (!of.failed || chosen)) void open(id,of);
            else if (!of.opening && !of.place.childElementCount && !lost) of.place.replaceChildren(loading());
            return;
        }
        if (!lost && of.typed) {
            of.typed = false;
            // Whoever has gone on somewhere else stays there.
            if (document.activeElement === document.body) of.frame.focus();
        }
        tellFacts(id,of);
        if (computer?.state === "connected" && computer.number !== of.number) void lookAgain(id,of,computer.number);
        if (!chosen) return;
        if (of.at !== at) { of.at = at; tell(of,{ccc:"show",at}); }
        of.frame.focus();
    }
    /** What only this page knows. */
    function tellFacts(id: string, of: Frame) {
        const {name = "",state} = computers.find(id) ?? {}, lost = state === "away" || !connection.online();
        if (of.name !== name) tell(of,{ccc:"name",name:of.name = name});
        if (of.lost !== lost) tell(of,{ccc:"lost",lost:of.lost = lost});
    }
    /** A program of the other computer gets a port here. The page in the frame says that the user has pressed a link, and only here they can say so themselves. */
    async function openThere(id: string, of: Frame, address: string) {
        // Its page can ask at any time. A question that nobody has pressed for would only be in the way, and so would the next one after a no.
        if (asking || !localPage(address) || Date.now() < of.quiet || navigator.userActivation?.isActive === false) return;
        const {host} = new URL(address);
        if (!of.ports.has(host)) {
            asking = true;
            try {
                if (!await app.confirm({title:host + " 주소를 열까요?",text:(computers.find(id)?.name ?? "다른 컴퓨터") + "에서 실행 중인 프로그램의 화면을 이 컴퓨터의 브라우저에서 엽니다. 직접 누른 링크가 아니면 취소하세요.",action:"열기",sudden:true})) { of.quiet = Date.now() + pressMs; return; }
            } finally { asking = false; }
            of.ports.add(host);
        }
        const {url,unknown} = await app.request<{url: string; unknown?: true}>("computerPort",{id,url:address});
        window.open(url,"_blank","noopener,noreferrer");
        if (unknown) app.say("Safari가 이 주소를 찾지 못하면 Chrome이나 Firefox로 여세요: " + url);
    }
    function heard({source,origin,data}: MessageEvent<FromInside | null>) {
        const [id,of] = [...frames].find(([,f]) => f.frame && f.frame.contentWindow === source && f.origin === origin) ?? [];
        if (!id || !of || !data) return;
        const view = store.view(), isShown = visible && "page" in view && view.computer === id;
        if (data.ccc === "ready") {
            of.ready = true;
            of.name = of.lost = undefined;
            tell(of,{ccc:"theme",choice:themeChoice()});
            tellFacts(id,of);
            draw();
            for (const message of of.waiting.splice(0)) tell(of,message);
        } else if (data.ccc === "shown" && typeof data.at === "string") {
            of.at = data.at;
            // Nobody chose this here, so going back goes back in there, and the keyboard stays where it is.
            if ("page" in view && view.computer === id && view.at !== data.at) store.follow({page:"computer",computer:id,at:data.at});
        } else if (!isShown) return; // what nobody sees asks for nothing
        else if (data.ccc === "open" && typeof data.url === "string") openThere(id,of,data.url).catch(app.failed);
        else if (data.ccc === "sidebar") document.body.classList.toggle(data.over ? "menu" : "compact");
    }
    window.addEventListener("message",heard);
    const off = [store.on(draw),computers.on(draw),connection.onChange(draw),onTheme(() => { for (const of of frames.values()) tell(of,{ccc:"theme",choice:themeChoice()}); })];
    makeThere = id => {
        const view = store.view();
        // Showing it once more would close what is open there, and that may be the very dialog.
        if (!visible || !("page" in view) || view.computer !== id) store.show({page:"computer",computer:id});
        draw(); const of = frames.get(id); if (of) tell(of,{ccc:"new-project"});
    };
    for (const id of wanted.splice(0)) makeThere(id);
    return {
        setVisible(next) { visible = next; draw(); },
        dispose() { window.removeEventListener("message",heard); for (const end of off) end(); for (const of of frames.values()) clearTimeout(of.late); makeThere = undefined; root.replaceChildren(); },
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
