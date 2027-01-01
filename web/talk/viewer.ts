import type { Pin } from "../../src/talk/domain/shown.js";
import { shownLimits } from "../../src/talk/domain/shown.js";
import type { App } from "../app/contract";
import { arrange, setText } from "../app/dom";
import { clipText } from "../app/text";
import { button, iconButton, setButton } from "../ui/atoms/button";
import { textarea } from "../ui/atoms/input";
import { restFocus } from "../ui/atoms/rest";
import { h } from "../ui/element";
import { box as sheet, openBox } from "../ui/organisms/dialog";
import { loading } from "../ui/molecules/empty";
import "./viewer.css";
import { bare } from "../ui/atoms/bare";

export interface Picture { key: string; name: string; url: string; /** What was said about it before. */ pins: readonly Pin[]; /** What the user is writing. It stays when they close it. */ draft: Pin[]; /** Whether the picture came from `shown` (so `talkMark` applies). */ shown?: boolean }
/** Draft arrays currently being uploaded/sent, surviving viewer close and reopen. */
const sendingDrafts = new WeakSet<Pin[]>();
/** Individual pins currently in flight so they cannot be deleted mid-upload. */
const sendingPins = new WeakSet<Pin>();
const sendingListeners = new WeakMap<Pin[],Set<(draft: Pin[], sent?: readonly Pin[], redraw?: boolean) => void>>();
function notifySending(draft: Pin[], sent?: readonly Pin[], redraw = false) {
    for (const notify of [...sendingListeners.get(draft) ?? []]) notify(draft,sent,redraw);
}
/** Whom comments go to. Missing: nobody can take them now. */
export interface Receiver { label: string; send(picture: Picture, pins: Pin[], marked: Blob | undefined): Promise<void | {confirmed: Promise<boolean>}> }

export const pinMark = ({x,y}: Pin, number: number, kind = "") => {
    const mark = h("span",{class:"talk-pin " + kind,attrs:{"aria-hidden":"true"}},String(number));
    mark.style.left = x + "%";
    mark.style.top = y + "%";
    return mark;
};
/** A copy with the numbers drawn in, so that an agent sees the places itself. */
async function drawn(url: string, pins: readonly Pin[]) {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = h("canvas"), context = canvas.getContext("2d"), size = Math.max(12,Math.min(image.naturalWidth,image.naturalHeight) * .022);
    if (!context) return undefined;
    [canvas.width,canvas.height] = [image.naturalWidth,image.naturalHeight];
    context.drawImage(image,0,0);
    const color = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name);
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.font = `600 ${size * 1.2}px sans-serif`;
    for (const [i,{x,y}] of pins.entries()) {
        const [left,top] = [x / 100 * canvas.width,y / 100 * canvas.height];
        context.beginPath();
        context.arc(left,top,size,0,Math.PI * 2);
        context.fillStyle = color("--danger");
        context.fill();
        context.lineWidth = size / 6;
        context.strokeStyle = context.fillStyle = color("--on-danger");
        context.stroke();
        context.fillText(String(i + 1),left,top);
    }
    return new Promise<Blob | undefined>(done => { canvas.toBlob(blob => { done(blob ?? undefined); },"image/png"); });
}

function restoreFocus(back: Element | null, rest?: () => void) {
    const disabled = back instanceof HTMLElement && ("disabled" in back && Boolean((back as HTMLButtonElement).disabled) || back.hasAttribute("disabled"));
    if (back instanceof HTMLElement && back.isConnected && !disabled
        && back.checkVisibility?.() !== false && !back.closest?.("[inert]")) {
        back.focus();
        if (typeof back.checkVisibility !== "function" || document.activeElement === back) return;
    }
    rest?.();
}

