import "./files.css";
import { RequestError, type PanelModule, type Scope, type Send } from "../app/contract";
import { explain, placeOfNext, type Explained, type Next } from "../app/errors";
import { folderLabel, showFolder } from "../app/folder";
import { hasKeys, isLetter, shortcut } from "../app/keys";
import { load, page } from "../app/page";
import { button, empty, h, loading, notice, restFocus, setButton, type Child, type NoticeContent, type NoticeStep, setTip } from "../ui";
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
    /** Why the text could not be saved. */
    refused?: Why;
    /** The code of that. */
    reason?: string;
    /** Why the disk could not be compared. Gone as soon as that works again. */
    unread?: Explained }
type Why = Omit<Explained,"title"> & {title?: string};
interface Problem extends Why { steps?: NoticeStep[]; again?(): unknown; check?(): unknown }
const place = (s: Scope | FileTarget) => s.project + "/" + s.checkout;
const watchMs = 4000;
const saves = (event: KeyboardEvent) => (event.metaKey || event.ctrlKey) && isLetter(event,"s");
/** The focus is on nothing that the user sees. */
function nowhere() {
    const at = document.activeElement;
    return !at || at === document.body || !at.checkVisibility();
}
const nothingToSave = "저장할 변경이 없습니다.", decideFirst = "아래에서 어느 내용을 남길지 먼저 고르세요.";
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
    let scope: Scope = first, visible = false, timer = 0, wanted = 0;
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
    let told = "", titled = "", leftOver = "";
    /** Where the user can do something about a failure. */
    const stepTo = (next?: Next): NoticeStep[] => next ? [{label:next.label,run:() => app.open(next.panel,placeOfNext(next))}] : [];
    function refuse(target?: FileTarget, error?: unknown) {
        const why = target && explain(error), {project = "",checkout = "",path = ""} = target ?? {}, focused = refusal.contains(document.activeElement);
        refusal.hidden = !why;
        refusal.replaceChildren(...(why ? [notice({...why,title:"‘" + path.split("/").at(-1) + "’ 파일을 여기서 열지 못했습니다"},
            {again:() => open(target!),close:() => { refuse(); },next:[...stepTo(why.next),{label:folderLabel,run:() => showFolder(app,project,checkout)}]},{strip:true})] : []));
        draw();
        if (focused) rest();
    }
    /** The user chose this file last, and its content has not arrived. */
    let opening: FileTarget | undefined;
    const box = h("div",{class:"editor"},refusal,left,bar,none,coming,buffer,status);
    root.append(box);

    const current = () => documents.get(place(scope));
    /** Not in the text, where the next key would change the file. */
    const rest = () => { restFocus(current() ? name : box); };
    /** Of a closed file only the text of its save counts. */
    const textOf = (d: Document) => d.gone ? d.saving ?? d.saved : d.editor.text();
    const dirty = (d: Document) => textOf(d) !== d.saved;
    /** Only the disk can say whether the editor has the last copy. */
    const untouched = (d: Document) => !dirty(d) && d.saving === undefined;
    /** Also while a save runs, because nobody knows yet whether the text gets to the disk, and when the disk has no such file any more:
     *  then the editor may have the last copy. */
    const unsettled = (d: Document) => !untouched(d) || d.outside === null;
    /** Which working copy an open file belongs to, if the project has several. */
    function folder({project,checkout}: FileTarget) {
        const all = page().store.project(project)?.checkouts ?? [], own = all.find(c => c.id === checkout);
        return all.length > 1 && own ? {path:own.path,label:copyName(all,own)} : undefined;
    }
    /** The user went elsewhere. The file stays only if something would be lost with it, also what the disk lost meanwhile. */
    async function leave(key: string, d: Document) {
        await check(d);
        if (d.gone || key === place(scope) || unsettled(d)) return;
        discard(d);
        documents.delete(key);
    }
    /** Nothing else on the page leads to this text: its folder is none of the project any more, or the whole project is gone. */
    function unreachable(d: Document) {
        const project = page().store.project(d.target.project);
        return d !== current() && unsettled(d) && (!project || project.id === scope.project && !project.checkouts.some(c => c.id === d.target.checkout));
    }
    async function giveUp(d: Document) {
        if (!await app.confirm({title:"저장하지 않은 변경이 있습니다",text:d.target.path + "의 변경을 버릴까요? 되찾을 수 없습니다.",action:"변경을 버리기",danger:true}) || d.gone) return;
        discard(d);
        documents.delete(place(d.target));
        draw();
    }
    function drawLeft() {
        const found = [...documents.values()].filter(unreachable), now = JSON.stringify(found.map(d => [place(d.target),d.target.path]));
        if (now === leftOver) return;
        leftOver = now;
        const focused = left.contains(document.activeElement);
        left.hidden = !found.length;
        left.replaceChildren(...found.map(d => notice({kind:"state",title:"‘" + d.target.path.split("/").at(-1) + "’ 파일에 저장하지 않은 변경이 있습니다",
            text:"이 파일이 있는 폴더는 더 이상 프로젝트에 없습니다. 필요한 내용은 열어서 복사해 두세요."},
        {next:[{label:"내용 보기",run() { scope = {...scope,project:d.target.project,checkout:d.target.checkout}; draw(); }},{label:"변경 버리기",run:() => giveUp(d)}]},{strip:true})));
        if (focused) rest();
    }
    /** Takes the editor of a file away. */
    function discard(d: Document) {
        d.gone = true;
        d.editor.dispose();
        d.root.remove();
    }
    /** Why the last save did not get through, for a user who does not see the file. Nothing if the page and the disk agree. */
    function report(d: Document): NoticeContent | undefined {
        if (!d.sent.size) return undefined;
        const content: NoticeContent = d.outside === null ? {kind:"state",text:"파일이 디스크에서 삭제되었거나 이름이 바뀌어 저장하지 않았습니다."}
            : d.outside !== undefined ? {kind:"state",text:"다른 프로그램이 이 파일을 먼저 바꿔서 저장하지 않았습니다. 디스크의 내용은 그대로입니다."}
                : d.refused ?? d.unread ?? unknown;
        const title = content.kind === "unsure" ? unknown.title : "파일을 저장하지 못했습니다";
        return {...content,title,text:content.text + (d.gone ? " 파일은 닫혔습니다." : " 편집한 내용은 에디터에 그대로 있습니다.")};
    }
    /** What stands in the way, with every way out that is safe: what the disk has, then what went wrong. */
    function problemsOf(d: Document): Problem[] {
        const found: Problem[] = [], compare = () => check(d);
        if (d.outside === null) found.push({kind:"state",text:"파일이 디스크에서 삭제되었거나 이름이 바뀌었습니다. 이 내용으로 다시 만들 수 있습니다.",
            steps:[{label:"다시 만들기",run:recreate,data:{action:"recreate"}}]});
        else if (d.outside !== undefined) found.push({kind:"state",text:"다른 프로그램이 이 파일을 바꿨습니다. 저장하지 않은 편집과 다릅니다.",
            steps:[{label:"디스크 내용으로 바꾸기",run:() => reread(),data:{action:"reread"}},{label:"내 편집으로 덮어쓰기",run:keep,data:{action:"keep"}}]});
        // Saving the same text over the same version again is harmless. With a decision to make, its buttons do that.
        if (d.refused) found.push({...d.refused,...(found.length ? {} : {again:() => store()}),check:compare});
        else if (d.unread) found.push({...d.unread,again:compare,check:compare});
        return found;
    }
    /** Built anew only for other content, so the focus and a button that is busy stay. */
    function tell(d?: Document) {
        const problems = d ? problemsOf(d) : [], text = d?.message ?? "";
        // The information to copy has the time in it, and every defect a new number.
        const now = JSON.stringify([d?.target.path,problems.length ? problems.map(p => [p.kind,p.text]) : text]);
        if (now === told) return;
        told = now;
        const focused = status.contains(document.activeElement);
        status.hidden = !problems.length && !text;
        status.replaceChildren(...problems.map(({again,check,steps = [],next,...content}) => notice(content,{again,check,next:[...stepTo(next),...steps]},{strip:true})));
        if (!problems.length) status.append(h("p",{class:"ui-quiet"},text));
        if (focused) rest();
    }
    function draw() {
        const d = current(), own = d && folder(d.target);
        for (const other of documents.values()) other.root.hidden = other !== d;
        bar.hidden = !d;
        // It may be in another folder than the one the editor showed last.
        const arriving = !d && opening !== undefined && same(opening.from,page().store.scope());
        none.hidden = !!d || arriving || !refusal.hidden;
        coming.hidden = !arriving;
        buffer.hidden = !d;
        setButton(save,{busy:d?.saving !== undefined,blocked:!d || !dirty(d) ? nothingToSave : d.outside === undefined ? "" : decideFirst});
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
    }
    const address = ({project,checkout,path}: FileTarget) => ({project,checkout,path});
    /** `send`: for a save, which has to know that the answer got lost. */
    const read = (target: FileTarget, known?: string, send?: Send) => {
        const what = {...address(target),...(known ? {known} : {})};
        return send ? send<Content>("fileRead",what) : app.request<Content>("fileRead",what);
    };
    function adopt(d: Document, content: Content, message: string) {
        const next = decode(content.text!);
        // First, because the editor reports this like any other change and that sets a message of its own.
        if (textOf(d) !== next.text) d.editor.replace(next.text);
        Object.assign(d,{revision:content.revision,mode:content.mode,bom:next.bom,newline:next.newline,saved:next.text,sent:new Set(),
            outside:undefined,refused:undefined,unread:undefined,message});
        d.turn++;
        draw();
    }
    /** The disk has this text of the editor. What was typed since stays. */
    function stored(d: Document, revision: string, text: string) {
        Object.assign(d,{revision,saved:text,sent:new Set(),outside:undefined,refused:undefined,unread:undefined,
            message:textOf(d) === text ? "저장하고 디스크 내용을 확인했습니다." : "저장 후 추가 변경이 있습니다."});
        d.turn++;
        draw();
    }
    /** The reason of a refusal stays only as long as the disk has what the user decided about. */
    function differs(d: Document, outside: Document["outside"]) {
        if (d.outside !== outside) d.refused = undefined;
        d.outside = outside;
        d.unread = undefined;
        draw();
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
            // The disk may have lost the file since the last look.
            if (before && untouched(before)) await check(before);
            if (late()) return;
            const saving = before?.saving !== undefined;
            if (before && unsettled(before)) {
                const {path} = before.target;
                const text = saving ? path + " 파일을 아직 저장하고 있습니다. 저장은 계속하지만 그 뒤에 고친 내용은 버립니다. "
                    + "저장하지 못하면 저장하던 내용도 되찾을 수 없습니다. 다른 파일을 열까요?"
                    : path + (before.outside === null ? " 파일이 디스크에 없습니다. 다른 파일을 열면 여기에 있는 내용도 되찾을 수 없습니다. 이 내용을 남기려면 취소하고 ‘다시 만들기’를 누르세요."
                        : "의 변경을 버리고 다른 파일을 열까요?");
                before.asked = true;
                const sure = await app.confirm({title:before.outside === null ? "디스크에 없는 파일입니다" : "저장하지 않은 변경이 있습니다",text,
                    action:before.outside === null ? "내용을 버리고 열기" : "변경을 버리고 열기",danger:true});
                before.asked = false;
                if (!sure) return taken();
            }
            if (late()) return;
            const next = decode(content.text!);
            if (before) discard(before);
            const element = h("div",{class:"document"});
            buffer.append(element);
            const idle = next.mixed ? "줄 끝 문자가 섞인 파일입니다. 기존 줄은 그대로 두고 새 줄만 LF로 저장합니다." : "UTF-8" + (hasKeys() ? " · " + shortcut("S") + "로 저장" : "");
            const made: Document = {target,root:element,revision:content.revision,mode:content.mode,bom:next.bom,newline:next.newline,saved:next.text,
                sent:new Set(),turn:0,
                message:idle,idle,
                editor:module.edit(element,target.path,next.text,() => {
                    made.message = dirty(made) ? "저장하지 않은 변경" : idle;
                    if (!dirty(made)) made.refused = undefined;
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
        if (!d || d.saving !== undefined || (!decided && !dirty(d))) return;
        const snapshot = d.editor.text();
        const {path,project} = d.target, copy = folder(d.target);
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
            draw();
        }
    }
    /** What becomes of it is kept with the file. */
    async function write(d: Document, snapshot: string, over: string | null | undefined, send: Send) {
        const decided = over !== undefined;
        try {
            // An earlier save may be on the disk after all. Then this one goes on from there.
            if (d.sent.size && !decided) {
                await check(d,false,send);
                if (d.outside !== undefined || snapshot === d.saved) return;
            }
            const wantedText = encode(d,snapshot);
            d.sent.add(snapshot);
            const {revision} = await send<Content>("fileWrite",{...address(d.target),text:wantedText,revision:decided ? over : d.revision,...(over === null ? {mode:d.mode} : {})});
            // Believe the disk, not the answer.
            const after = await read(d.target,undefined,send).catch((error: unknown) => {
                if (error instanceof RequestError && error.code === "offline")
                    throw new RequestError("unconfirmed","",undefined,{kind:"unsure",action:"fileWrite",about:{project:d.target.project,checkout:d.target.checkout}});
                throw error;
            });
            if (after.revision !== revision || after.text !== wantedText) throw new RequestError("changed","");
            stored(d,revision,snapshot);
        } catch (error) {
            const {code} = error as RequestError;
            const seen = ["changed","file-missing","file-unreadable"].includes(code);
            d.refused = seen ? undefined : reasonOf(error);
            d.reason = code;
            if (seen) await check(d,decided,send);
        }
    }
    /** Compares with the disk. Unsaved text is never replaced without a decision of the user. */
    async function check(d = current(), decided = false, send?: Send): Promise<void> {
        if (!d) return;
        const {turn} = d;
        // After a save that is still running the next look follows by itself.
        const again = () => d.saving !== undefined ? undefined : check(d,decided,send);
        const over = () => d.gone && d.saving === undefined;
        try {
            const content = await read(d.target,d.revision,send);
            if (over()) return;
            if (d.turn !== turn) return again();
            d.mode = content.mode;
            const found = [...d.sent].find(text => encode(d,text) === content.text);
            if (content.text === undefined) {
                // The answer to a save was lost, and nothing was saved.
                if (d.refused?.kind === "unsure") d.refused = undefined;
                differs(d,undefined);
            }
            // Saved after all, or by somebody else.
            else if (content.text === encode(d,textOf(d))) adopt(d,content,"디스크에 같은 내용이 저장되어 있습니다.");
            // The answer to the save was lost, and the user typed on.
            else if (found !== undefined) stored(d,content.revision,found);
            else if (decided || d.saving !== undefined || dirty(d)) differs(d,content.revision);
            else adopt(d,content,"다른 프로그램의 변경을 다시 읽었습니다.");
        } catch (error) {
            const {code} = error as RequestError;
            if (over() || code === "offline" || code === "aborted") return;
            if (d.turn !== turn) return again();
            if (code === "file-missing") {
                // The user asked for a new file and there is still none. Nothing else on the page would show that.
                if (decided && d.outside === null) d.refused = stillMissing;
                return differs(d,null);
            }
            // It is there. What was known about its content is not certain any more.
            if (code === "file-unreadable") d.outside = d.refused = undefined;
            d.unread = reasonOf(error);
            // The same keeps the disk from being read. It is over as soon as that works again, and no longer.
            if (d.reason === code) d.refused = undefined;
            draw();
        }
    }
    /** While a save runs, it looks by itself. */
    const look = async () => { if (current()?.saving === undefined) await check(); };
    function watch() {
        clearTimeout(timer);
        if (visible) timer = window.setTimeout(() => void look().finally(watch),watchMs);
    }
    async function reread(d = current()): Promise<void> {
        if (!d) return;
        const {turn} = d, before = d.editor.text();
        try {
            const content = await read(d.target);
            if (d.gone || d.turn !== turn) return;
            // The user decided about the text of that moment. What was typed since needs a new decision.
            if (d.editor.text() !== before) differs(d,content.revision);
            else adopt(d,content,"디스크 내용을 다시 읽었습니다.");
        } catch (error) { if (!d.gone) app.failed(error,{again:() => reread(d)}); }
    }
    /** Overwrites exactly the version the user was told about, and no later one. */
    async function keep() {
        const outside = current()?.outside;
        if (outside) await store(outside);
    }
    /** Only while there is still no such file. Otherwise the user has to compare again. */
    async function recreate() { if (current()?.outside === null) await store(null); }
    root.addEventListener("keydown",event => {
        if (saves(event)) { event.preventDefault(); void store(); }
    });
    /** The browser would save the page instead. That is no wish of somebody who chose a file or clicked beside the text. */
    function saveBeside(event: KeyboardEvent) {
        if (!visible || event.defaultPrevented || !current() || !saves(event) || document.querySelector("dialog[open]")) return;
        if (!nowhere() && !(event.target as Element).closest(".files")) return;
        event.preventDefault();
        void store();
    }
    const closed = new AbortController();
    document.addEventListener("keydown",saveBeside,{signal:closed.signal});
    const off = onOpen(target => void open(target)), changed = page().store.on(draw);
    draw();
    return {
        setVisible(next) { visible = next; if (visible) void look(); watch(); },
        setScope(next) {
            if (!same(scope,next)) refuse();
            scope = next;
            for (const [key,d] of documents) if (key !== place(scope) && untouched(d)) void leave(key,d);
            draw();
            if (visible) void look();
        },
        dirty: () => [...documents.values()].some(unsettled),
        unsaved: () => [...documents.values()].filter(unsettled).map(({target}) => {
            const own = folder(target);
            return target.path + (own ? " (" + own.label + ")" : "");
        }),
        dispose() {
            off();
            changed();
            closed.abort();
            // What still loads or looks at the disk ends here. Only a save goes on.
            visible = false;
            wanted++;
            taken();
            clearTimeout(timer);
            for (const d of documents.values()) discard(d);
        },
    };
};
