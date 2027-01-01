import "./files.css";
import { mayBeDone } from "../app/change";
import { RequestError, type PanelModule, type Scope, type Send } from "../app/contract";
import { explain, placeOfNext, type Explained, type Next } from "../app/errors";
import { folderLabel, showFolder } from "../app/folder";
import { hasKeys, isLetter, shortcut } from "../app/keys";
import { load, page } from "../app/page";
import { button, empty, h, loading, notice, restFocus, setButton, type Child, type NoticeContent, type NoticeStep, setTip } from "../ui";
import { pressing } from "../ui/organisms/late";
import { copyName } from "./copies";
import { onOpen, taken, type FileTarget } from "./selection";
import { decode, encode } from "./text";
import "./texts";

type Editor = ReturnType<typeof import("../editor").edit>;
const same = (a: Scope, b: Scope) => a.project === b.project && a.checkout === b.checkout && a.session === b.session;
interface Content { revision: string; mode: number; text?: string }
interface Document { target: FileTarget; root: HTMLElement; editor: Editor; revision: string; mode: number; bom: string; newline: "\n" | "\r\n";
    saved: string; message: string;
    /** What stands there while there is nothing to tell. */
    idle: string;
    /** The texts of all saves since the page and the disk last agreed. The disk may have any of them, also of a save that seemed to fail. */
    sent: Set<string>;
    /** What the user saves now. It is not on the disk yet, so the page takes over nothing from others meanwhile.
     *  One save of a file at a time. */
    saving?: string;
    /** The user closed the file. A save that still runs goes on, and how it fails is told beside the page. */
    gone?: boolean;
    /** The user is asked whether to give it up, so what the panel says about it is out of sight. */
    asked?: boolean;
    /** Goes up when a save starts or ends and when the page and the disk agree. An answer of the disk from before is out of date. */
    turn: number;
    /** What the disk has instead of the version that was read: another revision, or no file at all (null). */
    outside?: string | null;
    /** The exact non-null outside revision the current conflict banner was built for. */
    shownOutside?: string;
    /** The disk lost this text (deleted or replaced by a link/different folder) and it has not been confirmed back on disk yet. */
    lost?: boolean;
    /** Disk entry cannot be read as editable UTF-8 text (e.g. unreadable/too large/binary), so CCC cannot confirm whether disk still matches. */
    unverified?: boolean;
    /** Last known checkout folder path, kept so detached notices stay identifiable after disconnect/reconnect. */
    folderPath?: string;
    /** Why the text could not be saved. */
    refused?: Why;
    /** The code of that. */
    reason?: string;
    /** Why the disk could not be compared. Gone as soon as that works again. */
    unread?: Explained;
    /** Error code of the last disk comparison failure. */
    unreadCode?: string;
    /** True once the document's project was observed in the store. */
    knownProject?: boolean;
    /** Last read-only state synced into the editor instance. */
    readOnly?: boolean;
    /** Closes an open reread-failure toast for this document once it becomes stale. */
    closeReread?: () => void;
    /** True while `leave()` is checking this document before discarding it. */
    leaving?: boolean }