/** One picture as large as the window allows, and the others of its row. A click on a place begins a comment there. */
export function openPictures(app: App, all: Picture[], at: number, to: Receiver | undefined, keep: () => void, /** What opened it was drawn anew. */ rest: () => void) {
    let picture = all[at];
    const isSending = (of = picture) => sendingDrafts.has(of.draft);
    const image = h("img",{alt:""}), marks = h("span",{class:"talk-pins"});
    const area = to ? bare({class:"talk-area",ariaLabel:"사진. 누른 곳에 코멘트를 남깁니다",onclick(event) {
        if (isSending()) return;
        const {left,top,width,height} = image.getBoundingClientRect(), part = (value: number) => Math.round(Math.min(100,Math.max(0,value)) * 10) / 10;
        if (event.detail && (!width || !height)) return;
        if (picture.draft.length >= shownLimits.pins) return app.say("한 번에 " + shownLimits.pins + "곳까지 남길 수 있습니다.");
        // The keyboard has no place. It begins in the middle.
        picture.draft.push({x:event.detail ? part((event.clientX - left) / width * 100) : 50,y:event.detail ? part((event.clientY - top) / height * 100) : 50,text:""});
        draw();
        list.querySelector<HTMLElement>("li:last-child textarea")?.focus();
    }},image,marks) : h("div",{class:"talk-area"},image,marks);
    const name = h("strong",{class:"clip"}), count = h("small",{class:"ui-quiet"}), list = h("ol",{class:"talk-comments"}), hint = h("p",{class:"ui-quiet"});
    const send = button("보내기",() => void submit(),{kind:"main"});
    const size = button("원래 크기",() => { const isActual = box.toggleAttribute("data-actual"); size.querySelector(".ui-label")!.textContent = isActual ? "창에 맞추기" : "원래 크기"; },{kind:"quiet"});
    const go = (step: number) => { at = (at + step + all.length) % all.length; picture = all[at]; draw(); };
    const save = h("a",{class:"talk-save"},"저장");
    const stage = h("div",{class:"talk-stage"},area);
    const box = sheet("talk-viewer",undefined,h("header",{},all.length > 1 && iconButton("back","앞의 사진",() => go(-1)),name,count,all.length > 1 && iconButton("next","다음 사진",() => go(1)),size,save,iconButton("close","닫기",() => { box.close(); })),
        stage,h("aside",{},list,hint,h("footer",{},to && h("small",{class:"ui-quiet"},to.label),to && send)));
    const written = (of = picture) => of.draft.filter(p => p.text.trim());
    const ready = () => { const busy = isSending(); setButton(send,{busy,blocked:busy ? "" : written().length ? "" : "사진에서 고칠 곳을 누르고 코멘트를 쓰세요."}); };
    const draftRows = new WeakMap<Pin,{li: HTMLElement; num: HTMLElement; field: HTMLTextAreaElement; remove: HTMLButtonElement}>();
    const syncSending = (draft: Pin[], sent?: readonly Pin[], redraw = false) => {
        if (!box.open) return;
        if (sent?.length) for (const p of all) if (p.draft === draft) {
            const seen = new Set(p.pins.map(x => `${x.x}:${x.y}:${x.text}`));
            const added = sent.filter(x => !seen.has(`${x.x}:${x.y}:${x.text}`));
            if (added.length) p.pins = [...p.pins,...added];
        }
        if (picture.draft !== draft) return;
        if (sent?.length || redraw) draw();
        else {
            ready();
            for (const p of picture.draft) {
                const row = draftRows.get(p);
                if (row) setButton(row.remove,{blocked:sendingPins.has(p) ? "보내는 중인 코멘트는 뺄 수 없습니다." : ""});
            }
        }
    };
    const watched = new Set(all.map(p => p.draft));
    for (const draft of watched) {
        let listeners = sendingListeners.get(draft);
        if (!listeners) sendingListeners.set(draft,listeners = new Set());
        listeners.add(syncSending);
    }
    function draw() {
        const {draft,pins} = picture;
        image.src = picture.url;
        image.alt = picture.name;
        name.textContent = box.ariaLabel = picture.name;
        save.href = picture.url;
        save.download = picture.name;
        count.textContent = all.length > 1 ? at + 1 + "/" + all.length : "";
        marks.replaceChildren(...pins.map((p,i) => pinMark(p,i + 1,"told")),...draft.map((p,i) => pinMark(p,pins.length + i + 1)));
        const toldItems = pins.map((p,i) => h("li",{class:"told"},h("b",{},String(i + 1)),h("p",{},p.text)));
        const draftItems = draft.map((p,i) => {
            const number = pins.length + i + 1, label = number + "번 코멘트";
            let row = draftRows.get(p);
            if (!row) {
                const num = h("b",{},String(number));
                const field = textarea({rows:2,max:shownLimits.words,value:p.text,label,placeholder:"무엇을 고칠까요?",oninput() { p.text = field.value; keep(); ready(); }});
                field.addEventListener("keydown",event => {
                    if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
                    event.preventDefault();
                    void submit();
                });
                const remove = iconButton("close",number + "번 빼기",() => {
                    if (sendingPins.has(p)) return;
                    const idx = picture.draft.indexOf(p);
                    if (idx >= 0) picture.draft.splice(idx,1);
                    keep(); draw(); restFocus(picture.draft.length ? list : name);
                });
                row = {li:h("li",{},num,field,remove),num,field,remove};
                draftRows.set(p,row);
            }
            setText(row.num,String(number));
            if (row.field.getAttribute("aria-label") !== label) row.field.setAttribute("aria-label",label);
            if (row.field.value !== p.text) row.field.value = p.text;
            setButton(row.remove,{label:number + "번 빼기",blocked:sendingPins.has(p) ? "보내는 중인 코멘트는 뺄 수 없습니다." : ""});
            return row.li;
        });
        arrange(list,[...toldItems,...draftItems]);
        hint.hidden = draft.length > 0;
        hint.textContent = to ? pins.length ? "다른 곳을 누르면 코멘트를 더 남길 수 있습니다." : "사진에서 고칠 곳을 누르면 코멘트를 남길 수 있습니다. 여러 곳을 눌러 한 번에 보낼 수도 있습니다."
            : "지금은 이 대화에 말을 보낼 수 없어 코멘트를 남길 수 없습니다.";
        ready();
    }
    async function submit() {
        const of = picture, targets = written(of).slice(0,shownLimits.pins), pins = targets.map(p => ({...p,text:p.text.trim()}));
        if (!to || isSending(of) || !pins.length) return;
        sendingDrafts.add(of.draft);
        for (const t of targets) sendingPins.add(t);
        notifySending(of.draft);
        let cleared = false, confirmed: Pin[] | undefined, pendingConfirm: Promise<boolean> | undefined;
        try {
            // Without the marked copy the places are still told in words.
            const outcome = await to.send(of,pins,await drawn(of.url,pins).catch(() => undefined));
            for (const [i,target] of targets.entries()) {
                const index = of.draft.indexOf(target);
                if (index >= 0 && target.text.trim() === pins[i].text) of.draft.splice(index,1);
            }
            keep();
            cleared = true;
            if (outcome && "confirmed" in outcome) pendingConfirm = outcome.confirmed;
            else confirmed = pins;
        } catch (error) { app.failed(error); }
        finally {
            sendingDrafts.delete(of.draft);
            for (const t of targets) sendingPins.delete(t);
            notifySending(of.draft,confirmed,cleared);
        }
        if (pendingConfirm) void pendingConfirm.then(ok => {
            if (ok) {
                notifySending(of.draft,pins,false);
                if (box.open) app.say("보냈습니다.");
            } else if (box.open) {
                app.say("코멘트를 보내지 못했습니다. 대화에서 다시 보낼 수 있습니다.","error");
            }
        });
        if (!cleared || !box.open) return;
        const done = pendingConfirm ? "대화에 보내는 중입니다." : "보냈습니다.";
        // The user moved to another photo while this one was sending: stay there without closing or stealing focus.
        if (picture !== of) {
            app.say(of.draft.some(d => d.text.trim()) ? done + " 다른 사진에 아직 보내지 않은 코멘트가 남아 있습니다." : done);
            return;
        }
        // What was written about the others goes with a press of its own, and is not forgotten here.
        const next = of.draft.some(d => d.text.trim()) ? at : all.findIndex(p => p.draft.some(d => d.text.trim()));
        if (next < 0) {
            if (document.activeElement instanceof HTMLTextAreaElement && list.contains(document.activeElement)) {
                app.say(done);
                return;
            }
            return box.close();
        }
        const same = next === at;
        picture = all[at = next];
        if (!same) { draw(); restFocus(name); }
        else if (!(document.activeElement instanceof HTMLTextAreaElement && list.contains(document.activeElement))) restFocus(name);
        app.say(same ? done + " 아직 보내지 않은 코멘트가 남아 있습니다." : done + " 이 사진에 쓴 코멘트는 아직 보내지 않았습니다.");
    }
    box.addEventListener("keydown",event => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.target instanceof HTMLTextAreaElement || all.length < 2 || event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        if (box.hasAttribute("data-actual") && stage.scrollWidth > stage.clientWidth + 1) return;
        event.preventDefault();
        go(event.key === "ArrowLeft" ? -1 : 1);
    });
    const back = document.activeElement;
    draw();
    openBox(box,() => {
        for (const draft of watched) {
            const listeners = sendingListeners.get(draft);
            listeners?.delete(syncSending);
            if (listeners && !listeners.size) sendingListeners.delete(draft);
        }
        box.remove();
        restoreFocus(back,rest);
    });
    if (to) area.focus(); else restFocus(name);
}

