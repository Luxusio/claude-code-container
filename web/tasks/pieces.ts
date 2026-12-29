import type { Piece } from "../../src/task/domain/index.js";
import { markdown } from "../assistant/markdown";
import { RequestError, type App } from "../app/contract";
import { button, h, icon, restFocus, setButton, table } from "../ui";
import { dot } from "../ui/atoms/badge";

const bar = (part: number) => { const made = h("i"); made.style.width = part * 100 + "%"; return made; };
const number = new Intl.NumberFormat("ko-KR",{maximumFractionDigits:2});
const pending = new WeakMap<AbortSignal,Map<string,Promise<{type: string; data: string}>>>();

/** Draws what an agent put on the page of its task. Every kind is drawn here, and nothing of it is markup, an address or a button.
 *  `kept` holds the pictures that were read, so drawing again does not read them again. */
export function drawPieces(app: App, project: string, pieces: Piece[], kept: Map<string,string>, signal: AbortSignal): HTMLElement[] {
    function picture(image: string, caption = "") {
        const shown = h("img",{alt:caption,...(kept.has(image) ? {src:kept.get(image)!} : {})}), place = h("div",{class:"piece-frame"},shown);
        function load(retry?: HTMLButtonElement) {
            if (retry) setButton(retry,{busy:true});
            let map = pending.get(signal);
            if (!map) { map = new Map(); pending.set(signal,map); }
            const key = project + "\0" + image;
            let req = map.get(key);
            if (!req) {
                req = app.request<{type: string; data: string}>("taskImage",{project,image},signal);
                map.set(key,req);
                const drop = () => { if (map!.get(key) === req) map!.delete(key); };
                void req.then(drop,drop);
            }
            req.then(({type,data}) => {
                if (signal.aborted) return;
                let url = kept.get(image);
                if (!url) {
                    url = URL.createObjectURL(new Blob([Uint8Array.from(atob(data),c => c.charCodeAt(0))],{type}));
                    kept.set(image,url);
                }
                shown.src = url;
                const had = !!retry && document.activeElement === retry;
                place.replaceChildren(shown);
                if (had) restFocus(place);
            }).catch(error => {
                if (signal.aborted) return;
                const gone = error instanceof RequestError && error.code === "not-found";
                if (retry && !gone) { setButton(retry,{busy:false}); return; }
                const had = !!retry && document.activeElement === retry;
                const again: HTMLButtonElement | undefined = gone ? undefined : button("다시 시도",() => { load(again); },{kind:"quiet"});
                place.replaceChildren(h("p",{class:"ui-quiet"},"그림을 읽지 못했습니다."),...(again ? [again] : []));
                if (had) restFocus(place);
            });
        }
        if (!kept.has(image)) load();
        return h("figure",{},place,caption && h("figcaption",{class:"ui-quiet"},caption));
    }
    function content(p: Piece): HTMLElement {
        if (p.type === "text") return h("div",{class:"piece-text"},...markdown(p.text));
        if (p.type === "table") return table(p.columns,p.rows,p.title ?? "표");
        if (p.type === "images") return h("div",{class:"piece-images"},...p.images.map(i => picture(i.image,i.caption)));
        if (p.type === "checks") return h("ul",{class:"piece-checks"},...p.items.map(i => h("li",{},i.ok ? icon("check","확인됨") : dot("off","확인 안 됨"),h("span",{},i.text))));
        const most = Math.max(0,...p.bars.map(b => b.value));
        return h("div",{class:"piece-chart"},...p.bars.flatMap(b => [h("span",{class:"ui-clip",tip:b.label},b.label),bar(most > 0 ? Math.max(0,b.value) / most : 0),h("span",{},number.format(b.value) + (p.unit ? " " + p.unit : ""))]));
    }
    return pieces.map(p => h("section",{class:"piece",data:{piece:p.type}},p.title && h("h3",{},p.title),content(p)));
}