type Why = Omit<Explained,"title"> & {title?: string};
interface Problem extends Why { steps?: NoticeStep[]; again?(): unknown; check?(): unknown }
const place = (s: Scope | FileTarget) => s.project + "/" + s.checkout;
const watchMs = 4000;
const saves = (event: KeyboardEvent) => (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && isLetter(event,"s");
const idleOf = (mixed: boolean) => mixed ? "줄 끝 문자가 섞인 파일입니다. 기존 줄은 그대로 두고 새 줄만 LF로 저장합니다." : "UTF-8" + (hasKeys() ? " · " + shortcut("S") + "로 저장" : "");
const folderCodes = new Set(["folder-missing","folder-away","folder-replaced"]);
const noFolderCodes = new Set(["offline","unknown-checkout","unknown-project","folder-missing","folder-away","folder-replaced"]);
/** Disk lost or replaced the file/folder (NOT folder-away, where only the drive is absent). */
const lostCodes = new Set(["folder-missing","folder-replaced","file-link"]);
/** Disk entry cannot be read as editable UTF-8 text, so CCC cannot verify whether disk still matches the editor. */
const unverifiedCodes = new Set(["file-unreadable","folder-unreadable","file-large","file-binary","file-refused"]);
/** The focus is on nothing that the user sees. */
function nowhere() {
    const at = document.activeElement;
    return !at || at === document.body || !at.checkVisibility();
}
const nothingToSave = "저장할 변경이 없습니다.", decideFirst = "아래에서 어느 내용을 남길지 먼저 고르세요.", recreateFirst = "파일이 디스크에 없습니다. 아래에서 ‘다시 만들기’를 누르세요.";
const unknown = {kind:"unsure",title:"저장됐는지 확인하지 못했습니다",text:"파일을 열어 내용을 확인하세요."} satisfies NoticeContent;
const stillMissing: Why = {kind:"state",text:"이 위치에 만들지 못했습니다. 상위 폴더 자리에 다른 파일이나 링크가 있는지 확인하세요."};

/** The registry only knows that the folder is none of the project. Here it was one when the file was opened. */
function reasonOf(error: unknown): Explained | undefined {
    const why = explain(error);
    return why && (error as RequestError).code === "unknown-checkout" ? {...why,kind:"state",title:"폴더 연결이 해제되었습니다",
        text:"이 파일이 있는 폴더는 더 이상 프로젝트에 없어 저장할 수 없습니다. 필요한 내용은 복사해 두세요."} : why;
}
/** The folder gives way first, so the name of the file stays readable. */
function pathLine(path: string): Child[] {
    const cut = path.lastIndexOf("/") + 1;
    return [cut > 0 && h("span",{class:"folder"},path.slice(0,cut)),h("span",{class:"own"},path.slice(cut))];
}

/** One open file per checkout. An unsaved text stays with its checkout while the user works elsewhere. */
export const mount: PanelModule["mount"] = (root,app,first) => {
    let scope: Scope = first, visible = false, adopting = false, timer: ReturnType<typeof setTimeout> | undefined, wanted = 0;
    let viewing: Document | undefined;
    let refusedOpen: {target: FileTarget; code: string; state?: string; path?: string} | undefined;
    const documents = new Map<string,Document>();
    const name = h("strong",{class:"file-path"}), copy = h("small",{class:"ui-quiet ui-clip"});
    const save = button("저장",() => { void store(); },{kind:"main",data:{action:"save"}});
    const bar = h("div",{class:"file-bar"},name,copy,save), buffer = h("div",{class:"buffer"});
    const none = empty("파일 목록에서 파일을 고르면 여기에서 편집할 수 있습니다.",{title:"열린 파일이 없습니다",
        action:{label:"파일 목록 열기",run() { page().open("files"); }}});
    const status = h("div",{class:"file-status",attrs:{"aria-live":"polite"}});
    const coming = loading("파일을 여는 중","text");
    /** Why the file that the user chose last does not open. It stands where they look for it, until they choose another one. */
    const refusal = h("div",{class:"file-status",hidden:true,attrs:{"aria-live":"polite"}});
    /** Unsaved texts of folders that left the project. The file list leads to them no more. */
    const left = h("div",{class:"file-status",hidden:true,attrs:{"aria-live":"polite"}});
    let told = "", titled = "", leftOver = "", missedLeft = false, missedStatus = false;
    const pressingLeft = pressing(left,() => {
        if (closed.signal.aborted || !missedLeft || pressingLeft()) return;
        missedLeft = false;
        drawLeft();
    });
    const pressingStatus = pressing(status,() => {
        if (closed.signal.aborted || !missedStatus || pressingStatus()) return;
        missedStatus = false;
        tell(current());
    });
    const checkoutOf = ({project,checkout}: FileTarget) => page().store.project(project)?.checkouts.find(c => c.id === checkout);
    /** Where the user can do something about a failure. */
    const stepTo = (next?: Next): NoticeStep[] => next ? [{label:next.label,run:() => app.open(next.panel,placeOfNext(next))}] : [];
    function refuse(target?: FileTarget, error?: unknown) {
        const why = target && explain(error), code = (error as RequestError | undefined)?.code ?? "";
        const {project = "",checkout = "",path = ""} = target ?? {}, focused = refusal.contains(document.activeElement);
        const own = target && checkoutOf(target);
        refusedOpen = why && target ? {target,code,state:own?.state,path:own?.path} : undefined;
        refusal.hidden = !why;
        const steps = why ? [...stepTo(why.next),...(noFolderCodes.has(code) ? [] : [{label:folderLabel,run:() => showFolder(app,project,checkout)}])] : [];
        refusal.replaceChildren(...(why ? [notice({...why,title:"‘" + path.split("/").at(-1) + "’ 파일을 여기서 열지 못했습니다"},
            {again:() => open(target!),close:() => { refuse(); },next:steps},{strip:true})] : []));
        draw();
        if (focused) rest();
    }
    /** The user chose this file last, and its content has not arrived. */
    let opening: FileTarget | undefined;
    const box = h("div",{class:"editor"},refusal,left,bar,none,coming,buffer,status);
    root.append(box);

    const current = () => viewing ?? documents.get(place(scope));
    function detached(d: Document): "checkout" | "project" | undefined {
        const project = page().store.project(d.target.project);
        if (project) return project.checkouts.some(c => c.id === d.target.checkout) ? undefined : "checkout";
        if (d.unreadCode === "unknown-project" || d.knownProject || page().store.known?.()) return "project";
        if (d.unreadCode === "unknown-checkout") return "checkout";
        return viewing === d ? "checkout" : undefined;
    }
    /** Not in the text, where the next key would change the file. */
    const rest = () => { restFocus(current() ? name : box); };
    /** Of a closed file only the text of its save counts. */
    const textOf = (d: Document) => d.gone ? d.saving ?? d.saved : d.editor.text();
    const dirty = (d: Document) => textOf(d) !== d.saved;
    /** Only the disk can say whether the editor has the last copy. */
    const untouched = (d: Document) => !dirty(d) && d.saving === undefined;
    /** Also while a save runs, because nobody knows yet whether the text gets to the disk, and when the disk lost or could not verify this file. */
    const unsettled = (d: Document) => !untouched(d) || d.outside === null || !!d.lost || !!d.unverified;
    /** `lost` dominates `unverified`: once observed gone, a later read failure must not downgrade it. */
    const markLost = (d: Document) => { d.lost = true; d.unverified = false; };
    const markUnverified = (d: Document) => { if (!d.lost) d.unverified = true; };
    const copyState = (d: Document): "saving" | "missing" | "lost" | "unverified" | "dirty" =>
        d.saving !== undefined ? "saving"
            : d.outside === null ? "missing"
                : !dirty(d) && d.lost ? "lost"
                    : !dirty(d) && d.unverified ? "unverified"
                        : "dirty";
    /** Which working copy an open file belongs to, if the project has several. */
    function folder({project,checkout}: FileTarget) {
        const all = page().store.project(project)?.checkouts ?? [], own = all.find(c => c.id === checkout);
        return all.length > 1 && own ? {path:own.path,label:copyName(all,own)} : undefined;
    }
    /** A clean detached doc outside the current view has nothing to recover and cannot be read again. */
    function dropDetachedClean(key: string, d: Document) {
        if (d.gone || d === current() || key === place(scope) || unsettled(d) || !detached(d)) return false;
        discard(d);
        documents.delete(key);
        return true;
    }
    /** The user went elsewhere. The file stays only if something would be lost with it, also what the disk lost meanwhile. */
    async function leave(key: string, d: Document) {
        if (dropDetachedClean(key,d)) return;
        if (d.leaving) return;
        d.leaving = true;
        try {
            const ok = await check(d);
            if ((!ok && !detached(d)) || d.gone || d === current() || key === place(scope) || unsettled(d)) return;
            discard(d);
            documents.delete(key);
        } finally {
            d.leaving = false;
            if (!d.gone && polling() && timer === undefined) watch();
        }
    }
    const leaveOthers = () => {
        for (const [key,d] of documents) if (d !== current() && key !== place(scope) && untouched(d)) void leave(key,d);
    };
    /** Unsettled texts not shown in the current view: disconnected folders/projects OR another connected folder of the same project. */
    function asideKind(d: Document): "project" | "checkout" | "other-folder" | undefined {
        if (d === current() || !unsettled(d)) return undefined;
        const kind = detached(d);
        if (kind) return kind === "project" || d.target.project === scope.project ? kind : undefined;
        return d.target.project === scope.project ? "other-folder" : undefined;
    }
    /** Whether a detached checkout's folder path has since been reconnected to the same project as a new checkout. */
    function reconnected(d: Document): boolean {
        if (detached(d) !== "checkout" || !d.folderPath) return false;
        const checkouts = page().store.project(d.target.project)?.checkouts ?? [];
        return checkouts.some(c => c.path === d.folderPath);
    }
    /** Disambiguation ordinal `(i/n)` shared by detached notices and discard confirmations. */
    function ordinalOf(d: Document): string {
        const kind = detached(d);
        if (!kind) return "";
        const targetProject = kind === "checkout" ? d.target.project : scope.project;
        const samePlace = [...documents.values()].filter(o => {
            const ok = detached(o);
            return !!ok && unsettled(o) && (ok === "project" || o.target.project === targetProject)
                && o.target.path === d.target.path && o.folderPath === d.folderPath;
        });
        return samePlace.length > 1 ? ` (${samePlace.indexOf(d) + 1}/${samePlace.length})` : "";
    }
    async function giveUp(d: Document) {
        const kind = copyState(d);
        const nth = ordinalOf(d);
        const where = detached(d) ? d.folderPath : folder(d.target)?.path ?? folder(d.target)?.label;
        const named = d.target.path + nth + (where ? " (" + where + ")" : "");
        const title = kind === "missing" ? "디스크에 없는 파일입니다"
            : kind === "lost" ? "디스크에 이 내용이 없습니다"
                : kind === "unverified" ? "디스크 내용을 확인하지 못했습니다"
                    : "저장하지 않은 변경이 있습니다";
        const text = kind === "saving"
            ? named + " 파일을 아직 저장하고 있습니다. 저장은 계속하지만 그 뒤에 고친 내용은 버립니다. 저장하지 못하면 저장하던 내용도 되찾을 수 없습니다. 버릴까요?"
            : kind === "missing"
                ? named + " 파일이 디스크에 없습니다. 버리면 여기에 있는 내용도 되찾을 수 없습니다. 버릴까요?"
                : kind === "lost"
                    ? named + " 파일의 이전 내용이 디스크에 없습니다. 버리면 여기에 있는 내용도 되찾을 수 없습니다. 버릴까요?"
                    : kind === "unverified"
                        ? named + " 파일의 디스크 내용을 확인할 수 없어 에디터의 내용이 디스크에 남아 있는지 알 수 없습니다. 버리면 에디터에 있는 내용은 되찾을 수 없습니다. 버릴까요?"
                        : named + "의 변경을 버릴까요? 되찾을 수 없습니다.";
        d.asked = true;
        const sure = await app.confirm({title,text,
            action:kind === "missing" || kind === "lost" || kind === "unverified" ? "내용 버리기" : "변경 버리기",danger:true,signal:closed.signal});
        d.asked = false;
        if (!sure || d.gone) return;
        if (viewing === d) viewing = undefined;
        discard(d);
        documents.delete(place(d.target));
        draw();
    }
    function drawLeft() {
        const found = [...documents.values()].filter(d => asideKind(d) !== undefined);
        const now = JSON.stringify(found.map(d => {
            const kind = asideKind(d);
            return [place(d.target),d.target.path,d.folderPath,folder(d.target)?.label,kind,kind === "other-folder" ? "" : ordinalOf(d),reconnected(d),dirty(d),d.saving === undefined,d.outside === null,!!d.lost,!!d.unverified];
        }));
        if (now === leftOver) { missedLeft = false; return; }
        if (leftOver && pressingLeft()) { missedLeft = true; return; }
        missedLeft = false;
        leftOver = now;
        const focused = left.contains(document.activeElement);
        left.hidden = !found.length;
        left.replaceChildren(...found.map(d => {
            const kind = asideKind(d)!, state = copyState(d);
            const nth = kind === "other-folder" ? "" : ordinalOf(d);
            const where = d.folderPath ? " (" + d.folderPath + ")" : "";
            const onlyCopy = state === "missing" || state === "lost" || state === "unverified";
            const title = state === "unverified" ? "‘" + d.target.path + "’" + nth + " 파일의 디스크 내용을 확인하지 못했습니다"
                : onlyCopy ? "‘" + d.target.path + "’" + nth + " 파일의 내용이 에디터에만 남아 있습니다"
                    : "‘" + d.target.path + "’" + nth + " 파일에 저장하지 않은 변경이 있습니다";
            if (kind === "other-folder") {
                const own = folder(d.target)?.label ?? d.folderPath;
                return notice({kind:"state",title,text:"다른 폴더" + (own ? "(" + own + ")" : "") + "에 열려 있는 파일입니다."},
                    {next:[{label:"열기",run() {
                        wanted++;
                        opening = undefined;
                        taken();
                        viewing = undefined;
                        scope = {...scope,checkout:d.target.checkout};
                        refuse();
                        page().open?.("editor",{project:d.target.project,checkout:d.target.checkout});
                        draw();
                    }},{label:onlyCopy ? "내용 버리기" : "변경 버리기",run:() => giveUp(d)}]},{strip:true});
            }
            return notice({kind:"state",title,
                text:kind === "project"
                    ? "이 파일이 속한 프로젝트가 더 이상 없습니다" + where + ". 필요한 내용은 열어서 복사해 두세요."
                    : reconnected(d)
                        ? "이 경로의 폴더" + where + "가 프로젝트에 다시 연결되었지만, 이 내용은 이전 연결에서 열었던 파일입니다. 필요한 내용은 열어서 복사해 두세요."
                        : "이 파일이 있던 폴더" + where + "는 더 이상 프로젝트에 없습니다. 필요한 내용은 열어서 복사해 두세요."},
            {next:[{label:"내용 보기",run() { wanted++; opening = undefined; taken(); viewing = d; refuse(); }},{label:onlyCopy ? "내용 버리기" : "변경 버리기",run:() => giveUp(d)}]},{strip:true});
        }));
        if (focused) rest();
    }
    const clearReread = (d?: Document) => { d?.closeReread?.(); if (d) d.closeReread = undefined; };
    /** Takes the editor of a file away. */
    function discard(d: Document) {
        clearReread(d);
        d.gone = true;
        d.editor.dispose();
        d.root.remove();
    }
    /** Why the last save did not get through, for a user who does not see the file. Nothing if the page and the disk agree. */
    function report(d: Document): NoticeContent | undefined {
        if (!d.sent.size && d.outside === undefined && !d.refused && !d.unread) return undefined;
        const content: NoticeContent = d.outside === null ? {kind:"state",text:"파일이 디스크에서 삭제되었거나 이름이 바뀌어 저장하지 않았습니다."}
            : d.outside !== undefined ? {kind:"state",text:"다른 프로그램이 이 파일을 먼저 바꿔서 저장하지 않았습니다. 디스크의 내용은 그대로입니다."}
                : d.refused ?? d.unread ?? unknown;
        const title = content.kind === "unsure" ? unknown.title : "파일을 저장하지 못했습니다";
        return {...content,title,text:content.text + (d.gone ? " 파일은 닫혔습니다." : " 편집한 내용은 에디터에 그대로 있습니다.")};
    }
    /** What stands in the way, with every way out that is safe: what the disk has, then what went wrong. */
    function problemsOf(d: Document): Problem[] {
        const gone = detached(d);
        if (gone) {
            const where = d.folderPath ? " (" + d.folderPath + ")" : "";
            const state = copyState(d), onlyCopy = state === "missing" || state === "lost" || state === "unverified";
            const steps: NoticeStep[] = [
                ...(viewing === d ? [{label:"돌아가기",run() { viewing = undefined; draw(); }}] : []),
                ...(unsettled(d) ? [{label:onlyCopy ? "내용 버리기" : "변경 버리기",run:() => giveUp(d)}] : []),
            ];
            return [gone === "project"
                ? {kind:"state",title:"프로젝트가 삭제되었습니다",text:"이 파일이 속한 프로젝트가 더 이상 없어 저장할 수 없습니다" + where + ". 필요한 내용은 복사해 두세요.",steps}
                : reconnected(d)
                    ? {kind:"state",title:"이전 폴더 연결의 파일입니다",text:"이 경로의 폴더" + where + "가 프로젝트에 다시 연결되었지만, 이 내용은 이전 연결에서 열었던 파일이라 저장할 수 없습니다. 필요한 내용은 복사해 두세요.",
                        next:{label:"저장소 열기",panel:"repositories",scope:{project:d.target.project}},steps}
                    : {kind:"state",title:"폴더 연결이 해제되었습니다",text:"이 파일이 있던 폴더" + where + "는 더 이상 프로젝트에 없어 저장할 수 없습니다. 필요한 내용은 복사해 두세요.",
                        next:{label:"저장소 열기",panel:"repositories",scope:{project:d.target.project}},steps}];
        }
        const found: Problem[] = [], compare = () => check(d);
        if (d.outside === null) found.push({kind:"state",text:"파일이 디스크에서 삭제되었거나 이름이 바뀌었습니다. 이 내용으로 다시 만들 수 있습니다.",
            steps:[{label:"다시 만들기",run:recreate,data:{action:"recreate"}}]});
        else if (d.outside !== undefined) {
            const targetOutside = d.shownOutside ?? d.outside;
            found.push(dirty(d)
                ? {kind:"state",text:"다른 프로그램이 이 파일을 바꿨습니다. 저장하지 않은 편집과 다릅니다.",
                    steps:[{label:"디스크 내용으로 바꾸기",run:() => reread(),data:{action:"reread"}},{label:"내 편집으로 덮어쓰기",run:() => keep(targetOutside),data:{action:"keep"}}]}
                : {kind:"state",text:"다른 프로그램이 이 파일을 바꿨습니다. 에디터에는 이전 내용이 남아 있고 디스크에는 새 내용이 있습니다.",
                    steps:[{label:"디스크 내용으로 바꾸기",run:() => reread(),data:{action:"reread"}},{label:"이전 내용으로 덮어쓰기",run:() => keep(targetOutside),data:{action:"keep"}}]});
        }
        else if (d.lost) found.push({kind:"state",text:"디스크에서 이 파일의 이전 내용이 사라져 에디터에만 남아 있습니다. 디스크의 문제를 해결한 뒤 다시 확인하거나 필요한 내용을 복사해 두세요."});
        else if (d.unverified) found.push({kind:"state",text:"디스크의 이 파일을 읽을 수 없어 에디터의 내용이 디스크에 그대로 있는지 확인하지 못했습니다. 파일이나 폴더 상태를 확인한 뒤 다시 확인하거나 필요한 내용을 복사해 두세요."});
        // Saving the same text over the same version again is harmless. With a decision to make, its buttons do that.
        if (d.refused) found.push({...d.refused,...(found.length ? {} : {again:() => store()}),check:compare});
        else if (d.unread) found.push({...d.unread,again:compare,check:compare});
        return found;
    }
    /** Built anew only for other content, so the focus and a button that is busy stay. */
    function tell(d?: Document) {
        const problems = d ? problemsOf(d) : [], text = d?.message ?? "";
        // The information to copy has the time in it, and every defect a new number.
        const now = JSON.stringify([d && place(d.target),d?.target.path,d?.shownOutside,Boolean(d?.refused),
            problems.length ? problems.map(p => [p.kind,p.title,p.text,p.output,p.next?.panel,p.next?.label,p.steps?.map(s => s.label)]) : text]);
        if (now === told) { missedStatus = false; return; }
        if (told && pressingStatus()) { missedStatus = true; return; }
        missedStatus = false;
        told = now;
        const focused = status.contains(document.activeElement);
        status.hidden = !problems.length && !text;
        status.replaceChildren(...problems.map(({again,check,steps = [],next,...content}) => notice(content,{again,check,next:[...stepTo(next),...steps]},{strip:true})));
        if (!problems.length) status.append(h("p",{class:"ui-quiet"},text));
        if (focused) rest();
    }
    const cleanWatched = () => [...documents.values()].filter(d => !d.gone && !d.leaving && !detached(d) && untouched(d) && !unsettled(d));
    const polling = () => {
        if (closed.signal.aborted || document.hidden) return false;
        const d = visible ? current() : undefined;
        return (!!d && !detached(d)) || cleanWatched().length > 0;
    };
    function draw() {
        for (const doc of documents.values()) {
            if (!doc.knownProject && page().store.project(doc.target.project)) doc.knownProject = true;
            const live = checkoutOf(doc.target);
            if (live) doc.folderPath = live.path;
        }
        if (viewing && !detached(viewing)) viewing = undefined;
        const d = current(), own = d && folder(d.target), gone = d && detached(d);
        for (const other of documents.values()) {
            other.root.hidden = other !== d;
            if (!visible || other !== d || detached(other)) clearReread(other);
        }
        const ro = !!gone;
        if (d && Boolean(d.readOnly) !== ro) { d.readOnly = ro; d.editor.setReadOnly?.(ro); }
        bar.hidden = !d;
        // It may be in another folder than the one the editor showed last.
        const arriving = !d && opening !== undefined && same(opening.from,page().store.scope());
        none.hidden = !!d || arriving || !refusal.hidden;
        coming.hidden = !arriving;
        buffer.hidden = !d;
        setButton(save,{busy:d?.saving !== undefined,blocked:gone === "project" ? "프로젝트가 삭제되어 저장할 수 없습니다."
            : gone === "checkout" ? (d && reconnected(d) ? "이전 폴더 연결의 파일이라 저장할 수 없습니다." : "폴더 연결이 해제되어 저장할 수 없습니다.")
                : !d ? nothingToSave
                    : d.outside === null ? recreateFirst
                        : d.outside !== undefined ? decideFirst
                            : dirty(d) ? "" : nothingToSave});
        const title = d ? (dirty(d) ? "● " : "") + d.target.path : "에디터";
        if (title !== titled) {
            titled = title;
            name.replaceChildren(...(d ? [dirty(d) && h("span",{class:"mark"},"● "),...pathLine(d.target.path)] : [title]).filter(c => !!c) as (Node | string)[]);
        }
        setTip(name,d?.target.path);
        copy.hidden = !own;
        copy.textContent = own?.label ?? "";
        setTip(copy,own?.path);
        tell(d);
        drawLeft();
        if (!polling() && timer !== undefined) { clearTimeout(timer); timer = undefined; }
        else if (polling() && timer === undefined) watch();
    }
    const address = ({project,checkout,path}: FileTarget) => ({project,checkout,path});
    /** `send`: for a save, which has to know that the answer got lost. */
    const read = (target: FileTarget, known?: string, send?: Send) => {
        const what = {...address(target),...(known ? {known} : {})};
        return send ? send<Content>("fileRead",what) : app.request<Content>("fileRead",what);
    };
    function adopt(d: Document, content: Content, message: string) {
        clearReread(d);
        const next = decode(content.text!);
        // First, because the editor reports this like any other change and that sets a message of its own.
        if (!d.gone && textOf(d) !== next.text) {
            adopting = true;
            try { d.editor.replace(next.text); }
            finally { adopting = false; }
        }
        Object.assign(d,{revision:content.revision,mode:content.mode,bom:next.bom,newline:next.newline,saved:next.text,idle:idleOf(next.mixed),sent:new Set(),
            outside:undefined,shownOutside:undefined,lost:false,unverified:false,refused:undefined,reason:undefined,unread:undefined,unreadCode:undefined,message});
        d.turn++;
        if (!d.gone) draw();
    }
    /** The disk has this text of the editor. What was typed since stays. */
    function stored(d: Document, revision: string, text: string) {
        clearReread(d);
        Object.assign(d,{revision,saved:text,sent:new Set(),outside:undefined,shownOutside:undefined,lost:false,unverified:false,refused:undefined,reason:undefined,unread:undefined,unreadCode:undefined,
            message:textOf(d) === text ? "저장하고 디스크 내용을 확인했습니다." : "저장 후 추가 변경이 있습니다."});
        d.turn++;
        if (!d.gone) draw();
    }
    /** The reason of a refusal stays only as long as the disk has what the user decided about. */
    function differs(d: Document, outside: Document["outside"]) {
        if (d.outside !== outside) { clearReread(d); d.refused = undefined; d.reason = undefined; }
        if (typeof outside !== "string") d.shownOutside = undefined;
        else if (d.shownOutside === undefined) d.shownOutside = outside;
        if (outside !== undefined) markLost(d);
        d.outside = outside;
        d.unread = undefined;
        d.unreadCode = undefined;
        if (!d.gone) draw();
    }
    async function open(target: FileTarget) {
        const elsewhere = () => !same(target.from,page().store.scope());
        // After a change of the session nothing opens. What the user chose since goes on loading.
        if (elsewhere()) return taken();
        const request = ++wanted, key = place(target);
        // The earlier choice counts no more, also if this file needs no reading.
        opening = undefined;
        refuse();
        // A later choice wins, whatever order the answers arrive in.
        const late = () => {
            if (request !== wanted) return true;
            if (!elsewhere()) return false;
            taken();
            return true;
        };
        const show = () => {
            taken();
            viewing = undefined;
            scope = {...target.from,checkout:target.checkout};
            draw();
            // In a narrow window the editor takes the place of the list, and the focus of the list is gone with it. A phone would open its keyboard.
            if (hasKeys() && nowhere()) current()?.editor.focus();
        };
        if (documents.get(key)?.target.path === target.path) return show();
        opening = target;
        draw();
        try {
            const [content,module] = await Promise.all([read(target),load(() => import("../editor"))]);
            if (late()) return;
            // Asked with the answer at hand, so nothing typed meanwhile is missed.
            const before = documents.get(key);
            let verified = true;
            // The disk may have lost the file since the last look.
            if (before && untouched(before)) verified = await check(before);
            if (late()) return;
            if (before && !before.gone && (unsettled(before) || (!verified && !detached(before)))) {
                const {path} = before.target, kind = unsettled(before) ? copyState(before) : "unverified";
                const title = kind === "missing" ? "디스크에 없는 파일입니다"
                    : kind === "lost" ? "디스크에 이 내용이 없습니다"
                        : kind === "unverified" ? "디스크 내용을 확인하지 못했습니다"
                            : "저장하지 않은 변경이 있습니다";
                const text = kind === "saving" ? path + " 파일을 아직 저장하고 있습니다. 저장은 계속하지만 그 뒤에 고친 내용은 버립니다. "
                    + "저장하지 못하면 저장하던 내용도 되찾을 수 없습니다. 다른 파일을 열까요?"
                    : kind === "missing" ? path + " 파일이 디스크에 없습니다. 다른 파일을 열면 여기에 있는 내용도 되찾을 수 없습니다. 이 내용을 남기려면 취소하고 ‘다시 만들기’를 누르세요."
                        : kind === "lost" ? path + " 파일의 이전 내용이 디스크에 없습니다. 다른 파일을 열면 여기에 있는 내용도 되찾을 수 없습니다. 필요한 내용은 취소하고 복사해 두세요."
                            : kind === "unverified" ? path + " 파일의 디스크 내용을 확인할 수 없어 에디터의 내용이 디스크에 남아 있는지 알 수 없습니다. 다른 파일을 열면 에디터에 있는 내용은 되찾을 수 없습니다. 필요한 내용은 취소하고 복사해 두세요."
                                : path + "의 변경을 버리고 다른 파일을 열까요?";
                before.asked = true;
                const sure = await app.confirm({title,text,
                    action:kind === "missing" || kind === "lost" || kind === "unverified" ? "내용을 버리고 열기" : "변경을 버리고 열기",danger:true,signal:closed.signal});
                before.asked = false;
                if (!sure) return taken();
            }
            if (late()) return;
            const next = decode(content.text!);
            if (before && !before.gone) discard(before);
            const element = h("div",{class:"document"});
            buffer.append(element);
            const idle = idleOf(next.mixed);
            const made: Document = {target,root:element,revision:content.revision,mode:content.mode,bom:next.bom,newline:next.newline,saved:next.text,
                sent:new Set(),turn:0,knownProject:!!page().store.project(target.project),folderPath:checkoutOf(target)?.path,
                message:idle,idle,
                editor:module.edit(element,target.path,next.text,() => {
                    if (adopting) return;
                    clearReread(made);
                    made.message = dirty(made) ? "저장하지 않은 변경" : made.idle;
                    if (!dirty(made) && !made.sent.size && made.outside !== null) { made.refused = undefined; made.reason = undefined; }
                    draw();
                })};
            documents.set(key,made);
            show();
        } catch (error) {
            if (late()) return;
            taken();
            refuse(target,error);
        } finally {
            if (request === wanted) {
                opening = undefined;
                draw();
            }
        }
    }
    /** Writes what the editor has at this moment, whatever is typed or opened until the disk was asked.
     *  `over`: what the user decided to replace, also with text that was saved before. Null creates the file again. */
    async function store(over?: string | null) {
        const d = current(), decided = over !== undefined;
        if (!d || d.saving !== undefined || detached(d) || (!decided && (!dirty(d) || d.outside !== undefined))) return;
        const snapshot = d.editor.text();
        const {path,project} = d.target, copy = folder(d.target);
        clearReread(d);
        d.saving = snapshot;
        d.turn++;
        draw();
        const shown = () => !d.gone && !d.asked && current() === d;
        try {
            await app.change({about:path + (copy ? " · " + copy.label : ""),of:{project},shown,done:() => report(d),
                run:send => write(d,snapshot,over,send)});
        } finally {
            d.saving = undefined;
            d.turn++;
            if (!d.gone) draw();
        }
    }
    /** What becomes of it is kept with the file. */
    async function write(d: Document, snapshot: string, over: string | null | undefined, send: Send) {
        const decided = over !== undefined;
        let turn = d.turn, hadSent = true, wrote = false;
        try {
            // An earlier save may be on the disk after all. Then this one goes on from there.
            if (d.sent.size && !decided) {
                const rev = d.revision;
                const ok = await check(d,false,send);
                if (!ok) {
                    if (d.turn !== turn && !d.sent.size && (snapshot === d.saved || !dirty(d))) return;
                    if (!d.gone && d.outside === undefined && !d.unread && !d.refused) {
                        d.refused = reasonOf(new RequestError("offline","",undefined,{kind:"outside",action:"fileRead",about:address(d.target)}));
                        d.reason = "offline";
                    }
                    return;
                }
                if (d.outside !== undefined || snapshot === d.saved || (!d.sent.size && !dirty(d))) return;
                if (d.revision === rev) d.sent.clear();
            }
            const wantedText = encode(d,snapshot);
            hadSent = d.sent.has(snapshot);
            d.sent.add(snapshot);
            turn = d.turn;
            const {revision} = await send<Content>("fileWrite",{...address(d.target),text:wantedText,revision:decided ? over : d.revision,...(over === null ? {mode:d.mode} : {})});
            wrote = true;
            if (d.turn !== turn && !d.sent.size) return;
            // Believe the disk, not the answer.
            const after = await read(d.target,undefined,send);
            if (d.turn !== turn && !d.sent.size) return;
            if (after.revision !== revision || after.text !== wantedText) throw new RequestError("changed","");
            stored(d,revision,snapshot);
        } catch (error) {
            if (d.turn !== turn && !d.sent.size) return;
            const {code} = error as RequestError;
            const seen = ["changed","file-missing","file-unreadable"].includes(code);
            d.refused = seen ? undefined : reasonOf(error);
            d.reason = code;
            if (seen) {
                const before = d.outside;
                await check(d,decided,send);
                if (decided && code === "changed" && typeof d.outside === "string" && d.outside !== before) {
                    d.shownOutside = d.outside;
                    d.refused = {kind:"state",text:"그 사이 다른 프로그램이 이 파일을 다시 바꿨습니다. 변경 내용을 확인한 뒤 다시 선택하세요."};
                } else if (d.sent.size && !d.unread && !d.refused && (d.outside === undefined || d.outside === before)) {
                    d.refused = reasonOf(error);
                }
            }
            if (!wrote && !hadSent && !mayBeDone(error) && code !== "offline") d.sent.delete(snapshot);
        }
    }
    /** Compares with the disk. Unsaved text is never replaced without a decision of the user. */
    async function check(d = current(), decided = false, send?: Send): Promise<boolean> {
        if (!d) return false;
        const {turn} = d;
        // After a save that is still running the next look follows by itself.
        const again = () => d.saving !== undefined ? false : check(d,decided,send);
        const over = () => d.gone && d.saving === undefined;
        try {
            const content = await read(d.target,d.revision,send);
            if (over()) return false;
            if (d.turn !== turn) return send ? !d.sent.size : again();
            d.mode = content.mode;
            d.unreadCode = undefined;
            if (d.reason === "offline") { d.refused = undefined; d.reason = undefined; }
            if (refusedOpen && folderCodes.has(refusedOpen.code) && place(refusedOpen.target) === place(d.target)) refuse();
            const found = [...d.sent].find(text => encode(d,text) === content.text);
            if (content.text === undefined) {
                // The answer to a save was lost, and nothing was saved.
                if (d.refused?.kind === "unsure") { d.refused = undefined; d.reason = undefined; }
                if (d.saving === undefined) d.sent.clear();
                d.lost = false;
                d.unverified = false;
                differs(d,undefined);
            }
            // The in-flight save snapshot is already on disk, so keep any newer editor typing.
            else if (d.saving !== undefined && content.text === encode(d,d.saving)) stored(d,content.revision,d.saving);
            // Saved after all, or by somebody else.
            else if (content.text === encode(d,textOf(d))) adopt(d,content,"디스크에 같은 내용이 저장되어 있습니다.");
            // The answer to the save was lost, and the user typed on.
            else if (found !== undefined) stored(d,content.revision,found);
            else if (decided || d.saving !== undefined || dirty(d) || d.lost || d.unverified) {
                differs(d,content.revision);
            }
            else adopt(d,content,"다른 프로그램의 변경을 다시 읽었습니다.");
            return true;
        } catch (error) {
            const {code} = error as RequestError;
            if (over() || code === "offline" || code === "aborted") return false;
            if (d.turn !== turn) return send ? !d.sent.size : again();
            if (d.reason === "offline") { d.refused = undefined; d.reason = undefined; }
            if (code === "file-missing") {
                // The user asked for a new file and there is still none. Nothing else on the page would show that.
                if (decided && d.outside === null) d.refused = stillMissing;
                markLost(d);
                differs(d,null);
                return false;
            }
            // Disk lost the folder/file or replaced it with a link, vs cannot read as editable UTF-8 text.
            if (lostCodes.has(code) || unverifiedCodes.has(code)) {
                if (lostCodes.has(code)) markLost(d); else markUnverified(d);
                clearReread(d);
                d.outside = undefined; d.shownOutside = undefined; d.refused = undefined; d.reason = undefined;
            }
            d.unread = reasonOf(error);
            d.unreadCode = code;
            // The same keeps the disk from being read. It is over as soon as that works again, and no longer.
            if (d.reason === code) { d.refused = undefined; d.reason = undefined; }
            if (!d.gone) draw();
            return false;
        }
    }
    /** While a save runs, it looks by itself. Covered open clean files are also checked while the page is visible so beforeunload stays accurate. */
    const look = async () => {
        if (closed.signal.aborted || document.hidden) return;
        const shown = visible ? current() : undefined;
        const targets = new Set<Document>(cleanWatched());
        if (shown && !shown.gone && !shown.leaving && shown.saving === undefined && !detached(shown)) targets.add(shown);
        await Promise.all([...targets].map(d => check(d)));
    };
    function watch() {
        if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
        if (polling()) timer = setTimeout(() => void look().finally(watch),watchMs);
    }
    async function reread(d = current(), expected?: {turn: number; text: string; outside: Document["outside"]}): Promise<void> {
        if (!d || d.gone || d.saving !== undefined || detached(d)) return;
        if (expected && (!visible || current() !== d || d.turn !== expected.turn || d.editor.text() !== expected.text || d.outside !== expected.outside)) return;
        clearReread(d);
        const {turn,outside} = d, before = d.editor.text();
        try {
            const content = await read(d.target);
            if (d.gone || d.turn !== turn || d.saving !== undefined || detached(d)) return;
            // The user decided about the text of that moment. What was typed since needs a new decision.
            if (d.editor.text() !== before) {
                if (content.text === encode(d,d.editor.text())) adopt(d,content,"디스크에 같은 내용이 저장되어 있습니다.");
                else if (content.revision === d.revision) { d.sent.clear(); d.lost = false; d.unverified = false; differs(d,undefined); }
                else differs(d,content.revision);
            }
            else adopt(d,content,"디스크 내용을 다시 읽었습니다.");
        } catch (error) {
            if (d.gone || d.turn !== turn || d.saving !== undefined || detached(d)) return;
            const {code} = error as RequestError;
            if (code === "file-missing") { markLost(d); differs(d,null); return; }
            if (lostCodes.has(code) || unverifiedCodes.has(code)) {
                if (lostCodes.has(code)) markLost(d); else markUnverified(d);
                clearReread(d);
                d.outside = undefined; d.shownOutside = undefined; d.refused = undefined; d.reason = undefined;
                d.unread = reasonOf(error); d.unreadCode = code;
                draw();
                return;
            }
            if (visible && current() === d && d.editor.text() === before && d.outside === outside) {
                const own = folder(d.target);
                const about = `‘${d.target.path}’${own ? " (" + own.label + ")" : ""} 다시 읽기:`;
                const retry = {turn,text:before,outside};
                app.failed(error,{
                    about,
                    key:"editor-reread:" + place(d.target) + ":" + d.target.path,
                    again:() => reread(d,retry),
                    onTold:close => { d.closeReread = close; },
                });
            }
        }
    }
    /** Overwrites exactly the version the user was told about, and no later one. */
    async function keep(expected?: string) {
        const d = current();
        const target = expected ?? d?.shownOutside ?? d?.outside;
        if (!d || !target) return;
        if (typeof d.outside === "string" && d.outside !== target) {
            d.shownOutside = d.outside;
            d.refused = {kind:"state",text:"그 사이 다른 프로그램이 이 파일을 다시 바꿨습니다. 변경 내용을 확인한 뒤 다시 선택하세요."};
            d.reason = "changed";
            draw();
            return;
        }
        await store(target);
    }
    /** Only while there is still no such file. Otherwise the user has to compare again. */
    async function recreate() { if (current()?.outside === null) await store(null); }
    const closed = new AbortController();
    root.addEventListener("keydown",event => {
        if (saves(event)) { event.preventDefault(); void store(); }
    },{signal:closed.signal});
    const isEditorTab = (target: EventTarget | null) =>
        target instanceof Element && (!!target.closest('[data-tab="editor"]') || !!target.closest(".dv-tab")?.querySelector('[data-tab="editor"]'));
    /** The browser would save the page instead. That is no wish of somebody who chose a file or clicked beside the text. */
    function saveBeside(event: KeyboardEvent) {
        if (!visible || event.defaultPrevented || !current() || !saves(event) || document.querySelector("dialog[open]")) return;
        if (!nowhere() && !(event.target instanceof Element && event.target.closest(".files")) && !isEditorTab(event.target)) return;
        event.preventDefault();
        void store();
    }
    document.addEventListener("keydown",saveBeside,{signal:closed.signal});
    document.addEventListener("visibilitychange",watch,{signal:closed.signal});
    const folderReturned = (refused: NonNullable<typeof refusedOpen>) => {
        if (!folderCodes.has(refused.code)) return false;
        const own = checkoutOf(refused.target);
        return !!own && own.state === "ready" && (refused.state !== "ready" || own.path !== refused.path);
    };
    function onStore() {
        if (refusedOpen && folderCodes.has(refusedOpen.code)) {
            const own = checkoutOf(refusedOpen.target);
            if (folderReturned(refusedOpen)) {
                const {target} = refusedOpen;
                if (visible && !current() && same(target.from,page().store.scope())) void open(target);
                else if (current()) { refuse(); if (visible) void look(); }
            } else {
                refusedOpen.state = own?.state;
                refusedOpen.path = own?.path;
            }
        }
        for (const [key,d] of [...documents]) dropDetachedClean(key,d);
        draw();
    }
    const off = onOpen(target => void open(target)), changed = page().store.on(onStore);
    const offOnline = page().connection.onChange?.(({online}) => {
        if (!online) return;
        for (const d of documents.values()) if (d.reason === "offline" && d.saving === undefined) { d.refused = undefined; d.reason = undefined; }
        leaveOthers();
        if (refusedOpen?.code === "offline") {
            const {target} = refusedOpen;
            if (visible && !current() && same(target.from,page().store.scope())) void open(target);
            else if (current()) refuse();
        }
        draw();
        if (visible) void look();
    });
    draw();
    return {
        setVisible(next) {
            visible = next;
            if (!visible) for (const doc of documents.values()) clearReread(doc);
            if (visible) {
                const recovered = !!refusedOpen && (folderReturned(refusedOpen) || refusedOpen.code === "offline" && page().connection.online?.() !== false);
                if (recovered && !current() && same(refusedOpen!.target.from,page().store.scope())) {
                    void open(refusedOpen!.target);
                } else if (recovered) {
                    refuse();
                }
                void look();
            }
            watch();
        },
        setScope(next) {
            if (!same(scope,next)) { viewing = undefined; refuse(); }
            scope = next;
            leaveOthers();
            draw();
            if (visible) void look();
        },
        dirty: () => [...documents.values()].some(unsettled),
        unsaved: () => [...documents.values()].filter(unsettled).map(d => {
            const own = folder(d.target), label = own?.label ?? (detached(d) ? d.folderPath : undefined);
            return d.target.path + (label ? " (" + label + ")" : "");
        }),
        closeQuestion() {
            const items = [...documents.values()].filter(unsettled);
            if (!items.length || items.some(d => dirty(d) || d.saving !== undefined)) return undefined;
            const names = items.map(d => {
                const own = folder(d.target), label = own?.label ?? (detached(d) ? d.folderPath : undefined);
                return "\n" + d.target.path + (label ? " (" + label + ")" : "");
            }).join("");
            const hasUnverified = items.some(d => d.outside !== null && !d.lost && !!d.unverified);
            const hasAbsent = items.some(d => d.outside === null || !!d.lost);
            if (hasUnverified && !hasAbsent) {
                return {title:"디스크 내용을 확인하지 못했습니다",text:"이 탭을 닫으면 디스크와 비교하지 못한 에디터의 내용을 잃습니다." + names,action:"내용을 버리고 닫기"};
            }
            if (hasUnverified && hasAbsent) {
                return {title:"에디터에만 남아 있거나 확인하지 못한 내용이 있습니다",text:"이 탭을 닫으면 디스크에 없거나 확인하지 못한 에디터의 내용을 잃습니다." + names,action:"내용을 버리고 닫기"};
            }
            return {title:"에디터에만 남아 있는 내용이 있습니다",text:"이 탭을 닫으면 디스크에 없는 이전 내용을 잃습니다." + names,action:"내용을 버리고 닫기"};
        },
        async beforeClose() {
            await Promise.all([...documents.values()]
                .filter(d => !d.gone && !detached(d) && untouched(d))
                .map(d => check(d)));
        },
        dispose() {
            off();
            changed();
            offOnline?.();
            closed.abort();
            // What still loads or looks at the disk ends here. Only a save goes on.
            visible = false;
            missedLeft = false;
            missedStatus = false;
            viewing = undefined;
            refusedOpen = undefined;
            wanted++;
            taken();
            if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
            for (const d of documents.values()) discard(d);
            documents.clear();
        },
    };
};