const played: Record<string,string> = {mp4:"video/mp4",webm:"video/webm",mov:"video/quicktime",mp3:"audio/mpeg",wav:"audio/wav",ogg:"audio/ogg"};
const mediaType = (name: string) => { const dot = name.lastIndexOf("."); const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ""; return Object.hasOwn(played,ext) ? played[ext] : undefined; };
const readable = /\.(txt|md|log|csv|tsv|json|jsonl|ya?ml|toml|ini|xml|html?|css|scss|svg|[cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|c|h|cpp|cs|php|sh|ps1|sql|diff|patch)$/i;
const longest = 400_000;
/** Any other file: what the browser can play or show as text, and a way to save it. Nothing of it runs here. */
export function openFile(app: App, name: string, read: () => Promise<Uint8Array<ArrayBuffer> | undefined>, rest?: () => void) {
    const place = h("div",{class:"talk-stage"},loading("파일을 여는 중","talk")), save = h("a",{class:"talk-save",hidden:true},"저장"), type = mediaType(name);
    const box = sheet("talk-viewer talk-reader",name,h("header",{},h("strong",{class:"clip"},name),save,iconButton("close","닫기",() => { box.close(); })),place);
    const back = document.activeElement;
    let url: string | undefined;
    openBox(box,() => { box.remove(); if (url) URL.revokeObjectURL(url); restoreFocus(back,rest); });
    void read().then(bytes => {
        if (!box.open) return;
        if (!bytes) return place.replaceChildren(h("p",{class:"ui-quiet"},"이 파일은 더 이상 없습니다."));
        url = URL.createObjectURL(new Blob([bytes],{type:type ?? "application/octet-stream"}));
        save.href = url;
        save.download = name;
        save.hidden = false;
        if (type) { return place.replaceChildren(type.startsWith("video") ? h("video",{controls:true,src:url}) : h("audio",{controls:true,src:url})); }
        if (!readable.test(name)) return place.replaceChildren(h("p",{class:"ui-quiet"},"여기서는 미리 볼 수 없는 파일입니다. 저장해서 여세요."));
        const text = new TextDecoder().decode(bytes);
        place.replaceChildren(h("pre",{tabIndex:0},clipText(text,longest)),text.length > longest ? h("p",{class:"ui-quiet"},"앞부분만 보여 드립니다. 전체는 저장해서 여세요.") : "");
    }).catch(error => { if (!box.open) return; box.close(); app.failed(error); });
}
